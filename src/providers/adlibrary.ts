// Competitor ads. The Meta Ad Library API returns every ad delivered in the EU (ad_type=ALL), with its text and the dates
// it ran; how long an ad keeps running is the best public signal that it pays for itself.
import fs from "node:fs";
import path from "node:path";
import { config } from "../config.js";
import type { CompetitorAd } from "../types.js";

export interface AdLibrary {
  readonly name: string;
  search(terms: string[], countries: string[]): Promise<CompetitorAd[]>;
}

const FIELDS = [
  "id",
  "page_name",
  "ad_creative_bodies",
  "ad_creative_link_titles",
  "ad_delivery_start_time",
  "ad_delivery_stop_time",
  "publisher_platforms",
  "ad_snapshot_url",
].join(",");

interface ArchiveAd {
  id: string;
  page_name?: string;
  ad_creative_bodies?: string[];
  ad_creative_link_titles?: string[];
  ad_delivery_start_time?: string;
  ad_delivery_stop_time?: string;
  publisher_platforms?: string[];
  ad_snapshot_url?: string;
}

class MetaAdLibrary implements AdLibrary {
  readonly name = "meta ad library";
  constructor(private maxPagesPerTerm = 3) {}

  async search(terms: string[], countries: string[]): Promise<CompetitorAd[]> {
    const byId = new Map<string, CompetitorAd>();
    for (const term of terms) {
      const params = new URLSearchParams({
        search_terms: term,
        ad_reached_countries: JSON.stringify(countries),
        ad_type: "ALL",
        ad_active_status: "ALL",
        fields: FIELDS,
        limit: "50",
        access_token: config.adLibrary.token,
      });
      let url: string | undefined = `https://graph.facebook.com/${config.meta.apiVersion}/ads_archive?${params}`;
      for (let page = 0; url && page < this.maxPagesPerTerm; page++) {
        const res: Response = await fetch(url);
        if (!res.ok) throw new Error(`Ad Library ${res.status}: ${(await res.text()).slice(0, 300)}`);
        const data = (await res.json()) as { data: ArchiveAd[]; paging?: { next?: string } };
        for (const ad of data.data) {
          const body = ad.ad_creative_bodies?.[0]?.trim();
          if (!body || byId.has(ad.id)) continue;
          byId.set(ad.id, {
            id: ad.id,
            page_name: ad.page_name ?? "unknown",
            body,
            title: ad.ad_creative_link_titles?.[0] ?? "",
            start_date: ad.ad_delivery_start_time ?? new Date().toISOString().slice(0, 10),
            stop_date: ad.ad_delivery_stop_time ?? null,
            platforms: ad.publisher_platforms ?? [],
            snapshot_url: ad.ad_snapshot_url,
          });
        }
        url = data.paging?.next;
      }
    }
    return [...byId.values()];
  }
}

class MockAdLibrary implements AdLibrary {
  readonly name = "mock (fixture)";
  async search(): Promise<CompetitorAd[]> {
    const file = path.resolve("data/competitor_ads.mock.json");
    const { ads } = JSON.parse(fs.readFileSync(file, "utf8")) as {
      ads: (Omit<CompetitorAd, "start_date" | "stop_date"> & { started_days_ago: number; stopped_days_ago: number | null })[];
    };
    const day = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
    return ads.map(({ started_days_ago, stopped_days_ago, ...ad }) => ({
      ...ad,
      start_date: day(started_days_ago),
      stop_date: stopped_days_ago === null ? null : day(stopped_days_ago),
    }));
  }
}

export function createAdLibrary(): AdLibrary {
  return config.adLibrary.provider === "meta" ? new MetaAdLibrary() : new MockAdLibrary();
}
