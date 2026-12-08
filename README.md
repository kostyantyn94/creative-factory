# creative-factory

AI creative production for mobile user acquisition, built with **Node.js (TypeScript) and n8n**: competitor ads in, a
localized creative test out, and a watch on it afterwards.

**▶ See the output of a real run: [kostyantyn94.github.io/creative-factory](https://kostyantyn94.github.io/creative-factory/)**
(108 creatives in 6 languages, 36 voiced videos, the Meta launch plan, the fatigue watch).

1. **Research.** Pulls competitor ads from the Meta Ad Library. Claude labels each ad's angle, hook type and offer.
   Angles are then ranked by how long competitors keep paying for them.
2. **Concepts.** Claude writes ad concepts from that market data: headline, subline, CTA, primary text, voiceover,
   a visual prompt and the reason for the test.
3. **Production.** One generated photo per concept (fal.ai Flux or OpenAI Images) is cut into 1:1, 4:5 and 9:16.
   Copy is laid out as an overlay that keeps clear of the TikTok and Reels UI. The 9:16 cut also becomes a short video
   with an ElevenLabs voiceover.
4. **Localization.** Claude transcreates the copy for each market. A length guard rewrites any line that would overflow
   its layout, and a policy check flags wording that gets fitness ads rejected.
5. **Review.** Drafts go to an Airtable board (images and videos attached) or to the local gallery. Nothing launches
   until a person approves it.
6. **Launch.** Approved creatives become Meta ads through the Marketing API: one ad set per locale and placement
   (Feed gets the 4:5 cut, Reels and Stories get the 9:16 cut), everything created **PAUSED**.
7. **Fatigue watch.** Daily insights per ad. A creative is fatigued when its CTR falls well below its own best window
   while frequency climbs, or when CPI drifts over target as CTR slides. A fatigued concept gets replacement concepts
   that keep its proven angle but use new hooks. Cheap, stable ads are flagged for scaling.

n8n runs the schedules (daily research, launch every 30 minutes, daily fatigue check), the request form for a new batch,
and the Slack-compatible notifications. The Node.js service does the heavy work behind a small HTTP API.

*Fitora*, the app in the brief, is fictional.

![Six of the 108 creatives: one concept per column, each in a different language](docs/creatives-9x16.jpg)

![Feed cuts (4:5 and 1:1) of the same concepts in German, English, Italian and French](docs/creatives-feed.jpg)

## Measured on a real run

Claude Opus 5.5 for every piece of text, Flux dev on fal.ai for the photos, ElevenLabs multilingual v2 for the
voiceover. Two inputs were stand-ins: the competitor ads are a fixture of 24 fictional ads in the Ad Library format (no
Ad Library token), and the Meta launch is a dry run (no ad account), so delivery for the fatigue step is simulated.

| Step | Result |
|---|---|
| Research | 24 ads from 5 advertisers labelled by Claude → 6 angles ranked; top: wall pilates, 4 ads running 30+ days |
| Concepts and copy | 4 concepts, transcreated into 5 languages; the length guard had **nothing to fix** in 36 copies |
| Launch (dry run) | 1 campaign, 12 ad sets, 48 ads, all PAUSED: 157 Marketing API requests written to `out/meta-launch.json` |
| Fatigue (simulated delivery) | 48 ads: 12 fatigued, 15 to scale, 20 healthy, 1 watch |
| Replacement | the fatigued concept → 2 new concepts on the same angle with new hooks (curiosity, pain point) |
| Render | **108 creatives + 36 voiced 9:16 videos in 115 s** from **6** image generations and 5,837 characters of voiceover |
| Cost | Claude $2.88 (9 calls; 141k output tokens, most of it thinking), Flux dev about $0.30, voiceover within the ElevenLabs free tier |
| Tests | 15 unit tests: copy guard, trend ranking, fatigue verdicts, launch plan, render sizes |

Image generation is the expensive step, so it is done once per concept, not once per creative. Text is an overlay, so
a new locale or format costs nothing and the copy is always exact (image models still misspell text).
`npm run rerender` redraws every image and video from the saved copy without a single LLM call.

That first run made its Claude calls one after another and with medium effort everywhere (20 minutes). Since then
the transcreation calls for all concepts run in parallel, and labelling and transcreation use low effort
(`CLAUDE_EFFORT_BULK`), which cuts the thinking tokens that made up most of the cost. Not re-measured yet.

`npm run demo` without any keys runs the same loop on offline stand-ins in about a minute.

![The run report: a reel of the creatives, the pipeline step by step, then market angles, concept cards with a language switcher, the Meta launch and the fatigue watch](docs/report.jpg)

## Architecture

```mermaid
flowchart LR
  subgraph n8n
    S1[Daily 08:00] --> R
    F[Form: new batch] --> G
    S2[Every 30 min] --> L
    S3[Daily 10:00] --> W
    N[Slack notifications]
  end
  subgraph service[Node.js service :8787]
    R[POST /research] --> AL[(Meta Ad Library)]
    R --> C1[Claude: label angle, hook, offer] --> T[Rank angles]
    G[POST /generate] --> C2[Claude: concepts] --> IMG[fal.ai / OpenAI: 1 photo per concept]
    IMG --> LOC[Claude: transcreate + length guard + policy check]
    LOC --> RND[satori + sharp: 1:1, 4:5, 9:16] --> VID[ElevenLabs + ffmpeg: 9:16 video]
    L[POST /launch] --> META[(Meta Marketing API, PAUSED)]
    W[POST /fatigue] --> INS[(Meta Insights)] --> J[Verdict per ad] --> G
  end
  T --> AT[(Airtable: Trends)]
  VID --> AB[(Airtable: Creatives, review)]
  AB -- approved --> L
```

## Run it

```bash
npm install
npm run demo          # the whole loop; without keys on offline stand-ins (~1 minute); report in out/index.html
npm run rerender      # new images and voiced videos from the saved copy, no LLM calls
npm test
```

With keys, copy `.env.example` to `.env` and fill what you have. Every provider is independent:

| Variable | Switches on |
|---|---|
| `ANTHROPIC_API_KEY` | Claude for labelling, concepts, transcreation, shortening (default model `claude-opus-5-5`; `CLAUDE_EFFORT` for concepts, `CLAUDE_EFFORT_BULK` for the rest) |
| `FAL_KEY` or `OPENAI_API_KEY` | real background photos (`FAL_MODEL=fal-ai/flux/dev` was used for the run above) |
| `ELEVENLABS_API_KEY` | voiceover (multilingual v2, one premade voice for every language; premade voices work on the free plan) |
| `META_ADLIB_TOKEN` | live competitor ads from the Ad Library |
| `META_ACCESS_TOKEN`, `META_AD_ACCOUNT_ID`, `META_PAGE_ID` | live launch; `META_APP_ID` switches to app-install campaigns |
| `AIRTABLE_TOKEN`, `AIRTABLE_BASE_ID` | Airtable review board; `npm run airtable:setup` creates the tables |

Step by step:

```bash
npm run research                      # competitor ads -> ranked angles
npm run generate -- --count 3 --locales en-US,de-DE
npx tsx src/cli.ts approve c1_en-US_4x5 c1_en-US_9x16   # or approve on the board / in the gallery
npm run launch                        # pulls board statuses, creates paused ads
npm run fatigue -- --replace          # verdicts + replacement concepts for fatigued ones
npm run serve                         # gallery with approve/reject buttons + HTTP API on :8787
```

With n8n:

```bash
docker compose up -d --build
docker compose exec n8n n8n import:workflow --separate --input=/import/workflows
# form: http://localhost:5678/form/creative-request   gallery: http://localhost:8787
```

## Decisions worth explaining

- **Market data before copy.** Concepts are written from what competitors keep paying for. An ad that has run for
  30+ days is the best public signal of a profitable creative, so long-running ads weigh most in the angle score.
- **Fixed layouts, guarded copy.** German and French run 20-35% longer than English. Every field has a hard character
  limit; anything over it is rewritten shorter by the model, then trimmed at a word boundary as a last resort, and the
  reviewer sees a QA note either way. Nothing overflows a layout silently.
- **Placement-aware output.** 9:16 keeps text out of the zones TikTok and Reels cover with their own UI. In Meta, Feed
  ad sets get the 4:5 cut and Reels & Stories ad sets get the 9:16 cut. 1:1 is kept for networks like AppLovin.
- **Ad policy.** Prompts forbid weight-loss numbers, before/after claims, fixed-time results and body shaming, and a
  regex check flags them in English copy anyway, because they are the usual reasons fitness ads get rejected.
- **People stay in charge of spend.** The pipeline never starts delivery: approval happens on the board and ads are
  created paused.
- **Fatigue is judged against the creative's own peak**, not a global benchmark, and only with enough delivery; high
  frequency alone is "watch", not "fatigued". A fatigued concept proved its angle can sell, so the replacement keeps
  the angle and changes the hook.
- **Structured output everywhere.** Every Claude call returns JSON validated against a Zod schema
  (`output_config.format`), with the server-side fallback enabled for policy refusals.

## What is simulated

- Without `META_ACCESS_TOKEN` the launch is a dry run: request bodies are real Marketing API payloads, ids are fake.
- Without live ads, the fatigue step runs on simulated daily insights (one concept wears out, one wins, the rest hold).
  With live ads it reads `/{ad_id}/insights` with `time_increment=1`.
- Competitor ads come from a fixture unless `META_ADLIB_TOKEN` is set (the Ad Library API needs a verified Facebook identity).
- Offline, copy is not translated (the subline is marked with the locale code) and the videos are silent.

## Next steps

- TikTok Marketing API and AppLovin adapters behind the same launch interface.
- Video ads: upload the 9:16 cut through `/advideos`, and placement asset customization so one ad carries both cuts.
- Install and revenue data from the MMP (AppsFlyer or Adjust) for CPI, ROAS and retention-based fatigue.
- A significance check before calling a winner, so budget moves on evidence rather than noise.

## Layout

```
src/
  pipeline/   research, produce (concepts, transcreation, render, video), guard, launch, fatigue
  providers/  llm (Claude + mock), image (fal.ai, OpenAI, mock), tts (ElevenLabs, mock), adlibrary (Meta, mock), board (Airtable, local)
  render/     creative (satori + resvg + sharp), video (ffmpeg)
  server.ts   HTTP API for n8n + review gallery
  cli.ts      the same steps from the command line
n8n/          workflows as code (build.js) and the generated JSON
data/         brief.json (the fictional app, locales, limits), competitor ad fixture
tests/        unit tests
```
