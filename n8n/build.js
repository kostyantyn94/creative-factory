#!/usr/bin/env node
// Workflows as code. Run: npm run build:n8n
// n8n orchestrates (schedules, the request form, approvals, notifications); the Node.js service does the heavy work
// behind a small HTTP API. The JSON in n8n/workflows/ is what `n8n import:workflow` reads.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const OUT_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "workflows");
const ID = { research: "cf01research0001", request: "cf02request00001", launch: "cf03launch000001", fatigue: "cf04fatigue00001", errors: "cf05errors000001" };
const FACTORY = "$env.FACTORY_URL";
const NOTIFY = "$env.NOTIFY_WEBHOOK_URL";

const expr = (js) => {
  if (js.includes("}}")) throw new Error(`"}}" inside an expression closes it early: ${js}`);
  return `={{ ${js} }}`;
};
const ifTrue = (js) => ({
  conditions: {
    options: { caseSensitive: true, leftValue: "", typeValidation: "loose", version: 2 },
    conditions: [{ id: "c1", leftValue: expr(js), rightValue: true, operator: { type: "boolean", operation: "true", singleValue: true } }],
    combinator: "and",
  },
  options: {},
});
const post = (pathJs, bodyJs, timeout = 120000) => ({
  method: "POST",
  url: expr(`${FACTORY} + '${pathJs}'`),
  sendBody: true,
  specifyBody: "json",
  jsonBody: expr(bodyJs),
  options: { timeout },
});
const notify = (textJs) => ({ method: "POST", url: expr(NOTIFY), sendBody: true, specifyBody: "json", jsonBody: expr(`JSON.stringify({ text: ${textJs} })`), options: { timeout: 10000 } });
const daily = (hour) => ({ rule: { interval: [{ field: "days", daysInterval: 1, triggerAtHour: hour, triggerAtMinute: 0 }] } });
const everyMinutes = (m) => ({ rule: { interval: [{ field: "minutes", minutesInterval: m }] } });

class Workflow {
  constructor(name, id, { errorWorkflow } = {}) {
    Object.assign(this, { name, id, nodes: [], connections: {} });
    this.settings = { executionOrder: "v1", ...(errorWorkflow ? { errorWorkflow } : {}) };
  }
  node(name, type, typeVersion, parameters, extra = {}) {
    if (this.nodes.some((n) => n.name === name)) throw new Error(`duplicate node name: ${name}`);
    this.nodes.push({ parameters, name, type, typeVersion, position: [0, 0], ...extra });
    return this;
  }
  note(content, width = 520, height = 140) {
    this.nodes.push({ parameters: { content, width, height, color: 7 }, name: "Note", type: "n8n-nodes-base.stickyNote", typeVersion: 1, position: [40, -180] });
    return this;
  }
  link(from, to, output = 0) {
    for (const n of [from, to]) if (!this.nodes.some((x) => x.name === n)) throw new Error(`${this.name}: unknown node "${n}"`);
    const c = (this.connections[from] ||= { main: [] });
    while (c.main.length <= output) c.main.push([]);
    c.main[output].push({ node: to, type: "main", index: 0 });
    return this;
  }
  chain(...names) {
    for (let i = 0; i < names.length - 1; i++) this.link(names[i], names[i + 1]);
    return this;
  }
  toJSON() {
    const real = this.nodes.filter((n) => n.type !== "n8n-nodes-base.stickyNote");
    const out = (n) => (this.connections[n] ? this.connections[n].main.flat().map((c) => c.node) : []);
    const depth = new Map();
    const dep = (n) => {
      if (depth.has(n)) return depth.get(n);
      depth.set(n, 0);
      const d = real.filter((s) => out(s.name).includes(n)).reduce((m, s) => Math.max(m, dep(s.name) + 1), 0);
      depth.set(n, d);
      return d;
    };
    const rows = new Map();
    for (const n of real) {
      const d = dep(n.name);
      const r = rows.get(d) || 0;
      rows.set(d, r + 1);
      n.position = [40 + d * 260, 40 + r * 190];
    }
    this.nodes.forEach((n, i) => (n.id = `${this.id}-${String(i + 1).padStart(2, "0")}`));
    return { id: this.id, name: this.name, nodes: this.nodes, connections: this.connections, settings: this.settings, active: false, pinData: {}, tags: [] };
  }
}

