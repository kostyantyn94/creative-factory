import fs from "node:fs";
import { config } from "../config.js";
import { createAdLibrary, type AdLibrary } from "../providers/adlibrary.js";
import { createBoard, type ReviewBoard } from "../providers/board.js";
import { createImageGen, type ImageGen } from "../providers/image.js";
import { createLLM, usage, type LLM } from "../providers/llm.js";
import { createTTS, type TTS } from "../providers/tts.js";
import { loadState, saveState, type State } from "../state.js";
import type { Brief } from "../types.js";

export interface Ctx {
  brief: Brief;
  state: State;
  llm: LLM;
  images: ImageGen;
  tts: TTS;
  adLibrary: AdLibrary;
  board: ReviewBoard;
  stats: { image_generations: number; tts_calls: number; tts_chars: number };
}

export function createContext(): Ctx {
  return {
    brief: JSON.parse(fs.readFileSync(config.briefPath, "utf8")) as Brief,
    state: loadState(),
    llm: createLLM(),
    images: createImageGen(),
    tts: createTTS(),
    adLibrary: createAdLibrary(),
    board: createBoard(),
    stats: { image_generations: 0, tts_calls: 0, tts_chars: 0 },
  };
}

/** Move this process's API usage counters into the persistent state. */
export function settleUsage(ctx: Ctx) {
  const u = ctx.state.usage;
  u.llm_calls += usage.calls;
  u.input_tokens += usage.input_tokens;
  u.output_tokens += usage.output_tokens;
  u.image_generations += ctx.stats.image_generations;
  u.tts_chars += ctx.stats.tts_chars;
  Object.assign(usage, { calls: 0, input_tokens: 0, output_tokens: 0 });
  Object.assign(ctx.stats, { image_generations: 0, tts_calls: 0, tts_chars: 0 });
  saveState(ctx.state);
}

