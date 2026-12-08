// Domain types shared by the pipeline, the providers and the HTTP API.

export type Format = "1x1" | "4x5" | "9x16";

export const FORMATS: Record<Format, { width: number; height: number; placements: string }> = {
  "1x1": { width: 1080, height: 1080, placements: "Feed (Facebook, Instagram), AppLovin" },
  "4x5": { width: 1080, height: 1350, placements: "Instagram and Facebook feed" },
  "9x16": { width: 1080, height: 1920, placements: "Reels, Stories, TikTok" },
};

export interface Locale {
  code: string; // BCP 47, e.g. de-DE
  language: string; // English name, used in prompts
  countries: string[]; // ISO 3166-1 alpha-2, used for ad set targeting
}

export interface Brief {
  app: {
    name: string;
    category: string;
    pitch: string;
    store_url: string;
    offer: string;
  };
  audience: string;
  usps: string[];
  brand: { primary: string; accent: string; text: string };
  base_locale: string;
  locales: Locale[];
  formats: Format[];
  concepts: number;
  limits: TextLimits;
  competitor_search: { terms: string[]; countries: string[] };
  targeting: { age_min: number; age_max: number; genders: number[] }; // Meta: 1 = men, 2 = women
}

export interface TextLimits {
  headline: number;
  subline: number;
  cta: number;
  voiceover: number;
  primary_text: number;
}

/** One ad from a competitor, as the ad library returns it. */
export interface CompetitorAd {
  id: string;
  page_name: string;
  body: string;
  title: string;
  start_date: string; // ISO date the ad started delivering
  stop_date?: string | null;
  platforms: string[];
  snapshot_url?: string;
}

export const HOOK_TYPES = [
  "pain_point",
  "transformation",
  "social_proof",
  "challenge",
  "curiosity",
  "offer",
  "authority",
] as const;
export type HookType = (typeof HOOK_TYPES)[number];

export interface AdAnalysis {
  ad_id: string;
  hook_type: HookType;
  angle: string; // short label, e.g. "wall pilates", "28-day challenge"
  offer: string; // "free trial", "discount", "none"...
  hook_text: string; // the opening line that does the hooking
}

export interface Trend {
  angle: string;
  ads: number;
  advertisers: number;
  avg_days_running: number;
  long_runners: number; // ads running >= LONG_RUNNER_DAYS: a public proxy for "this ad is profitable"
  top_hook_types: HookType[];
  examples: string[];
  score: number;
}

export interface Concept {
  id: string;
  angle: string;
  hook_type: HookType;
  headline: string;
  subline: string;
  cta: string;
  primary_text: string; // the ad's text above the image (Meta "message")
  voiceover: string;
  visual_prompt: string; // for the image model, describes a picture with no text in it
  rationale: string; // which trend or insight this concept tests
  parent_id?: string; // set when the concept replaces a fatigued creative
}

export interface LocalizedCopy {
  concept_id: string;
  locale: string;
  headline: string;
  subline: string;
  cta: string;
  primary_text: string;
  voiceover: string;
  qa: string[]; // notes from the length guard: what was shortened and why
}

export type CreativeStatus = "draft" | "approved" | "rejected" | "launched" | "fatigued";

export interface Creative {
  id: string; // concept_locale_format
  concept_id: string;
  locale: string;
  format: Format;
  angle: string;
  hook_type: HookType;
  headline: string;
  subline: string;
  cta: string;
  primary_text: string;
  image_path: string; // relative to the output dir
  video_path?: string;
  status: CreativeStatus;
  meta_ad_id?: string;
  qa: string[];
  created_at: string;
}

export interface DailyInsight {
  date: string;
  impressions: number;
  clicks: number;
  installs: number;
  spend: number;
  frequency: number; // cumulative average frequency up to this day
}

export interface FatigueVerdict {
  ad_id: string;
  creative_id: string;
  status: "scale" | "healthy" | "watch" | "fatigued" | "learning";
  reasons: string[];
  ctr_peak: number;
  ctr_recent: number;
  cpi_recent: number | null;
  ipm_recent: number;
  frequency: number;
  spend: number;
}