function research() {
  return new Workflow("CF 01 Daily competitor research", ID.research, { errorWorkflow: ID.errors })
    .note("## 01 Daily competitor research\nEvery morning: pull competitor ads from the Meta Ad Library, label angles and hooks with Claude, rank angles by long-running ads, write the Trends table in Airtable, post the top angles to the team channel.")
    .node("Every day 08:00", "n8n-nodes-base.scheduleTrigger", 1.2, daily(8))
    .node("Research", "n8n-nodes-base.httpRequest", 4.2, post("/research", "JSON.stringify({})", 600000))
    .node("Notify on?", "n8n-nodes-base.if", 2.2, ifTrue(`!!${NOTIFY}`))
    .node("Post top angles", "n8n-nodes-base.httpRequest", 4.2, notify("'Top creative angles today:\\n' + $json.trends.map((t) => '• ' + t.angle + ': ' + t.long_runners + ' long-running ads, ' + t.advertisers + ' advertisers, hooks ' + t.top_hook_types.join('/')).join('\\n')"), { onError: "continueRegularOutput" })
    .chain("Every day 08:00", "Research", "Notify on?")
    .link("Notify on?", "Post top angles", 0);
}

function request() {
  return new Workflow("CF 02 Creative request form", ID.request, { errorWorkflow: ID.errors })
    .note("## 02 Creative request\n/form/creative-request: a UA manager or producer orders a batch (concepts, locales, video yes/no). The service writes concepts from today's trends, renders every format and locale, voices the 9:16 cut and puts drafts on the Airtable board for review.")
    .node("Creative request", "n8n-nodes-base.formTrigger", 2.2, {
      formTitle: "New creative batch",
      formDescription: "Concepts are written from the latest competitor trends. Drafts land on the review board.",
      formFields: {
        values: [
          { fieldLabel: "Concepts", fieldType: "number", requiredField: true, placeholder: "4" },
          {
            fieldLabel: "Locales",
            fieldType: "dropdown",
            multiselect: true,
            requiredField: true,
            fieldOptions: { values: ["en-US", "de-DE", "fr-FR", "es-ES", "pt-BR", "it-IT"].map((option) => ({ option })) },
          },
          { fieldLabel: "Video", fieldType: "dropdown", requiredField: true, fieldOptions: { values: [{ option: "yes" }, { option: "no" }] } },
        ],
      },
      options: {},
    }, { webhookId: "creative-request" })
    .node("Generate", "n8n-nodes-base.httpRequest", 4.2, post(
      "/generate",
      "JSON.stringify({ count: Number($json.Concepts) || 4, locales: [].concat($json.Locales || []), video: $json.Video !== 'no' })",
      1800000,
    ))
    .node("Notify on?", "n8n-nodes-base.if", 2.2, ifTrue(`!!${NOTIFY}`))
    .node("Post batch ready", "n8n-nodes-base.httpRequest", 4.2, notify("'New creatives ready for review: ' + $json.creatives + ' images and ' + $json.videos + ' videos for concepts ' + $json.concepts.join(', ')"), { onError: "continueRegularOutput" })
    .chain("Creative request", "Generate", "Notify on?")
    .link("Notify on?", "Post batch ready", 0);
}

