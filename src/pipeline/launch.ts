// Launch approved creatives to Meta Ads through the Marketing API. Everything is created PAUSED: the pipeline prepares
// the test, a person presses play in Ads Manager. Structure: one campaign per test, per locale two ad sets split by
// placement (feed gets the 4:5 cut, Reels and Stories get the 9:16 cut), one ad per concept in each ad set.
import fs from "node:fs";
import path from "node:path";
import { config } from "../config.js";
import { logRun, saveState, type LaunchRecord } from "../state.js";
import type { Brief, Creative, Format } from "../types.js";
import type { Ctx } from "./context.js";

export const PLACEMENTS: { key: string; label: string; format: Format; targeting: Record<string, string[]> }[] = [
  {
    key: "feed",
    label: "Feed",
    format: "4x5",
    targeting: { publisher_platforms: ["facebook", "instagram"], facebook_positions: ["feed"], instagram_positions: ["stream"] },
  },
  {
    key: "vertical",
    label: "Reels & Stories",
    format: "9x16",
    targeting: {
      publisher_platforms: ["facebook", "instagram"],
      facebook_positions: ["story", "facebook_reels"],
      instagram_positions: ["story", "reels"],
    },
  },
];

export interface PlannedAd {
  creative: Creative;
  name: string;
}
export interface PlannedAdSet {
  name: string;
  locale: string;
  placement: string;
  params: Record<string, unknown>;
  ads: PlannedAd[];
}
export interface LaunchPlan {
  campaign: Record<string, unknown>;
  adSets: PlannedAdSet[];
}

/** Pure: which campaign, ad sets and ads the approved creatives turn into. */
export function buildLaunchPlan(creatives: Creative[], brief: Brief, opts: { date: string; appId?: string; budgetMinor: number; objective: string }): LaunchPlan {
  const app = Boolean(opts.appId);
  const approved = creatives.filter((c) => c.status === "approved"); // a person approved it, or it does not ship
  const campaign = {
    name: `${brief.app.name} | creative test | ${opts.date}`,
    objective: app ? "OUTCOME_APP_PROMOTION" : opts.objective,
    status: "PAUSED",
    special_ad_categories: [],
    is_adset_budget_sharing_enabled: false,
  };
  const adSets: PlannedAdSet[] = [];
  for (const locale of brief.locales) {
    for (const p of PLACEMENTS) {
      const creatives = approved.filter((c) => c.locale === locale.code && c.format === p.format);
      if (!creatives.length) continue;
      adSets.push({
        name: `${locale.code} | ${p.label} | ${opts.date}`,
        locale: locale.code,
        placement: p.key,
        params: {
          daily_budget: opts.budgetMinor,
          billing_event: "IMPRESSIONS",
          optimization_goal: app ? "APP_INSTALLS" : "LINK_CLICKS",
          bid_strategy: "LOWEST_COST_WITHOUT_CAP",
          status: "PAUSED",
          ...(app
            ? { promoted_object: { application_id: opts.appId, object_store_url: brief.app.store_url } }
            : { destination_type: "WEBSITE" }),
          targeting: {
            geo_locations: { countries: locale.countries },
            age_min: brief.targeting.age_min,
            age_max: brief.targeting.age_max,
            genders: brief.targeting.genders,
            ...p.targeting,
            targeting_automation: { advantage_audience: 0 },
          },
        },
        ads: creatives.map((c) => ({ creative: c, name: `${c.concept_id} | ${c.angle} | ${c.hook_type} | ${c.format}` })),
      });
    }
  }
  return { campaign, adSets };
}

interface Call {
  method: "POST" | "GET";
  path: string;
  params: Record<string, unknown>;
}

class MetaApi {
  calls: Call[] = [];
  private n = 0;
  constructor(private dryRun: boolean) {}

