import fs from "node:fs";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { judge, simulateInsights } from "../src/pipeline/fatigue.js";
import { charCount, fitCopy, policyFlags, trimToWords } from "../src/pipeline/guard.js";
import { buildLaunchPlan } from "../src/pipeline/launch.js";
import { aggregateTrends, daysRunning } from "../src/pipeline/research.js";
import { createAdLibrary } from "../src/providers/adlibrary.js";
import { createImageGen } from "../src/providers/image.js";
import { createLLM } from "../src/providers/llm.js";
import { headlineSize, renderCreative } from "../src/render/creative.js";
import { FORMATS, type Brief, type Creative, type DailyInsight } from "../src/types.js";

const brief = JSON.parse(fs.readFileSync("data/brief.json", "utf8")) as Brief;
const de = brief.locales.find((l) => l.code === "de-DE")!;
const en = brief.locales.find((l) => l.code === "en-US")!;
const T = { ctrDrop: 0.3, frequency: 2.5, targetCpi: 4, minImpressions: 3000 };

describe("copy guard", () => {
  const copy = { headline: "Kein Fitnessstudio, keine Matte, nur eine Wand und fünfzehn Minuten", subline: "ok", cta: "Los", primary_text: "ok", voiceover: "ok" };

  it("asks for a rewrite when a field is over its limit and records it", async () => {
    const { copy: out, qa } = await fitCopy(copy, brief.limits, de, async () => "Nur eine Wand. 15 Minuten.");
    expect(out.headline).toBe("Nur eine Wand. 15 Minuten.");
    expect(qa[0]).toMatch(/headline: \d+ chars over the 42 limit, rewritten to 26/);
  });

  it("trims at a word boundary when the rewrite still overflows", async () => {
    const { copy: out, qa } = await fitCopy(copy, brief.limits, de, async (t) => t);
    expect(charCount(out.headline)).toBeLessThanOrEqual(brief.limits.headline);
    expect(out.headline.endsWith(" ")).toBe(false);
    expect(qa[0]).toMatch(/trimmed, check it/);
  });

  it("survives a failing rewrite", async () => {
    const { copy: out, qa } = await fitCopy(copy, brief.limits, de, async () => {
      throw new Error("rate limited");
    });
    expect(charCount(out.headline)).toBeLessThanOrEqual(brief.limits.headline);
    expect(qa.join("\n")).toMatch(/rewrite failed \(rate limited\)/);
  });

  it("flags ad-policy risks in English copy", async () => {
    expect(policyFlags("Lose 9 kg with wall pilates")).toEqual(["specific weight-loss number"]);
    expect(policyFlags("See her before and after photos")).toEqual(["before/after claim"]);
    expect(policyFlags("15 minutes a day, at home")).toEqual([]);
    const { qa } = await fitCopy({ ...copy, headline: "Lose 5 kg fast", subline: "x" }, brief.limits, en, async (t) => t);
    expect(qa).toContain("policy: specific weight-loss number");
  });

  it("trimToWords never cuts inside a word when a boundary is close", () => {
    expect(trimToWords("one two three four", 12)).toBe("one two");
  });
});

describe("research", () => {
  it("ranks angles by long-running ads and breadth of advertisers", async () => {
    const ads = await createAdLibrary().search([], []);
    const analyses = await createLLM().analyzeAds(ads, brief);
    expect(analyses).toHaveLength(ads.length);
    const trends = aggregateTrends(ads, analyses);
    expect(trends[0].angle).toBe("wall pilates");
    expect(trends[0].long_runners).toBeGreaterThanOrEqual(3);
    for (let i = 1; i < trends.length; i++) expect(trends[i - 1].score).toBeGreaterThanOrEqual(trends[i].score);
  });

  it("counts days to the stop date for stopped ads", () => {
    const ad = { id: "x", page_name: "p", body: "b", title: "t", platforms: [], start_date: "2026-11-01", stop_date: "2026-11-11" };
    expect(daysRunning(ad, new Date("2026-12-08"))).toBe(10);
  });
});

