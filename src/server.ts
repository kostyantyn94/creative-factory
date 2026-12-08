// HTTP API that n8n (or anything else) drives, plus the review gallery. One job at a time: generation and launch write
// the same state file, so concurrent requests get 409 instead of racing.
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { config, describeProviders } from "./config.js";
import { createContext, settleUsage, type Ctx } from "./pipeline/context.js";
import { watchFatigue } from "./pipeline/fatigue.js";
import { launch } from "./pipeline/launch.js";
import { produce, setStatus, syncReview } from "./pipeline/produce.js";
import { research } from "./pipeline/research.js";
import { writeReport } from "./report.js";
import type { CreativeStatus } from "./types.js";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".json": "application/json",
  ".jpg": "image/jpeg",
  ".png": "image/png",
  ".mp4": "video/mp4",
  ".mp3": "audio/mpeg",
};

let busy: string | null = null;

const send = (res: http.ServerResponse, code: number, body: unknown) => {
  res.writeHead(code, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
};

async function readJson(req: http.IncomingMessage): Promise<Record<string, any>> {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  return raw ? JSON.parse(raw) : {};
}

/** Run a pipeline step with a fresh context (state re-read from disk), then refresh the report. */
async function job<T>(name: string, fn: (ctx: Ctx) => Promise<T>): Promise<T> {
  if (busy) throw Object.assign(new Error(`busy with ${busy}`), { status: 409 });
  busy = name;
  try {
    const ctx = createContext();
    const out = await fn(ctx);
    settleUsage(ctx);
    writeReport(ctx.state, ctx.brief);
    return out;
  } finally {
    busy = null;
  }
}

function serveFile(res: http.ServerResponse, rel: string) {
  const file = path.resolve(config.outDir, rel);
  if (!file.startsWith(config.outDir) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    return send(res, 404, { error: "not found" });
  }
  res.writeHead(200, { "Content-Type": MIME[path.extname(file)] ?? "application/octet-stream" });
  fs.createReadStream(file).pipe(res);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  const p = url.pathname;
  try {
    if (req.method === "GET" && p === "/health") return send(res, 200, { ok: true, busy, providers: describeProviders() });
    if (req.method === "GET" && p === "/") return serveFile(res, "index.html");
    if (req.method === "GET") return serveFile(res, decodeURIComponent(p.slice(1)));
    if (req.method !== "POST") return send(res, 405, { error: "method not allowed" });
    const body = await readJson(req);

    if (p === "/research") {
      const trends = await job("research", research);
      return send(res, 200, { trends: trends.slice(0, 5) });
    }
    if (p === "/generate") {
      const created = await job("generate", async (ctx) => {
        if (!ctx.state.trends.length) await research(ctx);
        return produce(ctx, { count: body.count, locales: body.locales, video: body.video !== false });
      });
      const concepts = [...new Set(created.map((c) => c.concept_id))];
      return send(res, 200, { concepts, creatives: created.length, videos: created.filter((c) => c.video_path).length });
    }
    if (p === "/sync") return send(res, 200, { changed: await job("sync", syncReview) });
    if (p === "/launch") {
      const record = await job("launch", async (ctx) => {
        await syncReview(ctx);
        return launch(ctx);
      });
      return send(res, 200, record ? { dry_run: record.dry_run, campaign_id: record.campaign_id, ad_sets: record.ad_sets.length, ads: record.ads.length } : { launched: 0 });
    }
    if (p === "/fatigue") {
      const verdicts = await job("fatigue", (ctx) => watchFatigue(ctx, { autoReplace: body.autoReplace !== false, replacements: body.replacements }));
      const pick = (s: string) => verdicts.filter((v) => v.status === s).map((v) => ({ creative_id: v.creative_id, reasons: v.reasons }));
      return send(res, 200, { checked: verdicts.length, fatigued: pick("fatigued"), scale: pick("scale"), watch: pick("watch").length });
    }
    const m = p.match(/^\/creatives\/([^/]+)\/status$/);
    if (m) {
      const status = body.status as CreativeStatus;
      if (!["approved", "rejected", "draft"].includes(status)) return send(res, 400, { error: "status must be approved, rejected or draft" });
      const n = await job("review", async (ctx) => setStatus(ctx, [decodeURIComponent(m[1])], status));
      return send(res, n ? 200 : 404, { updated: n });
    }
    return send(res, 404, { error: "not found" });
  } catch (err) {
    const e = err as Error & { status?: number };
    console.error(e);
    return send(res, e.status ?? 500, { error: e.message });
  }
});

server.listen(config.port, () => {
  console.log(`creative-factory on http://localhost:${config.port}  (${describeProviders()})`);
});
