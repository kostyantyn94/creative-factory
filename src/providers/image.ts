// Background images. One tall picture per concept; every placement format and every locale is cut from it and gets its
// text as an overlay, so a test of N concepts x L locales x F formats costs N image generations, not N*L*F.
import sharp from "sharp";
import { config } from "../config.js";

export const BG_WIDTH = 1088; // Flux wants multiples of 16; cropped to 1080 later
export const BG_HEIGHT = 1920;

export interface ImageGen {
  readonly name: string;
  generate(prompt: string, seed: string): Promise<Buffer>;
}

const NO_TEXT = "Photorealistic, natural skin, no text, no letters, no logos, no watermark, no UI.";

class FalImage implements ImageGen {
  readonly name = `fal (${config.image.falModel})`;
  async generate(prompt: string): Promise<Buffer> {
    const res = await fetch(`https://fal.run/${config.image.falModel}`, {
      method: "POST",
      headers: { Authorization: `Key ${config.image.falKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        prompt: `${prompt}. ${NO_TEXT}`,
        image_size: { width: BG_WIDTH, height: BG_HEIGHT },
        num_images: 1,
        enable_safety_checker: true,
      }),
    });
    if (!res.ok) throw new Error(`fal.ai ${res.status}: ${(await res.text()).slice(0, 300)}`);
    const data = (await res.json()) as { images?: { url: string }[] };
    const url = data.images?.[0]?.url;
    if (!url) throw new Error("fal.ai returned no image");
    return download(url);
  }
}

class OpenAIImage implements ImageGen {
  readonly name = `openai (${config.image.openaiModel})`;
  async generate(prompt: string): Promise<Buffer> {
    const res = await fetch("https://api.openai.com/v1/images/generations", {
      method: "POST",
      headers: { Authorization: `Bearer ${config.image.openaiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model: config.image.openaiModel, prompt: `${prompt}. ${NO_TEXT}`, size: "1024x1536", n: 1 }),
    });
    if (!res.ok) throw new Error(`OpenAI images ${res.status}: ${(await res.text()).slice(0, 300)}`);
    const data = (await res.json()) as { data?: { b64_json?: string; url?: string }[] };
    const item = data.data?.[0];
    if (item?.b64_json) return Buffer.from(item.b64_json, "base64");
    if (item?.url) return download(item.url);
    throw new Error("OpenAI returned no image");
  }
}

/** Offline stand-in: an abstract gradient scene, different for every seed, so layouts can be judged without an API. */
class MockImage implements ImageGen {
  readonly name = "mock";
  async generate(_prompt: string, seed: string): Promise<Buffer> {
    const r = rng(seed);
    const hue = Math.floor(r() * 360);
    const orbs = Array.from({ length: 6 }, () => {
      const cx = Math.floor(r() * BG_WIDTH);
      const cy = Math.floor(BG_HEIGHT * 0.35 + r() * BG_HEIGHT * 0.65);
      const rad = Math.floor(160 + r() * 360);
      const h = (hue + Math.floor(r() * 90) - 45 + 360) % 360;
      return `<circle cx="${cx}" cy="${cy}" r="${rad}" fill="hsl(${h},70%,${45 + Math.floor(r() * 20)}%)" opacity="0.75"/>`;
    }).join("");
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${BG_WIDTH}" height="${BG_HEIGHT}">
<defs>
  <linearGradient id="g" x1="0" y1="0" x2="0.4" y2="1">
    <stop offset="0" stop-color="hsl(${hue},45%,22%)"/><stop offset="1" stop-color="hsl(${(hue + 40) % 360},55%,38%)"/>
  </linearGradient>
  <filter id="b"><feGaussianBlur stdDeviation="90"/></filter>
</defs>
<rect width="100%" height="100%" fill="url(#g)"/>
<g filter="url(#b)">${orbs}</g>
</svg>`;
    return sharp(Buffer.from(svg)).png().toBuffer();
  }
}

async function download(url: string): Promise<Buffer> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`download ${res.status} ${url}`);
  return Buffer.from(await res.arrayBuffer());
}

export function rng(seed: string): () => number {
  let h = 2166136261;
  for (const ch of seed) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return () => {
    h += 0x6d2b79f5;
    let t = h;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function createImageGen(): ImageGen {
  if (config.image.provider === "fal") return new FalImage();
  if (config.image.provider === "openai") return new OpenAIImage();
  return new MockImage();
}