  async post(p: string, params: Record<string, unknown>): Promise<Record<string, any>> {
    const logged = { ...params };
    if (typeof logged.bytes === "string") logged.bytes = `<${Math.round((logged.bytes as string).length * 0.75 / 1024)} KB base64>`;
    this.calls.push({ method: "POST", path: p, params: logged });
    if (this.dryRun) {
      this.n += 1;
      if (p.endsWith("/adimages")) return { images: { [String(params.name)]: { hash: `dryrun_hash_${this.n}` } } };
      return { id: `dryrun_${p.split("/").pop()}_${this.n}` };
    }
    const body = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) body.set(k, typeof v === "string" ? v : JSON.stringify(v));
    body.set("access_token", config.meta.token);
    const res = await fetch(`https://graph.facebook.com/${config.meta.apiVersion}/${p}`, { method: "POST", body });
    const data = (await res.json()) as Record<string, any>;
    if (!res.ok || data.error) {
      const e = data.error ?? {};
      throw new Error(`Meta ${p}: ${e.message ?? res.status} (code ${e.code}, subcode ${e.error_subcode}, trace ${e.fbtrace_id})`);
    }
    return data;
  }
}

export async function launch(ctx: Ctx): Promise<LaunchRecord | null> {
  const plan = buildLaunchPlan(ctx.state.creatives, ctx.brief, {
    date: new Date().toISOString().slice(0, 10),
    appId: process.env.META_APP_ID || undefined,
    budgetMinor: config.meta.dailyBudgetMinor,
    objective: config.meta.objective,
  });
  if (!plan.adSets.length) {
    logRun(ctx.state, "launch", "nothing approved for a placement Meta runs (4x5 feed, 9x16 Reels and Stories)");
    saveState(ctx.state);
    return null;
  }
  if (!config.meta.dryRun && !config.meta.pageId) throw new Error("META_PAGE_ID is required for a live launch");

  const api = new MetaApi(config.meta.dryRun);
  const act = `act_${config.meta.adAccountId || "DRY_RUN"}`;
  const pageId = config.meta.pageId || "DRY_RUN_PAGE";
  const record: LaunchRecord = { at: new Date().toISOString(), dry_run: config.meta.dryRun, campaign_id: "", ad_sets: [], ads: [] };

  // Upload each image once; Meta deduplicates by hash.
  const hashes = new Map<string, string>();
  for (const c of plan.adSets.flatMap((s) => s.ads.map((a) => a.creative))) {
    if (hashes.has(c.id)) continue;
    const name = `${c.id}.jpg`;
    const bytes = fs.readFileSync(path.join(config.outDir, c.image_path)).toString("base64");
    const res = await api.post(`${act}/adimages`, { name, bytes });
    hashes.set(c.id, (Object.values(res.images ?? {})[0] as { hash: string }).hash);
  }

  record.campaign_id = (await api.post(`${act}/campaigns`, plan.campaign)).id;
  const appId = process.env.META_APP_ID;
  for (const set of plan.adSets) {
    const adSetId = (await api.post(`${act}/adsets`, { name: set.name, campaign_id: record.campaign_id, ...set.params })).id;
    record.ad_sets.push({ id: adSetId, name: set.name, locale: set.locale, placement: set.placement });
    for (const ad of set.ads) {
      const c = ad.creative;
      const link = ctx.brief.app.store_url;
      const creativeId = (
        await api.post(`${act}/adcreatives`, {
          name: `${c.id}`,
          object_story_spec: {
            page_id: pageId,
            link_data: {
              image_hash: hashes.get(c.id),
              link,
              message: c.primary_text,
              name: c.headline,
              description: c.subline,
              call_to_action: appId
                ? { type: "INSTALL_MOBILE_APP", value: { application: appId, link } }
                : { type: "LEARN_MORE", value: { link } },
            },
          },
        })
      ).id;
      const adId = (await api.post(`${act}/ads`, { name: ad.name, adset_id: adSetId, creative: { creative_id: creativeId }, status: "PAUSED" })).id;
      record.ads.push({ id: adId, creative_id: c.id, ad_set_id: adSetId });
      c.status = "launched";
      c.meta_ad_id = adId;
    }
  }

  fs.writeFileSync(path.join(config.outDir, "meta-launch.json"), JSON.stringify({ record, calls: api.calls }, null, 2));
  ctx.state.launches.push(record);
  saveState(ctx.state);
  await ctx.board.pushCreatives(ctx.state.creatives.filter((c) => c.status === "launched"));
  logRun(
    ctx.state,
    "launch",
    `${record.dry_run ? "DRY RUN, " : ""}1 campaign, ${record.ad_sets.length} ad sets, ${record.ads.length} ads, all PAUSED; ` +
      `${api.calls.length} Marketing API calls (${hashes.size} image uploads) written to meta-launch.json`,
  );
  saveState(ctx.state);
  return record;
}
