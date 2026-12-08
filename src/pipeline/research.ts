// Competitor research: pull ads from the ad library, label each one (angle, hook type, offer), then rank angles by how
// much the market keeps paying for them. Ads that run for weeks are, with high probability, profitable for their owner.
import { logRun, saveState } from "../state.js";
import type { AdAnalysis, CompetitorAd, HookType, Trend } from "../types.js";
import type { Ctx } from "./context.js";

export const LONG_RUNNER_DAYS = 30;

export function daysRunning(ad: CompetitorAd, asOf = new Date()): number {
  const start = Date.parse(ad.start_date);
  const end = ad.stop_date ? Date.parse(ad.stop_date) : asOf.getTime();
  return Math.max(1, Math.round((end - start) / 86_400_000));
}

/** Group labelled ads by angle and score each angle: proven longevity first, then breadth of competition. */
export function aggregateTrends(ads: CompetitorAd[], analyses: AdAnalysis[], asOf = new Date()): Trend[] {
  const byId = new Map(ads.map((a) => [a.id, a]));
  const groups = new Map<string, { ad: CompetitorAd; a: AdAnalysis }[]>();
  for (const a of analyses) {
    const ad = byId.get(a.ad_id);
    if (!ad) continue;
    const key = a.angle.trim().toLowerCase();
    groups.set(key, [...(groups.get(key) ?? []), { ad, a }]);
  }
  const trends: Trend[] = [];
  for (const [angle, items] of groups) {
    const days = items.map(({ ad }) => daysRunning(ad, asOf));
    const hookCounts = new Map<HookType, number>();
    for (const { a } of items) hookCounts.set(a.hook_type, (hookCounts.get(a.hook_type) ?? 0) + 1);
    const longRunners = days.filter((d) => d >= LONG_RUNNER_DAYS).length;
    const advertisers = new Set(items.map(({ ad }) => ad.page_name)).size;
    const avg = Math.round(days.reduce((s, d) => s + d, 0) / days.length);
    trends.push({
      angle,
      ads: items.length,
      advertisers,
      avg_days_running: avg,
      long_runners: longRunners,
      top_hook_types: [...hookCounts.entries()].sort((x, y) => y[1] - x[1]).slice(0, 2).map(([h]) => h),
      examples: items
        .map((it, i) => ({ text: it.a.hook_text, d: days[i] }))
        .sort((x, y) => y.d - x.d)
        .slice(0, 2)
        .map((x) => `${x.text} (${x.d} days)`),
      score: Math.round((longRunners * 2 + advertisers + avg / LONG_RUNNER_DAYS) * 10) / 10,
    });
  }
  return trends.sort((x, y) => y.score - x.score);
}

export async function research(ctx: Ctx): Promise<Trend[]> {
  const { terms, countries } = ctx.brief.competitor_search;
  const ads = await ctx.adLibrary.search(terms, countries);
  const analyses = await ctx.llm.analyzeAds(ads, ctx.brief);
  const trends = aggregateTrends(ads, analyses);
  Object.assign(ctx.state, { ads, analyses, trends });
  await ctx.board.pushTrends(trends);
  logRun(
    ctx.state,
    "research",
    `${ads.length} competitor ads from ${new Set(ads.map((a) => a.page_name)).size} advertisers via ${ctx.adLibrary.name}; ` +
      `top angles: ${trends.slice(0, 3).map((t) => `${t.angle} (${t.long_runners} long-running)`).join(", ")}`,
  );
  saveState(ctx.state);
  return trends;
}
