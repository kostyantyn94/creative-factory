// Run report for people: what the pipeline did, step by step, with the creatives one concept at a time and a language
// switcher instead of a wall of near-identical tiles. Opened as a file (or on GitHub Pages) it is read-only; served by
// `npm run serve` it gets approve/reject buttons on drafts.
import fs from "node:fs";
import path from "node:path";
import { config, describeProviders } from "./config.js";
import type { State } from "./state.js";
import type { Brief, Concept, Creative, DailyInsight, FatigueVerdict, Format } from "./types.js";

const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const PRICES: Record<string, [number, number]> = {
  "claude-opus-5-5": [4, 20],
  "claude-sonnet-5-5": [2, 10],
  "claude-haiku-5-5": [0.1, 0.5],
};

const HOOK_NAMES: Record<string, string> = {
  pain_point: "Pain point",
  transformation: "Transformation",
  social_proof: "Social proof",
  challenge: "Challenge",
  curiosity: "Curiosity",
  offer: "Offer",
  authority: "Expert",
};

const FORMAT_INFO: Record<Format, { label: string; where: string }> = {
  "1x1": { label: "Square 1:1", where: "AppLovin and other networks" },
  "4x5": { label: "Feed 4:5", where: "Facebook and Instagram feed" },
  "9x16": { label: "Vertical 9:16", where: "Reels, Stories, TikTok" },
};

const FLAGS: Record<string, string> = { "en-US": "EN", "de-DE": "DE", "fr-FR": "FR", "es-ES": "ES", "pt-BR": "PT", "it-IT": "IT" };

type ConceptState = "live" | "worn" | "new" | "approved" | "rejected";

function conceptState(creatives: Creative[]): ConceptState {
  if (creatives.some((c) => c.status === "fatigued")) return "worn";
  if (creatives.some((c) => c.status === "launched")) return "live";
  if (creatives.some((c) => c.status === "approved")) return "approved";
  if (creatives.length && creatives.every((c) => c.status === "rejected")) return "rejected";
  return "new";
}

const STATE_LABEL: Record<ConceptState, string> = {
  live: "Live on Meta (paused)",
  worn: "Worn out",
  new: "New · waiting for review",
  approved: "Approved · goes out with the next launch",
  rejected: "Rejected",
};

/** Daily CTR of a group of ads, summed per day. */
function dailyCtr(series: DailyInsight[][]): number[] {
  const days = Math.max(0, ...series.map((s) => s.length));
  return Array.from({ length: days }, (_, d) => {
    let imp = 0;
    let clk = 0;
    for (const s of series) {
      imp += s[d]?.impressions ?? 0;
      clk += s[d]?.clicks ?? 0;
    }
    return imp ? clk / imp : 0;
  });
}

function sparkline(values: number[], w = 140, h = 36): string {
  if (values.length < 2) return "";
  const max = Math.max(...values) || 1;
  const pts = values.map((v, i) => `${((i / (values.length - 1)) * w).toFixed(1)},${(h - (v / max) * (h - 6) - 3).toFixed(1)}`);
  return `<svg class="spark" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" aria-hidden="true"><polyline points="${pts.join(" ")}"/></svg>`;
}

function verdictBar(vs: FatigueVerdict[]): string {
  const order: FatigueVerdict["status"][] = ["fatigued", "watch", "healthy", "scale", "learning"];
  return `<div class="vbar">${order
    .map((s) => {
      const n = vs.filter((v) => v.status === s).length;
      return n ? `<span class="v-${s}" style="flex:${n}" title="${n} ${s}"></span>` : "";
    })
    .join("")}</div>`;
}

