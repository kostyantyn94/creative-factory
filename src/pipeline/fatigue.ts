// Creative fatigue watch. Daily insights per ad; a creative is fatigued when its CTR falls well below its own best
// window while frequency climbs (the same people keep seeing it), or when its cost per install drifts above target as
// CTR slides. Fatigued winners are not just paused: their angle proved it sells, so new hooks on the same angle go
// straight into production. Cheap, stable creatives are flagged for scaling.
import { config } from "../config.js";
import { rng } from "../providers/image.js";
import { logRun, saveState } from "../state.js";
import type { DailyInsight, FatigueVerdict } from "../types.js";
import type { Ctx } from "./context.js";
import { produce } from "./produce.js";

export interface FatigueThresholds {
  ctrDrop: number;
  frequency: number;
  targetCpi: number;
  minImpressions: number;
}

const sum = (xs: DailyInsight[], k: keyof Omit<DailyInsight, "date">) => xs.reduce((s, x) => s + x[k], 0);
const ctrOf = (xs: DailyInsight[]) => (sum(xs, "impressions") ? sum(xs, "clicks") / sum(xs, "impressions") : 0);

/** Pure: verdict for one ad from its daily insights, oldest first. */
export function judge(adId: string, creativeId: string, days: DailyInsight[], t: FatigueThresholds): FatigueVerdict {
  const recent = days.slice(-3);
  let peak = 0;
  for (let i = 0; i + 3 <= Math.max(3, days.length - 3); i++) peak = Math.max(peak, ctrOf(days.slice(i, i + 3)));
  const ctrRecent = ctrOf(recent);
  const installs = sum(recent, "installs");
  const spendRecent = sum(recent, "spend");
  const cpi = installs ? spendRecent / installs : null;
  const ipm = sum(recent, "impressions") ? (installs / sum(recent, "impressions")) * 1000 : 0;
  const frequency = days.at(-1)?.frequency ?? 0;
  const drop = peak ? 1 - ctrRecent / peak : 0;
  const base = {
    ad_id: adId,
    creative_id: creativeId,
    ctr_peak: round(peak * 100, 2),
    ctr_recent: round(ctrRecent * 100, 2),
    cpi_recent: cpi === null ? null : round(cpi, 2),
    ipm_recent: round(ipm, 2),
    frequency: round(frequency, 2),
    spend: round(sum(days, "spend"), 2),
  };
  const reasons: string[] = [];
  if (sum(days, "impressions") < t.minImpressions || days.length < 4) {
    return { ...base, status: "learning", reasons: ["not enough delivery yet to judge"] };
  }
  if (drop >= t.ctrDrop) reasons.push(`CTR ${base.ctr_recent}% is ${Math.round(drop * 100)}% below its peak ${base.ctr_peak}%`);
  if (frequency >= t.frequency) reasons.push(`frequency ${base.frequency} >= ${t.frequency}`);
  if (cpi !== null && cpi > t.targetCpi * 1.3) reasons.push(`CPI ${base.cpi_recent} is over 130% of target ${t.targetCpi}`);
  if (cpi === null) reasons.push("no installs in the last 3 days");

  const fatigued = (drop >= t.ctrDrop && frequency >= t.frequency) || (cpi !== null && cpi > t.targetCpi * 1.3 && drop >= t.ctrDrop / 2);
  if (fatigued) return { ...base, status: "fatigued", reasons };
  if (cpi !== null && cpi <= t.targetCpi * 0.8 && drop < t.ctrDrop / 2 && frequency < t.frequency * 0.8) {
    return { ...base, status: "scale", reasons: [`CPI ${base.cpi_recent} is 20%+ under target with stable CTR: raise budget`] };
  }
  if (reasons.length || drop >= t.ctrDrop / 2) return { ...base, status: "watch", reasons: reasons.length ? reasons : [`CTR down ${Math.round(drop * 100)}% from peak`] };
  return { ...base, status: "healthy", reasons: [] };
}

const round = (x: number, d: number) => Math.round(x * 10 ** d) / 10 ** d;

export type DeliveryProfile = "fatigue" | "winner" | "steady";

/**
 * Offline stand-in for the Insights API: 10 days of delivery per ad with a believable shape. A fatiguing concept's CTR
 * decays after day 4 while its frequency climbs; a winner converts better and stays cheap; steady ones hold.
 */
