// Text intelligence: labelling competitor ads, writing concepts, transcreating copy, shortening copy that overflows.
// Claude does the work in production; the mock is deterministic so tests and the offline demo are reproducible.
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { config } from "../config.js";
import {
  HOOK_TYPES,
  type AdAnalysis,
  type Brief,
  type CompetitorAd,
  type Concept,
  type HookType,
  type Locale,
  type Trend,
} from "../types.js";

export type ConceptDraft = Omit<Concept, "id" | "parent_id">;
export type CopyDraft = { headline: string; subline: string; cta: string; primary_text: string; voiceover: string };

export interface ConceptRequest {
  brief: Brief;
  trends: Trend[];
  count: number;
  /** When set, iterate on a fatigued winner: keep its angle, change the hook. */
  iterateOn?: Concept;
}

export interface LLM {
  readonly name: string;
  analyzeAds(ads: CompetitorAd[], brief: Brief): Promise<AdAnalysis[]>;
  writeConcepts(req: ConceptRequest): Promise<ConceptDraft[]>;
  transcreate(brief: Brief, concept: Concept, locales: Locale[]): Promise<Record<string, CopyDraft>>;
  shorten(text: string, maxChars: number, locale: Locale, field: string): Promise<string>;
}

export const usage = { calls: 0, input_tokens: 0, output_tokens: 0 };

// ---------------------------------------------------------------- Claude

const HookTypeEnum = z.enum(HOOK_TYPES);

const AnalysisSchema = z.object({
  analyses: z.array(
    z.object({
      ad_id: z.string(),
      hook_type: HookTypeEnum,
      angle: z.string(),
      offer: z.string(),
      hook_text: z.string(),
    }),
  ),
});

const ConceptsSchema = z.object({
  concepts: z.array(
    z.object({
      angle: z.string(),
      hook_type: HookTypeEnum,
      headline: z.string(),
      subline: z.string(),
      cta: z.string(),
      primary_text: z.string(),
      voiceover: z.string(),
      visual_prompt: z.string(),
      rationale: z.string(),
    }),
  ),
});

const CopySchema = z.object({
  headline: z.string(),
  subline: z.string(),
  cta: z.string(),
  primary_text: z.string(),
  voiceover: z.string(),
});

const TranscreationSchema = z.object({
  items: z.array(CopySchema.extend({ locale: z.string() })),
});

const ShortenSchema = z.object({ text: z.string() });

const HOOK_GUIDE = `Hook types:
- pain_point: names a problem the viewer has (bad knees, no time, stress belly)
- transformation: a result or a change over time (day 1 vs day 28, "I finally...")
- social_proof: numbers of users, ratings, testimonials
- challenge: invites to join a challenge with a fixed number of days
- curiosity: a question or an open loop ("what happens when...", "why women over 40...")
- offer: leads with price, discount or free trial
- authority: a doctor, coach or expert explains`;

const AD_POLICY = `Ad policy (Meta and TikTok, health and weight loss): no before/after claims, no specific weight or size numbers
("lose 9 kg"), no promises of results in a fixed time, no wording that implies the viewer's body is wrong ("your fat belly"),
no medical claims. Speak about how the workout feels and fits the viewer's life.`;

class ClaudeLLM implements LLM {
  readonly name = "claude";
  private client = new Anthropic();

  private async structured<S extends z.ZodType>(schema: S, system: string, user: string, effort = config.llm.effort): Promise<z.infer<S>> {
    // Streaming, so a long think before a multi-locale JSON answer has room (64k) without hitting HTTP timeouts.
    const response = await this.client.beta.messages
      .stream({
        model: config.llm.model,
        max_tokens: 64000,
        // If the model declines for a policy reason, the API retries on its default fallback model in the same call.
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        system,
        messages: [{ role: "user", content: user }],
        output_config: { effort, format: betaZodOutputFormat(schema) },
      })
      .finalMessage();
    usage.calls += 1;
    usage.input_tokens += response.usage.input_tokens;
    usage.output_tokens += response.usage.output_tokens;
    if (response.stop_reason === "refusal") {
      throw new Error(`Claude declined the request (${response.stop_details?.category ?? "no category"})`);
    }
    if (response.stop_reason === "max_tokens") throw new Error("Claude hit max_tokens before finishing the JSON");
    if (!response.parsed_output) throw new Error("Claude returned no parseable JSON");
    return response.parsed_output as z.infer<S>;
  }