function conceptCard(concept: Concept, state: State, brief: Brief): string {
  const creatives = state.creatives.filter((c) => c.concept_id === concept.id);
  const cs = conceptState(creatives);
  const parent = concept.parent_id ? state.concepts.find((c) => c.id === concept.parent_id) : undefined;
  const children = state.concepts.filter((c) => c.parent_id === concept.id);
  const verdicts = state.verdicts.filter((v) => creatives.some((c) => c.id === v.creative_id));

  // Everything the language switcher needs, embedded per concept.
  const locales = brief.locales.filter((l) => creatives.some((c) => c.locale === l.code));
  const data = Object.fromEntries(
    locales.map((l) => {
      const copy = state.copies.find((c) => c.concept_id === concept.id && c.locale === l.code);
      const byFormat = Object.fromEntries(
        brief.formats.map((f) => {
          const c = creatives.find((x) => x.locale === l.code && x.format === f);
          return [f, c ? { id: c.id, img: c.image_path, status: c.status } : null];
        }),
      );
      const video = creatives.find((x) => x.locale === l.code && x.video_path)?.video_path ?? "";
      return [l.code, { language: l.language, headline: copy?.headline, primary: copy?.primary_text, vo: copy?.voiceover, qa: copy?.qa ?? [], video, formats: byFormat }];
    }),
  );
  const first = locales[0]?.code ?? brief.base_locale;
  const d0 = data[first];

  let perf = "";
  if (verdicts.length) {
    const fat = verdicts.filter((v) => v.status === "fatigued").length;
    const scale = verdicts.filter((v) => v.status === "scale").length;
    const ctr = dailyCtr(verdicts.map((v) => state.insights[v.ad_id] ?? []));
    const verdictText = fat
      ? `<b class="t-bad">${fat} of ${verdicts.length} ads wore out</b>: CTR fell from ${(Math.max(...ctr) * 100).toFixed(1)}% to ${((ctr.at(-1) ?? 0) * 100).toFixed(1)}% while the same people kept seeing them.`
      : scale
        ? `<b class="t-ok">${scale} of ${verdicts.length} ads are cheap and stable</b>: install cost under target, worth more budget.`
        : `<b>${verdicts.length} ads holding steady.</b>`;
    perf = `<div class="perf">${sparkline(ctr)}<p>${verdictText}<span class="muted"> Daily CTR across its ads.</span></p></div>`;
  }

  const lineage = parent
    ? `<p class="lineage">↳ Replaces <a href="#${esc(parent.id)}">${esc(parent.id)} · ${esc(parent.headline)}</a>: same angle, new hook.</p>`
    : children.length
      ? `<p class="lineage">→ Replaced by ${children.map((c) => `<a href="#${esc(c.id)}">${esc(c.id)}</a>`).join(" and ")}: same angle, new hooks.</p>`
      : "";

  const tiles = brief.formats
    .map((f) => {
      const c = d0?.formats[f];
      return `<figure class="fmt f${f}" data-format="${f}">
  <a class="imglink" href="${esc(c?.img ?? "")}" target="_blank"><img loading="lazy" src="${esc(c?.img ?? "")}" alt="${esc(`${FORMAT_INFO[f].label}: ${d0?.headline ?? ""}`)}"></a>
  <figcaption><b>${FORMAT_INFO[f].label}</b><span>${FORMAT_INFO[f].where}</span></figcaption>
  <div class="review" data-id="${esc(c?.id ?? "")}"><button data-status="approved">Approve</button><button data-status="rejected">Reject</button></div>
</figure>`;
    })
    .join("");

  return `<article class="concept" id="${esc(concept.id)}" data-locales='${esc(JSON.stringify(data))}'>
  <div class="video-col">
    <video controls preload="none" playsinline poster="${esc(d0?.formats["9x16"]?.img ?? "")}" src="${esc(d0?.video ?? "")}"></video>
    <p class="muted small">9:16 video with voiceover · ${esc(d0?.language ?? "")}</p>
  </div>
  <div class="body-col">
    <div class="topline"><span class="cid">${esc(concept.id)}</span><span class="state s-${cs}">${STATE_LABEL[cs]}</span></div>
    <h3>${esc(concept.headline)}</h3>
    <div class="tags"><span class="tag"><small>Angle</small> ${esc(concept.angle)}</span><span class="tag"><small>Hook</small> ${esc(HOOK_NAMES[concept.hook_type] ?? concept.hook_type)}</span></div>
    <p class="why"><b>Why test it:</b> ${esc(concept.rationale)}</p>
    ${lineage}
    ${perf}
    <div class="langs" role="tablist">${locales
      .map((l) => `<button role="tab" data-locale="${esc(l.code)}" aria-selected="${l.code === first}" title="${esc(l.language)}">${FLAGS[l.code] ?? esc(l.code)}</button>`)
      .join("")}</div>
    <div class="formats">${tiles}</div>
    <div class="copy">
      <p><small>Ad text</small><span class="c-primary">${esc(d0?.primary ?? "")}</span></p>
      <p><small>Voiceover</small><span class="c-vo">${esc(d0?.vo ?? "")}</span></p>
      <p class="qa"${d0?.qa.length ? "" : " hidden"}><small>Checks</small><span class="c-qa">${esc(d0?.qa.join("; ") ?? "")}</span></p>
    </div>
  </div>
</article>`;
}

