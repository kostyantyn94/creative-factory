// Concepts in, review-ready creatives out: write concepts, transcreate them, guard the copy, render every locale in every
// placement format, cut a 9:16 video with voiceover, and put the drafts on the review board.
import fs from "node:fs";
import path from "node:path";
import { config } from "../config.js";
import { renderCreative } from "../render/creative.js";
import { renderVideo } from "../render/video.js";
import { logRun, saveState, upsertBy } from "../state.js";
import type { Concept, Creative, Locale, LocalizedCopy } from "../types.js";
import type { Ctx } from "./context.js";
import { fitCopy } from "./guard.js";

export interface ProduceOptions {
  count?: number;
  /** Replace a fatigued concept: new hooks on the same angle. */
  iterateOn?: Concept;
  locales?: string[];
  video?: boolean;
}

const rel = (...p: string[]) => p.join("/");

async function newConcepts(ctx: Ctx, opts: ProduceOptions): Promise<Concept[]> {
  const count = opts.count ?? ctx.brief.concepts;
  const drafts = await ctx.llm.writeConcepts({ brief: ctx.brief, trends: ctx.state.trends, count, iterateOn: opts.iterateOn });
  const taken = new Set(ctx.state.concepts.map((c) => c.id));
  const nextId = (prefix: string) => {
    let i = 1;
    while (taken.has(`${prefix}${i}`)) i++;
    taken.add(`${prefix}${i}`);
    return `${prefix}${i}`;
  };
  return drafts.map((d) => ({
    ...d,
    id: opts.iterateOn ? nextId(`${opts.iterateOn.id}r`) : nextId("c"),
    ...(opts.iterateOn ? { parent_id: opts.iterateOn.id } : {}),
  }));
}

async function localize(ctx: Ctx, concept: Concept, locales: Locale[]): Promise<LocalizedCopy[]> {
  const base = ctx.brief.base_locale;
  const foreign = locales.filter((l) => l.code !== base);
  const drafts = await ctx.llm.transcreate(ctx.brief, concept, foreign);
  const out: LocalizedCopy[] = [];
  for (const loc of locales) {
    const draft =
      loc.code === base
        ? { headline: concept.headline, subline: concept.subline, cta: concept.cta, primary_text: concept.primary_text, voiceover: concept.voiceover }
        : drafts[loc.code];
    if (!draft) {
      console.warn(`[localize] ${concept.id}: no copy returned for ${loc.code}, skipped`);
      continue;
    }
    const { copy, qa } = await fitCopy(draft, ctx.brief.limits, loc, (t, max, l, f) => ctx.llm.shorten(t, max, l, f));
    out.push({ concept_id: concept.id, locale: loc.code, ...copy, qa });
  }
  return out;
}

/** Render one creative (and, for 9:16, its voiced video) into the concept's folder. */
async function renderAssets(
  ctx: Ctx,
  concept: Concept,
  copy: LocalizedCopy,
  format: Creative["format"],
  background: Buffer,
  video: boolean,
): Promise<{ image_path: string; video_path?: string }> {
  const dir = path.join(config.outDir, "creatives", concept.id);
  const file = `${copy.locale}_${format}.jpg`;
  fs.writeFileSync(path.join(dir, file), await renderCreative(background, format, copy, ctx.brief));
  const out: { image_path: string; video_path?: string } = { image_path: rel("creatives", concept.id, file) };
  if (format === "9x16" && video) {
    const loc = ctx.brief.locales.find((l) => l.code === copy.locale)!;
    const voice = await ctx.tts.synthesize(copy.voiceover, loc);
    if (voice.audio) {
      ctx.stats.tts_calls += 1;
      ctx.stats.tts_chars += [...copy.voiceover].length;
    }
    const mp4 = `${copy.locale}_9x16.mp4`;
    await renderVideo(path.join(dir, file), voice, path.join(dir, mp4));
    out.video_path = rel("creatives", concept.id, mp4);
  }
  return out;
}

/**
 * Re-render every existing concept from the copy already written and checked: new backgrounds, images and voiced
 * videos, no LLM calls. Statuses, the launch and the fatigue verdicts stay as they are.
 */