  async analyzeAds(ads: CompetitorAd[], brief: Brief): Promise<AdAnalysis[]> {
    const out: AdAnalysis[] = [];
    for (let i = 0; i < ads.length; i += 40) {
      const batch = ads.slice(i, i + 40).map((a) => ({ ad_id: a.id, advertiser: a.page_name, title: a.title, body: a.body }));
      const res = await this.structured(
        AnalysisSchema,
        `You are a creative strategist on a mobile user-acquisition team for subscription apps in ${brief.app.category}.
You label competitor ads so the team can see which angles and hooks the market keeps paying for.

For every ad return:
- angle: the product format or theme in 1-3 lowercase words ("wall pilates", "chair yoga", "indoor walking"). Use exactly
  the same label for the same theme across ads, so ads can be grouped by it.
- hook_type: the main hook mechanism, one of the types below.
- offer: one of "free trial", "discount", "quiz", "none".
- hook_text: the opening line that grabs attention, copied verbatim.

${HOOK_GUIDE}`,
        `Label these ${batch.length} ads. Return one item per ad_id.\n\n${JSON.stringify(batch, null, 1)}`,
        config.llm.bulkEffort,
      );
      out.push(...res.analyses);
    }
    return out;
  }

  async writeConcepts(req: ConceptRequest): Promise<ConceptDraft[]> {
    const { brief, trends, count, iterateOn } = req;
    const l = brief.limits;
    const task = iterateOn
      ? `The live creative below is fatigued (CTR fell while frequency grew). Write ${count} replacement concepts that keep its
angle "${iterateOn.angle}" (it proved it can sell) but each use a different hook type and a fresh first line.

Fatigued creative: ${JSON.stringify({ headline: iterateOn.headline, subline: iterateOn.subline, hook_type: iterateOn.hook_type })}`
      : `Write ${count} ad concepts for a creative test. Each concept must test a different angle or hook type; prefer angles the
market data shows as long-running, and include at most one offer-led concept.`;
    const res = await this.structured(
      ConceptsSchema,
      `You are a senior performance creative strategist and copywriter for subscription mobile apps. You write static and short
video ads for Meta (Reels, Stories, Feed), TikTok and AppLovin that stop the scroll in the first second.

Hard limits, counted in characters: headline <= ${l.headline}, subline <= ${l.subline}, cta <= ${l.cta},
primary_text <= ${l.primary_text}, voiceover <= ${l.voiceover} (8-10 seconds spoken, ends with the call to action).
The headline, subline and cta are rendered onto the image: no emojis, no hashtags, no quotes around them.
visual_prompt describes a photo for an image model: one real-looking woman from the target audience, the setting, the light,
the camera framing; vertical composition with calm empty space in the top third for the headline; no text, letters, logos or
UI in the picture.
rationale: one sentence naming the trend or insight the concept tests.

${HOOK_GUIDE}

${AD_POLICY}`,
      `${task}

App: ${JSON.stringify(brief.app)}
Audience: ${brief.audience}
USPs: ${brief.usps.join("; ")}

Market trends from competitor ads (angle, number of ads, advertisers, average days running, long-running ads, top hooks):
${trends
  .slice(0, 8)
  .map((t) => `- ${t.angle}: ${t.ads} ads, ${t.advertisers} advertisers, ${t.avg_days_running} days avg, ${t.long_runners} long-running, hooks ${t.top_hook_types.join("/")}`)
  .join("\n")}`,
    );
    return res.concepts.slice(0, count);
  }

  async transcreate(brief: Brief, concept: Concept, locales: Locale[]): Promise<Record<string, CopyDraft>> {
    if (locales.length === 0) return {};
    const l = brief.limits;
    const res = await this.structured(
      TranscreationSchema,
      `You are a team of native performance-marketing copywriters. You transcreate ad copy from English: keep the hook mechanism,
the offer and the call to action, but write what a native ad in that market would say, not a literal translation. Use the
form of address that direct-to-consumer fitness apps use in that market (for example "du" in German, "tu" in French).
Hard limits in characters, the same in every language: headline <= ${l.headline}, subline <= ${l.subline}, cta <= ${l.cta},
primary_text <= ${l.primary_text}, voiceover <= ${l.voiceover}. German and French run long: rephrase, never cut words off.
No emojis in headline, subline or cta.

${AD_POLICY}`,
      `App name stays "${brief.app.name}". Transcreate into: ${locales.map((x) => `${x.code} (${x.language})`).join(", ")}.
Return one item per locale code.

${JSON.stringify(
  { headline: concept.headline, subline: concept.subline, cta: concept.cta, primary_text: concept.primary_text, voiceover: concept.voiceover },
  null,
  1,
)}`,
      config.llm.bulkEffort,
    );
    return Object.fromEntries(res.items.map(({ locale, ...copy }) => [locale, copy]));
  }

