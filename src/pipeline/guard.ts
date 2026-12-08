// Checks that run on every piece of copy before it is rendered: hard length limits (text that overflows a layout is a
// broken ad) and a few ad-policy patterns that get health and weight-loss ads rejected.
import type { Locale, TextLimits } from "../types.js";
import type { CopyDraft } from "../providers/llm.js";

export const charCount = (s: string) => [...s].length;

export const COPY_FIELDS = ["headline", "subline", "cta", "primary_text", "voiceover"] as const;

const POLICY_PATTERNS: [RegExp, string][] = [
  [/\b(lose|lost|drop|dropped|melt|burn)\b[^.!?]{0,30}\b\d+\s?(kg|kilos?|lbs?|pounds?|sizes?)\b/i, "specific weight-loss number"],
  [/\bbefore\s*(and|&|\/)\s*after\b/i, "before/after claim"],
  [/\bin (just )?\d+ (days?|weeks?)\b[^.!?]{0,30}\b(lose|slim|flat|tone|abs)\b/i, "result promised in a fixed time"],
  [/\b(your|you're|you are)\s+(fat|overweight|flabby|ugly)\b/i, "negative body image aimed at the viewer"],
  [/\b(cure|treat|heal)s?\b[^.!?]{0,30}\b(pain|disease|diabetes|arthritis)\b/i, "medical claim"],
];

/** Ad-policy flags for English copy. Other locales are reviewed by people on the board. */
export function policyFlags(text: string): string[] {
  return POLICY_PATTERNS.filter(([re]) => re.test(text)).map(([, why]) => why);
}

/** Cut at the last word boundary that fits; the last resort when a rewrite still overflows. */
export function trimToWords(text: string, max: number): string {
  if (charCount(text) <= max) return text;
  const all = [...text];
  const cut = all.slice(0, max).join("");
  const cleanBreak = /\s/.test(all[max] ?? "");
  const lastSpace = cut.lastIndexOf(" ");
  // Prefer dropping the partial last word; a hard cut only when that would lose most of the text.
  const kept = cleanBreak || lastSpace < max * 0.4 ? cut : cut.slice(0, lastSpace);
  return kept.replace(/[\s,;:–-]+$/, "");
}

export type Shortener = (text: string, max: number, locale: Locale, field: string) => Promise<string>;

/**
 * Bring every field within its limit: first ask the model to rewrite the field shorter (keeps meaning and grammar),
 * then trim at a word boundary if the rewrite still overflows. Every intervention is recorded for the reviewer.
 */
export async function fitCopy(
  copy: CopyDraft,
  limits: TextLimits,
  locale: Locale,
  shorten: Shortener,
): Promise<{ copy: CopyDraft; qa: string[] }> {
  const out = { ...copy };
  const qa: string[] = [];
  for (const field of COPY_FIELDS) {
    const max = limits[field];
    const before = out[field].trim();
    out[field] = before;
    if (charCount(before) <= max) continue;
    let fixed = before;
    try {
      fixed = (await shorten(before, max, locale, field)).trim();
    } catch (err) {
      qa.push(`${field}: rewrite failed (${(err as Error).message})`);
    }
    if (charCount(fixed) > max) {
      fixed = trimToWords(fixed, max);
      qa.push(`${field}: ${charCount(before)} chars over the ${max} limit, rewritten and trimmed, check it`);
    } else {
      qa.push(`${field}: ${charCount(before)} chars over the ${max} limit, rewritten to ${charCount(fixed)}`);
    }
    out[field] = fixed;
  }
  if (locale.code.startsWith("en")) {
    const flags = policyFlags(COPY_FIELDS.map((f) => out[f]).join(" \n "));
    qa.push(...flags.map((f) => `policy: ${f}`));
  }
  return { copy: out, qa };
}
