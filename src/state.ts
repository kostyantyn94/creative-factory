// The engine's own state lives in one JSON file next to the rendered assets. Airtable is the review surface for people;
// statuses people set there are pulled back before launch, so either side can be lost and rebuilt from the other.
import fs from "node:fs";
import path from "node:path";
import { config } from "./config.js";
import type { AdAnalysis, CompetitorAd, Concept, Creative, DailyInsight, FatigueVerdict, LocalizedCopy, Trend } from "./types.js";

export interface LaunchRecord {
  at: string;
  dry_run: boolean;
  campaign_id: string;
  ad_sets: { id: string; name: string; locale: string; placement: string }[];
  ads: { id: string; creative_id: string; ad_set_id: string }[];
}

export interface State {
  ads: CompetitorAd[];
  analyses: AdAnalysis[];
  trends: Trend[];
  concepts: Concept[];
  copies: LocalizedCopy[];
  creatives: Creative[];
  launches: LaunchRecord[];
  insights: Record<string, DailyInsight[]>; // by Meta ad id
  verdicts: FatigueVerdict[];
  runs: { at: string; step: string; summary: string }[];
  usage: Usage;
}

export interface Usage {
  llm_calls: number;
  input_tokens: number;
  output_tokens: number;
  image_generations: number;
  tts_chars: number;
}

const empty = (): State => ({
  ads: [],
  analyses: [],
  trends: [],
  concepts: [],
  copies: [],
  creatives: [],
  launches: [],
  insights: {},
  verdicts: [],
  runs: [],
  usage: { llm_calls: 0, input_tokens: 0, output_tokens: 0, image_generations: 0, tts_chars: 0 },
});

export const statePath = () => path.join(config.outDir, "state.json");

export function loadState(): State {
  const file = statePath();
  if (!fs.existsSync(file)) return empty();
  return { ...empty(), ...JSON.parse(fs.readFileSync(file, "utf8")) };
}

export function saveState(state: State) {
  fs.mkdirSync(config.outDir, { recursive: true });
  const json = JSON.stringify(state, null, 2);
  const tmp = `${statePath()}.tmp`;
  fs.writeFileSync(tmp, json);
  try {
    fs.renameSync(tmp, statePath());
  } catch {
    // Windows: an editor or indexer holding the file blocks rename; fall back to a plain write.
    fs.writeFileSync(statePath(), json);
    fs.rmSync(tmp, { force: true });
  }
}

export function logRun(state: State, step: string, summary: string) {
  state.runs.push({ at: new Date().toISOString(), step, summary });
  console.log(`[${step}] ${summary}`);
}

export function upsertBy<T>(list: T[], items: T[], key: (x: T) => string): T[] {
  const map = new Map(list.map((x) => [key(x), x]));
  for (const item of items) map.set(key(item), item);
  return [...map.values()];
}