  async shorten(text: string, maxChars: number, locale: Locale, field: string): Promise<string> {
    const res = await this.structured(
      ShortenSchema,
      `You shorten ad copy in ${locale.language} without changing its meaning or tone. Answer in ${locale.language}.
Put only the rewritten copy in text: no character count, no quotes, no notes.`,
      `This ${field} has ${[...text].length} characters; the limit is ${maxChars}. Rewrite it to at most ${maxChars - 2} characters.\n\n${text}`,
      "low", // a mechanical rewrite: low effort is enough and keeps the guard fast
    );
    // Belt and braces: models sometimes append a count like "(39 Zeichen)" despite the instruction.
    return res.text.replace(/\s*\(\d+\s*[^\d()]{0,20}\)\s*$/u, "").trim();
  }
}

// ---------------------------------------------------------------- deterministic mock

const ANGLE_RULES: [RegExp, string][] = [
  [/wall pilates|wall exercise|just a wall/i, "wall pilates"],
  [/chair/i, "chair yoga"],
  [/walk|steps/i, "indoor walking"],
  [/somatic|tension|nervous system/i, "somatic exercises"],
  [/pilates/i, "home pilates"],
];

const HOOK_RULES: [RegExp, HookType][] = [
  [/% off|sale|free 7-day trial|trial\./i, "offer"],
  [/doctor|coach|trainer|certified/i, "authority"],
  [/rated|\d[\d,.]*\s?(m|k|000)?\s?(users|women)/i, "social_proof"],
  [/lost|before and after|day 1 vs|changed everything/i, "transformation"],
  [/challenge/i, "challenge"],
  [/\?/, "curiosity"],
  [/bad knees|pain|stress|too busy|rainy|never worked|crunches|no gym/i, "pain_point"],
];

const MOCK_CONCEPTS: Record<string, ConceptDraft> = {
  "wall pilates": {
    angle: "wall pilates",
    hook_type: "pain_point",
    headline: "No gym. No mat. Just a wall.",
    subline: "15-minute wall pilates made for your level",
    cta: "Get my plan",
    primary_text: "Wall pilates is the gentle way back to moving. 15 minutes at home, a plan built around your body.",
    voiceover: "No gym, no mat, just a wall. Fifteen minutes of wall pilates a day, at your level. Take the quiz and get your plan.",
    visual_prompt: "woman in her forties doing a wall pilates leg lift in a bright living room, soft morning light, vertical frame, empty pale wall above her",
    rationale: "Wall pilates has the most long-running competitor ads.",
  },
  "chair yoga": {
    angle: "chair yoga",
    hook_type: "pain_point",
    headline: "Bad knees? Start in a chair.",
    subline: "Low-impact chair workouts, 15 minutes a day",
    cta: "Try it free",
    primary_text: "Chair workouts that are kind to your knees and back. Start where you are, 15 minutes a day.",
    voiceover: "Knees not what they used to be? Start in a chair. Gentle fifteen-minute workouts at home. Try Fitora free.",
    visual_prompt: "smiling woman in her fifties doing seated chair yoga by a window, warm afternoon light, cozy home, vertical frame, calm empty space above",
    rationale: "Chair yoga ads run longest on average; pain-point hooks dominate.",
  },
  "indoor walking": {
    angle: "indoor walking",
    hook_type: "curiosity",
    headline: "Walking, but in your living room?",
    subline: "Guided indoor walks that feel easy and add up",
    cta: "Start walking",
    primary_text: "Rain or shine, get your steps in at home. Guided walking workouts, 15 minutes, no equipment.",
    voiceover: "What if your daily walk happened in your living room? Guided fifteen-minute indoor walks. Start walking with Fitora.",
    visual_prompt: "woman in her thirties walking in place in a bright apartment with headphones, rainy window behind her, vertical frame, soft light, empty space above",
    rationale: "Indoor walking is growing: several advertisers, mostly curiosity hooks.",
  },
  "somatic exercises": {
    angle: "somatic exercises",
    hook_type: "curiosity",
    headline: "What 12 calm minutes can do",
    subline: "Gentle somatic movement to unwind your body",
    cta: "Find my routine",
    primary_text: "Slow, gentle movements that help your body let go of the day. A calm routine you will look forward to.",
    voiceover: "What can twelve calm minutes do for your body? Gentle somatic movement before bed. Find your routine with Fitora.",
    visual_prompt: "relaxed woman in her forties stretching gently on a rug in a softly lit bedroom at dusk, vertical frame, calm empty space in the top third",
    rationale: "Somatic exercises: few advertisers, long-running ads, room to enter.",
  },
  "home pilates": {
    angle: "home pilates",
    hook_type: "challenge",
    headline: "28 days. 15 minutes a day.",
    subline: "Join the at-home pilates challenge",
    cta: "Join now",
    primary_text: "A 28-day pilates challenge that fits a busy day. 15 minutes, at home, a plan for your level.",
    voiceover: "Twenty-eight days, fifteen minutes a day, right at home. Join the Fitora pilates challenge today.",
    visual_prompt: "determined woman in her thirties on a yoga mat at home doing a pilates plank, morning sun, vertical frame, empty space above",
    rationale: "Challenge hooks keep appearing across advertisers.",
  },
};

