#!/usr/bin/env node
/*
 * RUN-CYCLE — one budget-limited cycle of the content machine.
 *
 *   node tools/run-cycle.mjs                       # dry run: local mock, no network, no key
 *   node tools/run-cycle.mjs --seed=7 --categories=animals,foods
 *   node tools/run-cycle.mjs --resume=dry-s42-xxxx # continue a crashed or stopped run
 *   node tools/run-cycle.mjs --crash-after=5        # prove resume: exits 9 mid-run
 *   node tools/run-cycle.mjs --live                 # real endpoint from ATOZ_LLM_BASE_URL
 *
 * Exit codes: 0 finished, 9 simulated crash (resume with the printed command),
 * 1 everything else.
 *
 * The code is set as process.exitCode and the streams are flushed, so the event
 * loop drains on its own: process.exit() mid-teardown aborts on Windows
 * (nodejs/node#56645).
 */
import { SimulatedCrash, parseBudgetSpec, printScoreboard, runCycle } from "./machine/cycle.mjs";
import { loadDotEnv } from "./machine/env.mjs";
import { flushOutput } from "./machine/util.mjs";

// .env (gitignored) may carry the endpoint and key; real environment wins.
loadDotEnv();

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(`--${name}`);
const value = (name) => {
  const hit = argv.find((arg) => arg.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : null;
};
const list = (name) => {
  const raw = value(name);
  return raw ? raw.split(",").map((item) => item.trim()).filter(Boolean) : undefined;
};

async function main() {
  if (flag("help")) {
    console.log(`Usage: node tools/run-cycle.mjs [--live] [options]

  --dry-run            use the local mock gateway (default)
  --live               call ATOZ_LLM_BASE_URL instead of the mock
  --seed=N             seed for unit seeds and the mock (default 42)
  --personas=a,b       persona ids (default: all 12)
  --categories=a,b     prompt ids (default: animals,foods,countries)
  --run-id=ID          name the run (default: dry-s<seed>-<time>)
  --resume=ID          continue a run that crashed or hit its budget
  --force              resume a run that is already done
  --budget=role=n      tighten a daily request budget (repeatable, comma separated)
  --crash-after=N      exit 9 after N committed units, leaving the run resumable
  --db=PATH            store to use (default out/machine.db)
  --concurrency=N      parallel player requests (dry runs default to 1 for stable logs)
  --json               print the full summary as JSON after the scoreboard

Dry runs need no key and make no network calls.`);
    return 0;
  }

  const options = {
    mock: !flag("live"),
    seed: value("seed") ?? 42,
    personas: list("personas"),
    categories: list("categories"),
    runId: value("run-id") || undefined,
    resume: value("resume") || undefined,
    budget: value("budget") || null,
    crashAfter: Number(value("crash-after")) || 0,
    dbPath: value("db") || undefined,
    concurrency: value("concurrency") ? Number(value("concurrency")) : undefined,
    force: flag("force")
  };

  try {
    if (options.budget) parseBudgetSpec(options.budget);
    const summary = await runCycle(options);
    console.log(printScoreboard(summary));
    if (flag("json")) console.log(JSON.stringify(summary, null, 2));
    if (summary.status === "running") {
      console.log(`\nRun left resumable. Continue with:\n  node tools/run-cycle.mjs --resume=${summary.run_id}${options.mock ? " --dry-run" : ""}`);
      return 9;
    }
    return summary.status === "failed" ? 1 : 0;
  } catch (err) {
    if (err instanceof SimulatedCrash) {
      console.error(`Simulated crash: ${err.message} (the run is resumable)`);
      return 9;
    }
    console.error(`run-cycle failed: ${err.message}`);
    return 1;
  }
}

try {
  process.exitCode = await main();
} catch (err) {
  console.error(err && err.stack ? err.stack : String(err));
  process.exitCode = 1;
}
await flushOutput();