export function simulateInsights(adId: string, profile: DeliveryProfile, days = 10): DailyInsight[] {
  const r = rng(adId);
  const baseCtr = (profile === "winner" ? 0.015 : 0.011) + r() * 0.004;
  const cvr = profile === "winner" ? 0.3 + r() * 0.04 : 0.2 + r() * 0.04;
  const cpm = 9 + r() * 4;
  const out: DailyInsight[] = [];
  let reach = 0;
  let impressionsTotal = 0;
  for (let d = 0; d < days; d++) {
    const impressions = Math.round(5000 + r() * 3000);
    const decay = profile === "fatigue" && d >= 4 ? Math.pow(0.86, d - 3) : 1;
    const ctr = baseCtr * decay * (0.93 + r() * 0.14);
    const clicks = Math.round(impressions * ctr);
    impressionsTotal += impressions;
    // Fatiguing ads saturate a small audience; others keep finding new people.
    reach += Math.round(impressions * (profile === "fatigue" ? Math.max(0.12, 0.75 - d * 0.1) : 0.72 - d * 0.02));
    out.push({
      date: new Date(Date.now() - (days - d) * 86_400_000).toISOString().slice(0, 10),
      impressions,
      clicks,
      installs: Math.round(clicks * cvr),
      spend: round((impressions / 1000) * cpm, 2),
      frequency: round(impressionsTotal / Math.max(reach, 1), 2),
    });
  }
  return out;
}

async function fetchInsights(adId: string): Promise<DailyInsight[]> {
  const q = new URLSearchParams({
    fields: "impressions,clicks,spend,frequency,actions",
    time_increment: "1",
    date_preset: "last_14d",
    access_token: config.meta.token,
  });
  const res = await fetch(`https://graph.facebook.com/${config.meta.apiVersion}/${adId}/insights?${q}`);
  if (!res.ok) throw new Error(`Meta insights ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const data = (await res.json()) as { data: Record<string, any>[] };
  return data.data.map((d) => ({
    date: d.date_start,
    impressions: Number(d.impressions ?? 0),
    clicks: Number(d.clicks ?? 0),
    spend: Number(d.spend ?? 0),
    frequency: Number(d.frequency ?? 0),
    installs: Number(
      (d.actions as { action_type: string; value: string }[] | undefined)?.find((a) => a.action_type === "mobile_app_install")?.value ?? 0,
    ),
  }));
}

export async function watchFatigue(ctx: Ctx, opts: { autoReplace?: boolean; replacements?: number } = {}): Promise<FatigueVerdict[]> {
  const live = ctx.state.creatives.filter((c) => c.meta_ad_id && (c.status === "launched" || c.status === "fatigued"));
  const simulated = config.meta.dryRun;
  const verdicts: FatigueVerdict[] = [];
  // Simulation: the first launched concept wears out, the second is a winner, the rest hold steady.
  const conceptOrder = [...new Set(live.map((c) => c.concept_id))];
  const profileOf = (conceptId: string): DeliveryProfile =>
    ({ 0: "fatigue", 1: "winner" } as Record<number, DeliveryProfile>)[conceptOrder.indexOf(conceptId)] ?? "steady";
  for (const c of live) {
    const adId = c.meta_ad_id!;
    const days = simulated ? simulateInsights(adId, profileOf(c.concept_id)) : await fetchInsights(adId);
    ctx.state.insights[adId] = days;
    verdicts.push(judge(adId, c.id, days, config.fatigue));
  }
  ctx.state.verdicts = verdicts;

  const fatiguedConcepts = new Set<string>();
  for (const v of verdicts.filter((x) => x.status === "fatigued")) {
    const c = ctx.state.creatives.find((x) => x.id === v.creative_id)!;
    c.status = "fatigued";
    fatiguedConcepts.add(c.concept_id);
  }
  saveState(ctx.state);
  await ctx.board.pushCreatives(ctx.state.creatives.filter((c) => c.status === "fatigued"));

  const count = (s: FatigueVerdict["status"]) => verdicts.filter((v) => v.status === s).length;
  logRun(
    ctx.state,
    "fatigue",
    `${simulated ? "SIMULATED insights, " : ""}${verdicts.length} live ads: ${count("fatigued")} fatigued, ${count("watch")} watch, ` +
      `${count("scale")} to scale, ${count("healthy")} healthy, ${count("learning")} learning`,
  );

  if (opts.autoReplace) {
    for (const conceptId of fatiguedConcepts) {
      const concept = ctx.state.concepts.find((c) => c.id === conceptId);
      if (!concept || ctx.state.concepts.some((c) => c.parent_id === conceptId)) continue; // one replacement round per concept
      await produce(ctx, { iterateOn: concept, count: opts.replacements ?? 2 });
    }
  }
  saveState(ctx.state);
  return verdicts;
}
