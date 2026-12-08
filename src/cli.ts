// npm run demo                     research -> produce -> approve all (demo) -> launch (paused) -> fatigue + replace -> report
// npm run research | generate | launch | fatigue | report
// npm run rerender                 new backgrounds, images and voiced videos from the saved copy (no LLM calls)
// npx tsx src/cli.ts approve <creative ids...> | approve --all | reject <ids...> | sync
import { describeProviders } from "./config.js";
import { createContext, settleUsage } from "./pipeline/context.js";
import { watchFatigue } from "./pipeline/fatigue.js";
import { launch } from "./pipeline/launch.js";
import { produce, rerender, setStatus, syncReview } from "./pipeline/produce.js";
import { research } from "./pipeline/research.js";
import { writeReport } from "./report.js";
import { logRun } from "./state.js";

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? (args[i + 1] && !args[i + 1].startsWith("--") ? args[i + 1] : "true") : undefined;
}

async function main() {
  const [cmd = "all", ...args] = process.argv.slice(2);
  const ctx = createContext();
  console.log(describeProviders());
  const t0 = Date.now();

  const generate = () =>
    produce(ctx, {
      count: flag(args, "count") ? Number(flag(args, "count")) : undefined,
      locales: flag(args, "locales")?.split(","),
      video: flag(args, "no-video") ? false : true,
    });

  switch (cmd) {
    case "research":
      await research(ctx);
      break;
    case "generate":
      if (!ctx.state.trends.length) await research(ctx);
      await generate();
      break;
    case "approve":
    case "reject": {
      const status = cmd === "approve" ? "approved" : "rejected";
      const n = setStatus(ctx, args.includes("--all") ? "all-drafts" : args, status);
      logRun(ctx.state, cmd, `${n} creatives set to ${status} from the command line`);
      await ctx.board.pushCreatives(ctx.state.creatives.filter((c) => c.status === status));
      break;
    }
    case "rerender":
      // New images and voiced videos from the copy already written: no LLM spend.
      await rerender(ctx, { video: flag(args, "no-video") ? false : true });
      break;
    case "sync":
      console.log(`${await syncReview(ctx)} statuses pulled from ${ctx.board.name}`);
      break;
    case "launch":
      await syncReview(ctx);
      await launch(ctx);
      break;
    case "fatigue":
      await watchFatigue(ctx, { autoReplace: Boolean(flag(args, "replace")) });
      break;
    case "report":
      break;
    case "all": {
      if (ctx.state.creatives.length && !flag(args, "fresh")) {
        console.log("out/ already has a run; delete out/ or pass --fresh to start another one on top of it");
      }
      await research(ctx);
      await generate();
      const n = setStatus(ctx, "all-drafts", "approved");
      logRun(ctx.state, "approve", `${n} drafts auto-approved for the demo (in production a person approves on the board)`);
      await launch(ctx);
      await watchFatigue(ctx, { autoReplace: true });
      break;
    }
    default:
      console.error(`unknown command ${cmd}`);
      process.exit(1);
  }
  settleUsage(ctx);
  const file = writeReport(ctx.state, ctx.brief);
  console.log(`done in ${((Date.now() - t0) / 1000).toFixed(1)} s, report: ${file}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