export function writeReport(state: State, brief: Brief): string {
  const u = state.usage;
  const price = PRICES[config.llm.model];
  const llmCost = price && u.llm_calls ? (u.input_tokens / 1e6) * price[0] + (u.output_tokens / 1e6) * price[1] : null;
  const launch = state.launches.at(-1);
  const originals = state.concepts.filter((c) => !c.parent_id);
  const replacements = state.concepts.filter((c) => c.parent_id);
  const videos = state.creatives.filter((c) => c.video_path).length;
  const fatigued = state.verdicts.filter((v) => v.status === "fatigued").length;
  const scale = state.verdicts.filter((v) => v.status === "scale").length;
  const maxScore = Math.max(1, ...state.trends.map((t) => t.score));
  const simulated = config.meta.dryRun;

  const steps = [
    ["Research", `${state.ads.length} competitor ads`, `→ ${state.trends.length} angles ranked`],
    ["Concepts", `${originals.length} ideas`, "written from the winning angles"],
    ["Production", `${state.creatives.length} creatives`, `${brief.locales.length} languages × ${brief.formats.length} formats`],
    ["Video", `${videos} videos`, "9:16 with voiceover"],
    ["Review", "Approve / reject", "nothing ships without a person"],
    ["Launch", `${launch?.ads.length ?? 0} Meta ads`, "created paused"],
    ["Fatigue watch", `${fatigued} worn out`, `→ ${replacements.length} replacements`],
  ];

  // Launch matrix: locale x placement, number of ads.
  const placements = [...new Set(launch?.ad_sets.map((s) => s.placement) ?? [])];
  const placementName: Record<string, string> = { feed: "Feed · 4:5", vertical: "Reels & Stories · 9:16" };
  const matrix = launch
    ? `<table class="matrix"><thead><tr><th></th>${placements.map((p) => `<th>${esc(placementName[p] ?? p)}</th>`).join("")}</tr></thead><tbody>
${brief.locales
  .map(
    (l) => `<tr><th>${FLAGS[l.code] ?? esc(l.code)} <span class="muted">${esc(l.countries.join(", "))}</span></th>${placements
      .map((p) => {
        const set = launch.ad_sets.find((s) => s.locale === l.code && s.placement === p);
        const n = set ? launch.ads.filter((a) => a.ad_set_id === set.id).length : 0;
        return `<td>${n ? `<span class="pill">${n} ads</span>` : "–"}</td>`;
      })
      .join("")}</tr>`,
  )
  .join("")}
</tbody></table>`
    : "";

  const fatigueRows = state.concepts
    .map((c) => {
      const ids = new Set(state.creatives.filter((x) => x.concept_id === c.id).map((x) => x.id));
      const vs = state.verdicts.filter((v) => ids.has(v.creative_id));
      if (!vs.length) return "";
      const f = vs.filter((v) => v.status === "fatigued").length;
      const s = vs.filter((v) => v.status === "scale").length;
      const children = state.concepts.filter((x) => x.parent_id === c.id);
      const action = f
        ? `Replaced by ${children.map((x) => `<a href="#${esc(x.id)}">${esc(x.id)}</a>`).join(" and ") || "new hooks"}`
        : s > vs.length / 2
          ? "Raise the budget"
          : "Keep running";
      return `<tr><td><a href="#${esc(c.id)}">${esc(c.id)}</a> ${esc(c.headline)}</td><td>${verdictBar(vs)}<span class="muted small">${f} worn out · ${s} to scale · ${vs.length - f - s} steady</span></td><td>${sparkline(dailyCtr(vs.map((v) => state.insights[v.ad_id] ?? [])), 110, 30)}</td><td><b>${action}</b></td></tr>`;
    })
    .join("");

  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Creative Factory · AI creative production for mobile UA</title>
<style>
:root{--bg:#f7f6f9;--card:#fff;--ink:#16131d;--mute:#6c6678;--line:#e6e3ec;--accent:${brief.brand.accent};--brand:${brief.brand.primary};
--ok:#18794e;--ok-bg:#ddf3e6;--bad:#c0392b;--bad-bg:#fde4e1;--warn:#a86412;--warn-bg:#fcefd8;--info:#2d5fb3;--info-bg:#e1ebfb}
@media (prefers-color-scheme:dark){:root{--bg:#121016;--card:#1b1821;--ink:#eeebf3;--mute:#a19aae;--line:#2d2935;
--ok-bg:#163527;--bad-bg:#3a1c19;--warn-bg:#382a14;--info-bg:#18264a;--ok:#5fd39b;--bad:#ff8a7a;--warn:#f0b560;--info:#86aaf0}}
*{box-sizing:border-box}html{scroll-behavior:smooth}
body{margin:0;font:16px/1.55 Inter,system-ui,-apple-system,"Segoe UI",sans-serif;background:var(--bg);color:var(--ink)}
main{max-width:1180px;margin:0 auto;padding:48px 24px 96px}
a{color:inherit;text-decoration-color:var(--accent);text-underline-offset:3px}
h1{font-size:clamp(30px,4.2vw,46px);line-height:1.08;letter-spacing:-.025em;margin:0 0 14px;max-width:900px}
h2{font-size:26px;letter-spacing:-.015em;margin:0 0 6px}h3{font-size:24px;line-height:1.2;letter-spacing:-.01em;margin:6px 0 10px}
.lead{font-size:18px;color:var(--mute);max-width:760px;margin:0}.muted{color:var(--mute)}.small{font-size:13px}
.eyebrow{display:inline-block;font-size:13px;font-weight:600;color:var(--accent);margin-bottom:10px;letter-spacing:.02em}
section{margin-top:72px}.section-head{margin-bottom:22px;max-width:780px}.section-head p{margin:0;color:var(--mute)}
.reel{display:grid;grid-template-columns:repeat(6,1fr);gap:12px;margin:30px 0 0}
.reel-item{display:block;text-decoration:none;color:inherit}
.reel-item video,.reel-item img{display:block;width:100%;aspect-ratio:9/16;object-fit:cover;border-radius:14px;background:#000;box-shadow:0 10px 30px rgba(20,10,40,.18)}
.reel-item span{display:block;font-size:13px;line-height:1.35;margin-top:8px;color:var(--mute)}.reel-item b{color:var(--ink)}
.reel-item:hover video,.reel-item:hover img{outline:3px solid var(--accent);outline-offset:2px}
.steps{display:grid;grid-template-columns:repeat(7,1fr);gap:10px;margin:40px 0 0;counter-reset:s}
.step{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:14px 14px 16px;position:relative}
.step::before{counter-increment:s;content:counter(s);display:inline-grid;place-items:center;width:22px;height:22px;border-radius:50%;background:var(--brand);color:#fff;font-size:12px;font-weight:700}
.step:not(:last-child)::after{content:"";position:absolute;right:-9px;top:50%;width:8px;height:2px;background:var(--line)}
.step h4{margin:10px 0 2px;font-size:13px;color:var(--mute);font-weight:600;text-transform:uppercase;letter-spacing:.04em}
.step b{display:block;font-size:19px;line-height:1.2}.step span{font-size:13px;color:var(--mute)}
.note{margin-top:14px;font-size:14px;color:var(--mute)}
.bars{display:grid;gap:10px;background:var(--card);border:1px solid var(--line);border-radius:16px;padding:20px 22px}
.bar-row{display:grid;grid-template-columns:170px 1fr;gap:16px;align-items:start}
.bar-row .name{font-weight:600;padding-top:2px}.bar-track{height:12px;border-radius:6px;background:var(--line);overflow:hidden;margin:6px 0}
.bar-fill{height:100%;border-radius:6px;background:linear-gradient(90deg,var(--brand),var(--accent))}
.bar-meta{font-size:13px;color:var(--mute)}.bar-meta q{color:var(--ink)}
.concept{display:grid;grid-template-columns:270px 1fr;gap:28px;background:var(--card);border:1px solid var(--line);border-radius:20px;padding:24px;margin-bottom:20px;scroll-margin-top:16px}
.video-col video{width:100%;aspect-ratio:9/16;border-radius:14px;background:#000;display:block}
.video-col p{margin:8px 2px 0}
.topline{display:flex;gap:10px;align-items:center;flex-wrap:wrap}
.cid{font:700 12px ui-monospace,Consolas,monospace;background:var(--brand);color:#fff;border-radius:6px;padding:3px 8px}
.state{font-size:13px;font-weight:600;border-radius:999px;padding:3px 11px}
.s-live{background:var(--info-bg);color:var(--info)}.s-worn{background:var(--bad-bg);color:var(--bad)}
.s-new{background:var(--warn-bg);color:var(--warn)}.s-approved{background:var(--ok-bg);color:var(--ok)}.s-rejected{background:var(--line);color:var(--mute)}
.tags{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px}.tag{font-size:14px;border:1px solid var(--line);border-radius:999px;padding:3px 12px}
.tag small{color:var(--mute);margin-right:4px}
.why{margin:0 0 6px;font-size:15px}.lineage{margin:6px 0;font-size:14px;color:var(--mute)}
.perf{display:flex;gap:14px;align-items:center;background:var(--bg);border-radius:12px;padding:10px 14px;margin:12px 0 4px}
.perf p{margin:0;font-size:14px}.t-bad{color:var(--bad)}.t-ok{color:var(--ok)}
.spark polyline{fill:none;stroke:var(--accent);stroke-width:2;stroke-linejoin:round}
.langs{display:flex;gap:6px;margin:18px 0 12px;flex-wrap:wrap}
.langs button{font:600 13px inherit;border:1px solid var(--line);background:var(--card);color:var(--ink);border-radius:8px;padding:6px 12px;cursor:pointer}
.langs button[aria-selected=true]{background:var(--ink);color:var(--card);border-color:var(--ink)}
.formats{display:flex;gap:14px;align-items:flex-end;flex-wrap:wrap}
.fmt{margin:0}.fmt img{display:block;height:250px;width:auto;border-radius:10px;border:1px solid var(--line);background:#000}
.f1x1 img{width:250px}.f4x5 img{width:200px}.f9x16 img{width:141px}
.fmt figcaption{display:grid;font-size:13px;margin-top:6px;max-width:250px}.fmt figcaption span{color:var(--mute);font-size:12px}
.review{display:none;gap:4px;margin-top:6px}.live .review[data-reviewable]{display:flex}
.review button{font:600 12px inherit;border:1px solid var(--line);background:var(--card);color:var(--ink);border-radius:6px;padding:3px 8px;cursor:pointer}
.copy{margin-top:16px;display:grid;gap:8px}.copy p{margin:0;display:grid;grid-template-columns:90px 1fr;gap:10px;font-size:14px}
.copy small{color:var(--mute);font-weight:600;padding-top:1px}.copy .qa{color:var(--warn)}.copy p[hidden]{display:none}
.panel{background:var(--card);border:1px solid var(--line);border-radius:16px;padding:20px 22px}
.matrix{border-collapse:collapse;width:100%;font-size:15px}.matrix th,.matrix td{padding:9px 12px;border-bottom:1px solid var(--line);text-align:left}
.matrix tr:last-child th,.matrix tr:last-child td{border-bottom:0}.matrix thead th{font-size:13px;color:var(--mute);font-weight:600}
.pill{font-size:13px;font-weight:600;background:var(--info-bg);color:var(--info);border-radius:999px;padding:2px 10px}
.fat{width:100%;border-collapse:collapse;font-size:15px}.fat td{padding:12px 10px;border-bottom:1px solid var(--line);vertical-align:middle}
.fat tr:last-child td{border-bottom:0}.fat td:nth-child(2){width:280px}
.vbar{display:flex;height:10px;border-radius:5px;overflow:hidden;margin-bottom:4px;background:var(--line)}
.v-fatigued{background:var(--bad)}.v-watch{background:var(--warn)}.v-healthy{background:#8fb8a5}.v-scale{background:var(--ok)}.v-learning{background:var(--line)}
.legend{display:flex;gap:16px;flex-wrap:wrap;font-size:13px;color:var(--mute);margin-top:12px}.legend i{display:inline-block;width:10px;height:10px;border-radius:3px;margin-right:6px;vertical-align:-1px}
details{margin-top:72px;background:var(--card);border:1px solid var(--line);border-radius:16px;padding:16px 22px}
summary{cursor:pointer;font-weight:600}details ul{padding-left:18px;color:var(--mute);font-size:14px}details code{font:12px ui-monospace,Consolas,monospace}
footer{margin-top:28px;font-size:14px;color:var(--mute)}
@media (max-width:1000px){.steps{grid-template-columns:repeat(4,1fr)}.step::after{display:none}.reel{grid-template-columns:repeat(3,1fr)}}
@media (max-width:760px){.steps{grid-template-columns:repeat(2,1fr)}.reel{grid-template-columns:repeat(2,1fr)}.concept{grid-template-columns:1fr}.video-col{max-width:280px}.bar-row{grid-template-columns:1fr}.fat td:nth-child(3){display:none}}
</style></head>
<body><main>
<span class="eyebrow">Creative Factory · Node.js + n8n + Claude + Flux + ElevenLabs</span>
<h1>From competitor ads to a localized creative test running on Meta, automatically</h1>
<p class="lead">The pipeline reads what competitors keep paying for, writes ad concepts from it, renders every placement in
${brief.locales.length} languages with voiceover, sends everything for human review, launches approved ads paused and replaces
creatives as they wear out. <b>${esc(brief.app.name)}</b> is a fictional home-workout app.</p>

<div class="reel">${state.concepts
    .map((c, i) => {
      // A different language on every tile, so the strip shows the localization at a glance.
      const loc = brief.locales[i % brief.locales.length];
      const cr = state.creatives.find((x) => x.concept_id === c.id && x.locale === loc.code && x.format === "9x16");
      if (!cr) return "";
      const copy = state.copies.find((x) => x.concept_id === c.id && x.locale === loc.code);
      const media = cr.video_path
        ? `<video autoplay muted loop playsinline preload="metadata" poster="${esc(cr.image_path)}" src="${esc(cr.video_path)}"></video>`
        : `<img src="${esc(cr.image_path)}" alt="">`;
      return `<a class="reel-item" href="#${esc(c.id)}" data-locale="${esc(loc.code)}">${media}<span><b>${FLAGS[loc.code] ?? esc(loc.code)}</b> ${esc(copy?.headline ?? c.headline)}</span></a>`;
    })
    .join("")}</div>
<p class="note">Six of the ${state.creatives.length} creatives, one per concept, each in a different language. Muted here; every card below has the voiced version.</p>

<div class="steps">${steps.map(([h, b, s]) => `<div class="step"><h4>${esc(h)}</h4><b>${esc(b)}</b><span>${esc(s)}</span></div>`).join("")}</div>
<p class="note">${simulated ? "Competitor ads come from a fixture in the Ad Library format, the Meta launch is a dry run and delivery data for the fatigue watch is simulated. " : ""}Everything else on this page was produced by the real models.</p>

<section>
  <div class="section-head"><h2>1. What competitors keep paying for</h2>
  <p>An ad that keeps running for 30+ days almost certainly pays for itself. Claude labelled every competitor ad by angle and hook; angles are ranked by how many long-running ads and advertisers they have.</p></div>
  <div class="bars">${state.trends
    .map(
      (t) => `<div class="bar-row"><div class="name">${esc(t.angle)}</div><div><div class="bar-track"><div class="bar-fill" style="width:${((t.score / maxScore) * 100).toFixed(0)}%"></div></div>
<div class="bar-meta">${t.long_runners} ads running 30+ days · ${t.advertisers} advertiser${t.advertisers === 1 ? "" : "s"} · top hooks: ${esc(t.top_hook_types.map((h) => HOOK_NAMES[h] ?? h).join(", "))}${t.examples[0] ? ` · e.g. <q>${esc(t.examples[0])}</q>` : ""}</div></div></div>`,
    )
    .join("")}</div>
</section>

<section>
  <div class="section-head"><h2>2. Concepts and creatives</h2>
  <p>One AI photo per concept; every format and language is cut from it, and the copy is set as text on top, so it is always exact and a new language costs nothing. Switch languages on each card.</p></div>
  ${originals.map((c) => conceptCard(c, state, brief)).join("")}
</section>

${
  launch
    ? `<section>
  <div class="section-head"><h2>3. Launch on Meta${launch.dry_run ? " (dry run)" : ""}</h2>
  <p>Approved creatives become one campaign with an ad set per language and placement: the feed gets the 4:5 cut, Reels and Stories get the 9:16 cut. <b>Everything is created paused</b>; a person starts the spend in Ads Manager.${launch.dry_run ? ` Without an ad account, every Marketing API request is written to <a href="meta-launch.json">meta-launch.json</a> instead.` : ""}</p></div>
  <div class="panel">${matrix}</div>
</section>`
    : ""
}

${
  state.verdicts.length
    ? `<section>
  <div class="section-head"><h2>4. Fatigue watch${simulated ? " (simulated delivery)" : ""}</h2>
  <p>Every day the pipeline checks each live ad against its own best days. When CTR drops ${Math.round(config.fatigue.ctrDrop * 100)}%+ while the same people keep seeing it (frequency ${config.fatigue.frequency}+), or the install cost drifts over target, the creative is worn out: its angle has proven it sells, so it gets new concepts with the same angle and new hooks. Cheap, stable ads are flagged for more budget.</p></div>
  <div class="panel"><table class="fat"><tbody>${fatigueRows}</tbody></table>
  <div class="legend"><span><i class="v-fatigued"></i>worn out</span><span><i class="v-watch"></i>watch</span><span><i class="v-healthy"></i>steady</span><span><i class="v-scale"></i>scale up</span></div></div>
</section>`
    : ""
}

${
  replacements.length
    ? `<section>
  <div class="section-head"><h2>5. Replacements, back in review</h2>
  <p>Written, rendered, translated and voiced without anyone asking; they wait for approval like every other draft.</p></div>
  ${replacements.map((c) => conceptCard(c, state, brief)).join("")}
</section>`
    : ""
}

<details>
  <summary>Technical details: models, cost, run log</summary>
  <p class="small muted">${esc(describeProviders())}</p>
  <ul>
    <li>${u.llm_calls} Claude calls, ${u.input_tokens.toLocaleString("en-US")} input and ${u.output_tokens.toLocaleString("en-US")} output tokens${llmCost === null ? "" : ` ($${llmCost.toFixed(2)})`}; ${u.image_generations} image generations; ${u.tts_chars.toLocaleString("en-US")} voiceover characters.</li>
    ${state.runs.map((r) => `<li><b>${esc(r.step)}</b> · ${esc(r.summary)}</li>`).join("")}
  </ul>
  <p class="small">Raw data: <a href="meta-launch.json">meta-launch.json</a> (Marketing API requests) · <a href="state.json">state.json</a> (everything above).</p>
</details>
<footer>Built with Node.js, TypeScript and n8n.</footer>
</main>
<script>
const live = { on: false };
function show(card, code) {
  const d = JSON.parse(card.dataset.locales)[code]; if (!d) return;
  card.querySelectorAll(".langs button").forEach(b => b.setAttribute("aria-selected", b.dataset.locale === code));
  card.querySelectorAll(".fmt").forEach(fig => {
    const f = d.formats[fig.dataset.format]; if (!f) return;
    fig.querySelector("img").src = f.img; fig.querySelector(".imglink").href = f.img;
    const r = fig.querySelector(".review"); r.dataset.id = f.id;
    if (["draft", "approved", "rejected"].includes(f.status)) r.setAttribute("data-reviewable", ""); else r.removeAttribute("data-reviewable");
  });
  const v = card.querySelector("video"); const nine = d.formats["9x16"];
  v.pause(); v.poster = nine ? nine.img : ""; v.src = d.video;
  card.querySelector(".video-col p").textContent = "9:16 video with voiceover · " + d.language;
  card.querySelector(".c-primary").textContent = d.primary || "";
  card.querySelector(".c-vo").textContent = d.vo || "";
  const qa = card.querySelector(".copy .qa"); qa.hidden = !d.qa.length; card.querySelector(".c-qa").textContent = d.qa.join("; ");
}
// A reel tile opens its concept card in the tile's language.
document.querySelectorAll(".reel-item").forEach(a => a.addEventListener("click", () => {
  const card = document.querySelector(a.getAttribute("href")); if (card) show(card, a.dataset.locale);
}));
document.querySelectorAll(".concept").forEach(card => {
  card.querySelectorAll(".langs button").forEach(b => b.addEventListener("click", () => show(card, b.dataset.locale)));
  show(card, card.querySelector('.langs button[aria-selected="true"]').dataset.locale);
});
fetch("/health").then(r => r.ok && r.json()).then(h => {
  if (!h || !h.ok) return;
  document.body.classList.add("live");
  document.addEventListener("click", async e => {
    const b = e.target.closest(".review button"); if (!b) return;
    const id = b.closest(".review").dataset.id;
    const r = await fetch("/creatives/" + encodeURIComponent(id) + "/status", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status: b.dataset.status }) });
    if (r.ok) b.closest(".review").querySelectorAll("button").forEach(x => x.style.opacity = x === b ? "1" : ".4");
  });
}).catch(() => {});
</script>
</body></html>`;
  const file = path.join(config.outDir, "index.html");
  fs.writeFileSync(file, html);
  return file;
}
