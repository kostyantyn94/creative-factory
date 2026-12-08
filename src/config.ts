// Every external service is optional: without its key the pipeline uses a local stand-in with the same interface,
// so `npm run demo` works offline and each provider is switched on by setting its environment variables.
import fs from "node:fs";
import path from "node:path";

loadDotEnv();

const env = (name: string, fallback = ""): string => process.env[name]?.trim() || fallback;

export const config = {
  outDir: path.resolve(env("OUT_DIR", "out")),
  briefPath: path.resolve(env("BRIEF_PATH", "data/brief.json")),

  llm: {
    provider: env("LLM_PROVIDER", process.env.ANTHROPIC_API_KEY ? "claude" : "mock") as "claude" | "mock",
    model: env("CLAUDE_MODEL", "claude-opus-5-5"),
    effort: env("CLAUDE_EFFORT", "medium") as "low" | "medium" | "high", // concepts: the creative step
    // Labelling ads and transcreating are well-specified bulk work; low effort keeps thinking (billed as output) small.
    bulkEffort: env("CLAUDE_EFFORT_BULK", "low") as "low" | "medium" | "high",
  },

  image: {
    provider: env(
      "IMAGE_PROVIDER",
      process.env.FAL_KEY ? "fal" : process.env.OPENAI_API_KEY ? "openai" : "mock",
    ) as "fal" | "openai" | "mock",
    falKey: env("FAL_KEY"),
    falModel: env("FAL_MODEL", "fal-ai/flux/schnell"),
    openaiKey: env("OPENAI_API_KEY"),
    openaiModel: env("OPENAI_IMAGE_MODEL", "gpt-image-1"),
  },

  tts: {
    provider: env("TTS_PROVIDER", process.env.ELEVENLABS_API_KEY ? "elevenlabs" : "mock") as "elevenlabs" | "mock",
    apiKey: env("ELEVENLABS_API_KEY"),
    voiceId: env("ELEVENLABS_VOICE_ID", "hpp4J3VqNfWAUOO0d1Us"), // Bella, a premade voice: free plans can use premade voices over the API
    model: env("ELEVENLABS_MODEL", "eleven_multilingual_v2"),
  },

  adLibrary: {
    provider: env("ADLIB_PROVIDER", process.env.META_ADLIB_TOKEN ? "meta" : "mock") as "meta" | "mock",
    token: env("META_ADLIB_TOKEN"),
  },

  store: {
    provider: env("STORE", process.env.AIRTABLE_TOKEN && process.env.AIRTABLE_BASE_ID ? "airtable" : "local") as
      | "airtable"
      | "local",
    airtableToken: env("AIRTABLE_TOKEN"),
    airtableBase: env("AIRTABLE_BASE_ID"),
    creativesTable: env("AIRTABLE_CREATIVES_TABLE", "Creatives"),
    trendsTable: env("AIRTABLE_TRENDS_TABLE", "Trends"),
  },

  meta: {
    apiVersion: env("META_API_VERSION", "v24.0"),
    token: env("META_ACCESS_TOKEN"),
    adAccountId: env("META_AD_ACCOUNT_ID").replace(/^act_/, ""),
    pageId: env("META_PAGE_ID"),
    // Without credentials, or with META_DRY_RUN=true, every Marketing API call is written to a launch plan instead.
    dryRun: !process.env.META_ACCESS_TOKEN || env("META_DRY_RUN") === "true",
    dailyBudgetMinor: Number(env("META_DAILY_BUDGET_MINOR", "2000")), // account currency minor units: 2000 = 20.00
    objective: env("META_OBJECTIVE", "OUTCOME_TRAFFIC"),
  },

  fatigue: {
    ctrDrop: Number(env("FATIGUE_CTR_DROP", "0.3")), // recent CTR 30% below the peak window
    frequency: Number(env("FATIGUE_FREQUENCY", "2.5")),
    targetCpi: Number(env("TARGET_CPI", "4")), // account currency per install
    minImpressions: Number(env("FATIGUE_MIN_IMPRESSIONS", "3000")),
  },

  ffmpeg: env("FFMPEG_PATH", "ffmpeg"),
  port: Number(env("PORT", "8787")),
  publicBaseUrl: env("PUBLIC_BASE_URL", ""),
};

export type Config = typeof config;

function loadDotEnv() {
  const file = path.resolve(".env");
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m || process.env[m[1]] !== undefined) continue;
    process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, "$2");
  }
}

export function describeProviders(): string {
  const c = config;
  return [
    `LLM: ${c.llm.provider === "claude" ? `Claude (${c.llm.model})` : "mock"}`,
    `images: ${c.image.provider}`,
    `voice: ${c.tts.provider}`,
    `ad library: ${c.adLibrary.provider}`,
    `store: ${c.store.provider}`,
    `Meta Ads: ${c.meta.dryRun ? "dry run" : `act_${c.meta.adAccountId}`}`,
  ].join(" | ");
}
