// Static creative renderer: background photo cut to the placement format, copy laid out by satori (flexbox to SVG),
// rasterised by resvg, composited by sharp. Fonts are embedded, so output is identical on every machine.
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { Resvg } from "@resvg/resvg-js";
import satori from "satori";
import sharp from "sharp";
import { FORMATS, type Brief, type Format } from "../types.js";

const require = createRequire(import.meta.url);

type FontWeight = 500 | 800;
const SUBSETS = ["latin", "latin-ext", "cyrillic"];
const FONT_STACK = SUBSETS.map((s) => `"Inter ${s}"`).join(", ");
let fonts: { name: string; data: Buffer; weight: FontWeight; style: "normal" }[] | null = null;

function loadFonts() {
  if (fonts) return fonts;
  const dir = path.join(path.dirname(require.resolve("@fontsource/inter/package.json")), "files");
  fonts = [];
  // One family name per unicode subset: satori falls back across the families of the stack, not across files of one family.
  for (const subset of SUBSETS) {
    for (const weight of [500, 800] as const) {
      const data = fs.readFileSync(path.join(dir, `inter-${subset}-${weight}-normal.woff`));
      fonts.push({ name: `Inter ${subset}`, data, weight, style: "normal" });
    }
  }
  return fonts;
}

/**
 * Safe zones, in pixels of the output. 9:16 keeps text out of the areas that TikTok and Reels cover with their own UI:
 * the top bar, the caption and buttons at the bottom, the action column on the right.
 */
export const SAFE: Record<Format, { top: number; right: number; bottom: number; left: number }> = {
  "1x1": { top: 72, right: 72, bottom: 72, left: 72 },
  "4x5": { top: 80, right: 72, bottom: 88, left: 72 },
  "9x16": { top: 250, right: 150, bottom: 400, left: 72 },
};

const HEADLINE_BASE: Record<Format, number> = { "1x1": 84, "4x5": 92, "9x16": 100 };

/** Shrink the headline for long text so it stays within about four lines. */
export function headlineSize(format: Format, text: string): number {
  const len = [...text].length;
  const k = Math.min(1, Math.sqrt(26 / Math.max(len, 1)));
  return Math.round(HEADLINE_BASE[format] * Math.max(k, 0.72));
}

export interface CreativeCopy {
  headline: string;
  subline: string;
  cta: string;
}

type El = { type: string; props: Record<string, unknown> };
const el = (type: string, style: Record<string, unknown>, children?: unknown): El => ({
  type,
  props: { style, children },
});

function overlay(format: Format, copy: CreativeCopy, brief: Brief): El {
  const { width, height } = FORMATS[format];
  const safe = SAFE[format];
  const h = headlineSize(format, copy.headline);
  return el(
    "div",
    {
      width: "100%",
      height: "100%",
      boxSizing: "border-box",
      display: "flex",
      flexDirection: "column",
      justifyContent: "space-between",
      paddingTop: safe.top,
      paddingRight: safe.right,
      paddingBottom: safe.bottom,
      paddingLeft: safe.left,
      fontFamily: FONT_STACK,
      color: brief.brand.text,
      backgroundImage:
        "linear-gradient(180deg, rgba(10,4,24,0.78) 0%, rgba(10,4,24,0.35) 38%, rgba(10,4,24,0) 55%, rgba(10,4,24,0.15) 75%, rgba(10,4,24,0.6) 100%)",
    },
    [
      el("div", { display: "flex", flexDirection: "column", gap: Math.round(h * 0.28) }, [
        el(
          "div",
          {
            display: "flex",
            alignSelf: "flex-start",
            fontSize: Math.round(h * 0.3),
            fontWeight: 800,
            letterSpacing: 1,
            textTransform: "uppercase",
            padding: `${Math.round(h * 0.1)}px ${Math.round(h * 0.22)}px`,
            borderRadius: 999,
            backgroundColor: brief.brand.primary,
          },
          brief.app.name,
        ),
        el("div", { display: "flex", fontSize: h, fontWeight: 800, lineHeight: 1.04, letterSpacing: -1.5 }, copy.headline),
        el("div", { display: "flex", fontSize: Math.round(h * 0.42), fontWeight: 500, lineHeight: 1.25, opacity: 0.95 }, copy.subline),
      ]),
      el(
        "div",
        {
          display: "flex",
          alignSelf: format === "9x16" ? "center" : "flex-start",
          fontSize: Math.round(h * 0.42),
          fontWeight: 800,
          padding: `${Math.round(h * 0.26)}px ${Math.round(h * 0.6)}px`,
          borderRadius: 999,
          backgroundColor: brief.brand.accent,
          boxShadow: "0 10px 30px rgba(0,0,0,0.35)",
        },
        copy.cta,
      ),
    ],
  );
}

export async function renderCreative(background: Buffer, format: Format, copy: CreativeCopy, brief: Brief): Promise<Buffer> {
  const { width, height } = FORMATS[format];
  const bg = await sharp(background)
    .resize(width, height, { fit: "cover", position: sharp.strategy.attention })
    .toBuffer();
  const svg = await satori(overlay(format, copy, brief) as never, { width, height, fonts: loadFonts() });
  const png = new Resvg(svg, { fitTo: { mode: "width", value: width } }).render().asPng();
  return sharp(bg).composite([{ input: png }]).jpeg({ quality: 88, mozjpeg: true }).toBuffer();
}