const MOCK_HOOK_SWAPS: { hook_type: HookType; headline: string; subline: string; voiceover: string }[] = [
  { hook_type: "social_proof", headline: "Thousands start this every week", subline: "Join women moving 15 minutes a day at home", voiceover: "Thousands of women start this every week. Fifteen minutes at home. Join them with Fitora." },
  { hook_type: "challenge", headline: "Can you do 15 minutes for 28 days?", subline: "Take the gentle at-home challenge", voiceover: "Fifteen minutes a day for twenty-eight days. Can you do it? Take the Fitora challenge." },
  { hook_type: "curiosity", headline: "Why the wall makes it easier", subline: "The gentle way back to moving, at home", voiceover: "Why does a wall make working out easier? Find out in fifteen minutes. Get your Fitora plan." },
];

class MockLLM implements LLM {
  readonly name = "mock";

  async analyzeAds(ads: CompetitorAd[]): Promise<AdAnalysis[]> {
    return ads.map((ad) => {
      const text = `${ad.title}. ${ad.body}`;
      return {
        ad_id: ad.id,
        angle: ANGLE_RULES.find(([re]) => re.test(text))?.[1] ?? "general fitness",
        hook_type: HOOK_RULES.find(([re]) => re.test(text))?.[1] ?? "pain_point",
        offer: /trial/i.test(text) ? "free trial" : /% off|sale/i.test(text) ? "discount" : /quiz|questions/i.test(text) ? "quiz" : "none",
        hook_text: ad.body.split(/(?<=[.?!])\s/)[0],
      };
    });
  }

  async writeConcepts({ trends, count, iterateOn }: ConceptRequest): Promise<ConceptDraft[]> {
    if (iterateOn) {
      return MOCK_HOOK_SWAPS.filter((s) => s.hook_type !== iterateOn.hook_type)
        .slice(0, count)
        .map((s) => ({
          ...iterateOn,
          ...s,
          rationale: `Keeps the proven "${iterateOn.angle}" angle, swaps the ${iterateOn.hook_type} hook for ${s.hook_type}.`,
        }));
    }
    const angles = [...trends.map((t) => t.angle), ...Object.keys(MOCK_CONCEPTS)];
    const picked = [...new Set(angles)].filter((a) => MOCK_CONCEPTS[a]).slice(0, count);
    return picked.map((a) => ({ ...MOCK_CONCEPTS[a] }));
  }

  async transcreate(_brief: Brief, concept: Concept, locales: Locale[]): Promise<Record<string, CopyDraft>> {
    // No translation offline: the copy stays English and is marked, so a mock run is never mistaken for a real one.
    return Object.fromEntries(
      locales.map((loc) => [
        loc.code,
        {
          headline: concept.headline,
          subline: `[${loc.code}] ${concept.subline}`,
          cta: concept.cta,
          primary_text: concept.primary_text,
          voiceover: concept.voiceover,
        },
      ]),
    );
  }

  async shorten(text: string, maxChars: number): Promise<string> {
    return [...text].slice(0, maxChars).join("");
  }
}

export function createLLM(): LLM {
  return config.llm.provider === "claude" ? new ClaudeLLM() : new MockLLM();
}
