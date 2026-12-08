// Review board: where the UA team and designers look at drafts and approve or reject them.
// Airtable in production (records upserted by Creative ID, images and videos uploaded as attachments);
// the local board is the gallery page served by `npm run serve`, which writes statuses straight into the state file.
import fs from "node:fs";
import path from "node:path";
import { config } from "../config.js";
import type { Creative, CreativeStatus, Trend } from "../types.js";

export interface ReviewBoard {
  readonly name: string;
  pushCreatives(creatives: Creative[]): Promise<void>;
  pushTrends(trends: Trend[]): Promise<void>;
  /** Statuses people set on the board, by creative id. */
  pullStatuses(): Promise<Record<string, CreativeStatus>>;
}

class LocalBoard implements ReviewBoard {
  readonly name = "local gallery";
  async pushCreatives() {}
  async pushTrends() {}
  async pullStatuses() {
    return {};
  }
}

const API = "https://api.airtable.com/v0";
const CONTENT_API = "https://content.airtable.com/v0";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

class AirtableBoard implements ReviewBoard {
  readonly name = "airtable";
  private base = config.store.airtableBase;

  private async call<T>(url: string, init: RequestInit = {}): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      await sleep(220); // Airtable allows 5 requests per second per base
      const res = await fetch(url, {
        ...init,
        headers: { Authorization: `Bearer ${config.store.airtableToken}`, "Content-Type": "application/json" },
      });
      if (res.status === 429 && attempt < 4) {
        await sleep(30_000 / 4);
        continue;
      }
      if (!res.ok) throw new Error(`Airtable ${res.status}: ${(await res.text()).slice(0, 300)}`);
      return (await res.json()) as T;
    }
  }

  /** PATCH with performUpsert: create or update by a merge field, 10 records per request. */
  private async upsert(table: string, mergeOn: string, rows: Record<string, unknown>[]) {
    const ids: Record<string, string> = {};
    for (let i = 0; i < rows.length; i += 10) {
      const res = await this.call<{ records: { id: string; fields: Record<string, unknown> }[] }>(
        `${API}/${this.base}/${encodeURIComponent(table)}`,
        {
          method: "PATCH",
          body: JSON.stringify({
            performUpsert: { fieldsToMergeOn: [mergeOn] },
            typecast: true,
            records: rows.slice(i, i + 10).map((fields) => ({ fields })),
          }),
        },
      );
      for (const r of res.records) ids[String(r.fields[mergeOn])] = r.id;
    }
    return ids;
  }

  private async attach(recordId: string, field: string, file: string, contentType: string) {
    const buf = fs.readFileSync(file);
    if (buf.length > 5 * 1024 * 1024) {
      console.warn(`[airtable] ${path.basename(file)} is over 5 MB, not uploaded`);
      return;
    }
    await this.call(`${CONTENT_API}/${this.base}/${recordId}/${encodeURIComponent(field)}/uploadAttachment`, {
      method: "POST",
      body: JSON.stringify({ contentType, filename: path.basename(file), file: buf.toString("base64") }),
    });
  }

  async pushCreatives(creatives: Creative[]) {
    const known = await this.recordIndex();
    const ids = await this.upsert(
      config.store.creativesTable,
      "Creative ID",
      creatives.map((c) => ({
        "Creative ID": c.id,
        Concept: c.concept_id,
        Locale: c.locale,
        Format: c.format,
        Angle: c.angle,
        "Hook type": c.hook_type,
        Headline: c.headline,
        Subline: c.subline,
        CTA: c.cta,
        "Primary text": c.primary_text,
        Status: c.status,
        "Meta ad ID": c.meta_ad_id ?? "",
        "QA notes": c.qa.join("\n"),
        Created: c.created_at,
      })),
    );
    // Attachments only for records that are new on the board; status updates do not re-upload files.
    for (const c of creatives) {
      const id = ids[c.id];
      if (!id || known.has(c.id)) continue;
      await this.attach(id, "Image", path.join(config.outDir, c.image_path), "image/jpeg");
      if (c.video_path) await this.attach(id, "Video", path.join(config.outDir, c.video_path), "video/mp4");
    }
  }

  async pushTrends(trends: Trend[]) {
    await this.upsert(
      config.store.trendsTable,
      "Angle",
      trends.map((t) => ({
        Angle: t.angle,
        Ads: t.ads,
        Advertisers: t.advertisers,
        "Avg days running": t.avg_days_running,
        "Long runners": t.long_runners,
        "Top hooks": t.top_hook_types.join(", "),
        Score: t.score,
        Examples: t.examples.join("\n"),
      })),
    );
  }

  private async listAll(fields: string[]) {
    const rows: { id: string; fields: Record<string, unknown> }[] = [];
    let offset = "";
    do {
      const q = new URLSearchParams({ pageSize: "100" });
      fields.forEach((f) => q.append("fields[]", f));
      if (offset) q.set("offset", offset);
      const res = await this.call<{ records: typeof rows; offset?: string }>(
        `${API}/${this.base}/${encodeURIComponent(config.store.creativesTable)}?${q}`,
      );
      rows.push(...res.records);
      offset = res.offset ?? "";
    } while (offset);
    return rows;
  }

  private async recordIndex() {
    return new Set((await this.listAll(["Creative ID"])).map((r) => String(r.fields["Creative ID"])));
  }

  async pullStatuses() {
    const out: Record<string, CreativeStatus> = {};
    for (const r of await this.listAll(["Creative ID", "Status"])) {
      const status = String(r.fields.Status ?? "");
      if (["draft", "approved", "rejected", "launched", "fatigued"].includes(status)) {
        out[String(r.fields["Creative ID"])] = status as CreativeStatus;
      }
    }
    return out;
  }
}

export function createBoard(): ReviewBoard {
  return config.store.provider === "airtable" ? new AirtableBoard() : new LocalBoard();
}