function launch() {
  return new Workflow("CF 03 Launch approved creatives", ID.launch, { errorWorkflow: ID.errors })
    .note("## 03 Launch approved\nEvery 30 minutes: pull statuses from the Airtable board; creatives a person approved become Meta ads (one ad set per locale and placement, 4:5 for feed, 9:16 for Reels and Stories), all PAUSED, so a person starts spend in Ads Manager.")
    .node("Every 30 min", "n8n-nodes-base.scheduleTrigger", 1.2, everyMinutes(30))
    .node("Launch", "n8n-nodes-base.httpRequest", 4.2, post("/launch", "JSON.stringify({})", 600000))
    .node("Launched any?", "n8n-nodes-base.if", 2.2, ifTrue(`($json.ads || 0) > 0 && !!${NOTIFY}`))
    .node("Post launch", "n8n-nodes-base.httpRequest", 4.2, notify("($json.dry_run ? '[dry run] ' : '') + $json.ads + ' new paused ads in ' + $json.ad_sets + ' ad sets, campaign ' + $json.campaign_id + '. Review and start them in Ads Manager.'"), { onError: "continueRegularOutput" })
    .chain("Every 30 min", "Launch", "Launched any?")
    .link("Launched any?", "Post launch", 0);
}

function fatigue() {
  return new Workflow("CF 04 Fatigue watch", ID.fatigue, { errorWorkflow: ID.errors })
    .note("## 04 Fatigue watch\nEvery morning: daily insights per live ad. Fatigued (CTR well below its own peak while frequency climbs, or CPI drifting over target) are marked on the board and get replacement concepts on the same angle with new hooks; cheap stable ads are flagged for scaling.")
    .node("Every day 10:00", "n8n-nodes-base.scheduleTrigger", 1.2, daily(10))
    .node("Check fatigue", "n8n-nodes-base.httpRequest", 4.2, post("/fatigue", "JSON.stringify({ autoReplace: true, replacements: 2 })", 1800000))
    .node("Anything to act on?", "n8n-nodes-base.if", 2.2, ifTrue(`($json.fatigued.length + $json.scale.length) > 0 && !!${NOTIFY}`))
    .node("Post fatigue report", "n8n-nodes-base.httpRequest", 4.2, notify(
      "'Creative check: ' + $json.checked + ' live ads.\\nFatigued (replacements are on the board): ' + ($json.fatigued.map((f) => f.creative_id).join(', ') || 'none') + '\\nScale candidates: ' + ($json.scale.map((s) => s.creative_id).join(', ') || 'none')",
    ), { onError: "continueRegularOutput" })
    .chain("Every day 10:00", "Check fatigue", "Anything to act on?")
    .link("Anything to act on?", "Post fatigue report", 0);
}

function errors() {
  return new Workflow("CF 05 Error handler", ID.errors)
    .note("## 05 Error handler\nEvery workflow points here. A failed step (API down, a provider rejecting a request) is posted to the team channel with the workflow, the node and the message.", 520, 110)
    .node("Error trigger", "n8n-nodes-base.errorTrigger", 1, {})
    .node("Notify on?", "n8n-nodes-base.if", 2.2, ifTrue(`!!${NOTIFY}`))
    .node("Post error", "n8n-nodes-base.httpRequest", 4.2, notify(
      "'creative-factory error in ' + (($json.workflow && $json.workflow.name) || '?') + ' at ' + (($json.execution && $json.execution.lastNodeExecuted) || '?') + ': ' + String(($json.execution && $json.execution.error && $json.execution.error.message) || 'unknown').slice(0, 300)",
    ), { onError: "continueRegularOutput" })
    .chain("Error trigger", "Notify on?")
    .link("Notify on?", "Post error", 0);
}

const workflows = [
  ["01-daily-research.json", research()],
  ["02-creative-request.json", request()],
  ["03-launch-approved.json", launch()],
  ["04-fatigue-watch.json", fatigue()],
  ["05-error-handler.json", errors()],
];
fs.mkdirSync(OUT_DIR, { recursive: true });
for (const [file, wf] of workflows) {
  const json = wf.toJSON();
  fs.writeFileSync(path.join(OUT_DIR, file), JSON.stringify(json, null, 2) + "\n");
  const nodes = json.nodes.filter((n) => n.type !== "n8n-nodes-base.stickyNote").length;
  console.log(`${file.padEnd(28)} ${json.name.padEnd(34)} ${nodes} nodes`);
}
