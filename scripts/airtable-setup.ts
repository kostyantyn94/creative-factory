// Creates the two review tables in an existing Airtable base through the Metadata API.
// Needs a personal access token with schema.bases:write, data.records:read/write on that base.
//   AIRTABLE_TOKEN=... AIRTABLE_BASE_ID=app... npm run airtable:setup
import { config } from "../src/config.js";

const STATUS = ["draft", "approved", "rejected", "launched", "fatigued"].map((name) => ({ name }));
const text = (name: string) => ({ name, type: "singleLineText" });
const long = (name: string) => ({ name, type: "multilineText" });
const num = (name: string, precision = 0) => ({ name, type: "number", options: { precision } });

const tables = [
  {
    name: config.store.creativesTable,
    description: "Creative drafts for review. Set Status to approved to launch (paused) on Meta.",
    fields: [
      text("Creative ID"),
      { name: "Status", type: "singleSelect", options: { choices: STATUS } },
      { name: "Image", type: "multipleAttachments" },
      { name: "Video", type: "multipleAttachments" },
      text("Concept"),
      text("Locale"),
      text("Format"),
      text("Angle"),
      text("Hook type"),
      long("Headline"),
      long("Subline"),
      text("CTA"),
      long("Primary text"),
      text("Meta ad ID"),
      long("QA notes"),
      text("Created"),
    ],
  },
  {
    name: config.store.trendsTable,
    description: "Competitor angles ranked by long-running ads, refreshed by the daily research run.",
    fields: [text("Angle"), num("Ads"), num("Advertisers"), num("Avg days running"), num("Long runners"), text("Top hooks"), num("Score", 1), long("Examples")],
  },
];

async function main() {
  if (!config.store.airtableToken || !config.store.airtableBase) throw new Error("set AIRTABLE_TOKEN and AIRTABLE_BASE_ID");
  const headers = { Authorization: `Bearer ${config.store.airtableToken}`, "Content-Type": "application/json" };
  const base = `https://api.airtable.com/v0/meta/bases/${config.store.airtableBase}/tables`;
  const existing = (await (await fetch(base, { headers })).json()) as { tables?: { name: string }[] };
  for (const t of tables) {
    if (existing.tables?.some((x) => x.name === t.name)) {
      console.log(`${t.name}: already exists, left as is`);
      continue;
    }
    const res = await fetch(base, { method: "POST", headers, body: JSON.stringify(t) });
    console.log(`${t.name}: ${res.ok ? "created" : `${res.status} ${await res.text()}`}`);
  }
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