describe("fatigue", () => {
  it("separates fatiguing, winning and steady delivery", () => {
    for (let i = 0; i < 8; i++) {
      expect(judge(`a${i}`, "c", simulateInsights(`f${i}`, "fatigue"), T).status).toBe("fatigued");
      expect(judge(`a${i}`, "c", simulateInsights(`w${i}`, "winner"), T).status).toBe("scale");
      expect(["healthy", "watch", "scale"]).toContain(judge(`a${i}`, "c", simulateInsights(`s${i}`, "steady"), T).status);
    }
  });

  it("does not judge an ad without enough delivery", () => {
    const days: DailyInsight[] = [{ date: "2026-12-01", impressions: 900, clicks: 9, installs: 2, spend: 9, frequency: 1.1 }];
    expect(judge("a", "c", days, T).status).toBe("learning");
  });

  it("does not call high frequency alone fatigue when CTR holds", () => {
    const days = Array.from({ length: 8 }, (_, d) => ({ date: `d${d}`, impressions: 6000, clicks: 80, installs: 20, spend: 66, frequency: 2 + d * 0.2 }));
    const v = judge("a", "c", days, T);
    expect(v.status).not.toBe("fatigued");
    expect(v.reasons.join(" ")).toMatch(/frequency/);
  });
});

describe("meta launch plan", () => {
  const mk = (concept: string, locale: string, format: Creative["format"]): Creative => ({
    id: `${concept}_${locale}_${format}`, concept_id: concept, locale, format, angle: "wall pilates", hook_type: "pain_point",
    headline: "h", subline: "s", cta: "c", primary_text: "p", image_path: "x.jpg", status: "approved", qa: [], created_at: "",
  });
  const approved = ["c1", "c2"].flatMap((c) => ["en-US", "de-DE"].flatMap((l) => (["1x1", "4x5", "9x16"] as const).map((f) => mk(c, l, f))));

  it("creates everything paused, one ad set per locale and placement, the right cut per placement", () => {
    const plan = buildLaunchPlan(approved, brief, { date: "2026-12-08", budgetMinor: 2000, objective: "OUTCOME_TRAFFIC" });
    expect(plan.campaign.status).toBe("PAUSED");
    expect(plan.adSets).toHaveLength(4);
    for (const s of plan.adSets) {
      expect(s.params.status).toBe("PAUSED");
      expect(s.ads).toHaveLength(2);
      const want = s.placement === "feed" ? "4x5" : "9x16";
      expect(s.ads.every((a) => a.creative.format === want)).toBe(true);
    }
    const deFeed = plan.adSets.find((s) => s.locale === "de-DE" && s.placement === "feed")!;
    expect((deFeed.params.targeting as any).geo_locations.countries).toEqual(["DE", "AT"]);
    expect((deFeed.params.targeting as any).instagram_positions).toEqual(["stream"]);
  });

  it("switches to app promotion when an app id is configured", () => {
    const plan = buildLaunchPlan(approved, brief, { date: "d", appId: "123", budgetMinor: 2000, objective: "OUTCOME_TRAFFIC" });
    expect(plan.campaign.objective).toBe("OUTCOME_APP_PROMOTION");
    expect(plan.adSets[0].params.optimization_goal).toBe("APP_INSTALLS");
    expect((plan.adSets[0].params.promoted_object as any).application_id).toBe("123");
  });

  it("launches nothing that is not approved", () => {
    const drafts: Creative[] = approved.map((c) => ({ ...c, status: "draft" }));
    const plan = buildLaunchPlan(drafts, brief, { date: "d", budgetMinor: 1, objective: "OUTCOME_TRAFFIC" });
    expect(plan.adSets).toHaveLength(0);
  });
});

describe("render", () => {
  it("outputs every placement at its exact size", async () => {
    const bg = await createImageGen().generate("p", "seed");
    for (const f of brief.formats) {
      const jpg = await renderCreative(bg, f, { headline: "No gym. No mat. Just a wall.", subline: "15-minute wall pilates", cta: "Get my plan" }, brief);
      const meta = await sharp(jpg).metadata();
      expect([meta.width, meta.height]).toEqual([FORMATS[f].width, FORMATS[f].height]);
    }
  });

  it("shrinks long headlines but keeps them readable", () => {
    expect(headlineSize("9x16", "Short")).toBeGreaterThan(headlineSize("9x16", "A much longer German headline that wraps"));
    expect(headlineSize("9x16", "x".repeat(200))).toBeGreaterThanOrEqual(72);
  });
});