export async function rerender(ctx: Ctx, opts: { video?: boolean } = {}): Promise<number> {
  const started = Date.now();
  const { concepts, copies, creatives } = ctx.state;
  const backgrounds = await Promise.all(concepts.map((c) => ctx.images.generate(c.visual_prompt, c.id)));
  let n = 0;
  for (const [i, concept] of concepts.entries()) {
    ctx.stats.image_generations += 1;
    const dir = path.join(config.outDir, "creatives", concept.id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "background.png"), backgrounds[i]);
    for (const copy of copies.filter((c) => c.concept_id === concept.id)) {
      for (const format of ctx.brief.formats) {
        const creative = creatives.find((c) => c.id === `${concept.id}_${copy.locale}_${format}`);
        if (!creative) continue;
        Object.assign(creative, await renderAssets(ctx, concept, copy, format, backgrounds[i], opts.video !== false));
        n++;
      }
    }
  }
  logRun(
    ctx.state,
    "rerender",
    `${n} creatives and ${creatives.filter((c) => c.video_path).length} videos re-rendered from saved copy: ${concepts.length} image generations ` +
      `(${ctx.images.name}), voice ${ctx.tts.name}, 0 LLM calls, ${((Date.now() - started) / 1000).toFixed(1)} s`,
  );
  saveState(ctx.state);
  return n;
}

export async function produce(ctx: Ctx, opts: ProduceOptions = {}): Promise<Creative[]> {
  const started = Date.now();
  const imagesBefore = ctx.stats.image_generations;
  const locales = ctx.brief.locales.filter((l) => !opts.locales || opts.locales.includes(l.code));
  const concepts = await newConcepts(ctx, opts);
  const created: Creative[] = [];
  const copies: LocalizedCopy[] = [];

  // The slow, network-bound work runs for every concept at once: one background image (every locale and format is cut
  // from it) and one transcreation call per concept. Rendering and voiceover stay sequential below.
  const prepared = await Promise.all(
    concepts.map(async (concept) => {
      const [background, localized] = await Promise.all([
        ctx.images.generate(concept.visual_prompt, concept.id),
        localize(ctx, concept, locales),
      ]);
      ctx.stats.image_generations += 1;
      return { concept, background, localized };
    }),
  );

  for (const { concept, background, localized } of prepared) {
    const dir = path.join(config.outDir, "creatives", concept.id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "background.png"), background);
    copies.push(...localized);

    for (const copy of localized) {
      for (const format of ctx.brief.formats) {
        const assets = await renderAssets(ctx, concept, copy, format, background, opts.video !== false);
        const creative: Creative = {
          id: `${concept.id}_${copy.locale}_${format}`,
          concept_id: concept.id,
          locale: copy.locale,
          format,
          angle: concept.angle,
          hook_type: concept.hook_type,
          headline: copy.headline,
          subline: copy.subline,
          cta: copy.cta,
          primary_text: copy.primary_text,
          ...assets,
          status: "draft",
          qa: copy.qa,
          created_at: new Date().toISOString(),
        };
        created.push(creative);
      }
    }
  }

  ctx.state.concepts = upsertBy(ctx.state.concepts, concepts, (c) => c.id);
  ctx.state.copies = upsertBy(ctx.state.copies, copies, (c) => `${c.concept_id}_${c.locale}`);
  ctx.state.creatives = upsertBy(ctx.state.creatives, created, (c) => c.id);
  saveState(ctx.state);
  await ctx.board.pushCreatives(created);

  const flagged = copies.filter((c) => c.qa.length).length;
  logRun(
    ctx.state,
    opts.iterateOn ? "replace" : "produce",
    `${concepts.length} concepts x ${locales.length} locales x ${ctx.brief.formats.length} formats = ${created.length} creatives, ` +
      `${created.filter((c) => c.video_path).length} videos, ${ctx.stats.image_generations - imagesBefore} image generations (${ctx.images.name}), ` +
      `${flagged} copies with QA notes, ${((Date.now() - started) / 1000).toFixed(1)} s, review on ${ctx.board.name}`,
  );
  saveState(ctx.state);
  return created;
}

/** Pull statuses people set on the board into the local state. */
export async function syncReview(ctx: Ctx): Promise<number> {
  const statuses = await ctx.board.pullStatuses();
  let changed = 0;
  for (const c of ctx.state.creatives) {
    const s = statuses[c.id];
    if (s && s !== c.status && c.status !== "launched" && c.status !== "fatigued") {
      c.status = s;
      changed++;
    }
  }
  if (changed) saveState(ctx.state);
  return changed;
}

export function setStatus(ctx: Ctx, ids: string[] | "all-drafts", status: Creative["status"]): number {
  let n = 0;
  for (const c of ctx.state.creatives) {
    // A launched or fatigued creative is live in the ad account; its status follows delivery, not review clicks.
    if (c.status === "launched" || c.status === "fatigued") continue;
    if ((ids === "all-drafts" && c.status === "draft") || (Array.isArray(ids) && ids.includes(c.id))) {
      c.status = status;
      n++;
    }
  }
  saveState(ctx.state);
  return n;
}
