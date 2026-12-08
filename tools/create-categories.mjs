#!/usr/bin/env node
/*
 * CREATE-CATEGORIES — Phase 4: propose new categories, then measure them.
 *
 *   node tools/create-categories.mjs --mock
 *   node tools/create-categories.mjs --count=2 --json
 *   node tools/create-categories.mjs --drafts=out/drafts
 *
 * A category that passes every gate becomes a PENDING `new-category` proposal
 * with status "needs-review". A category that fails is written to
 * out/drafts/<id>.json with its gate values and never reaches the queue. Nothing
 * is approved, scheduled or written into atoz.html.
 *
 * Exit codes: 0 ran (even when every candidate failed), 1 could not run.
 */
import { loadGame } from "./prompts.mjs";
import { loadDotEnv } from "./machine/env.mjs";
import { LlmClient, apiKeyFromEnv, endpointFromEnv, loadLlmConfig } from "./machine/llm.mjs";
import { startMockServer } from "./machine/mock-server.mjs";
import { loadPersonas } from "./machine/players.mjs";
import { openStore, SqliteLedger } from "./machine/store.mjs";
import { createCategories } from "./machine/creators.mjs";
import { flushOutput, formatTable, readJson } from "./machine/util.mjs";

loadDotEnv();

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(`--${name}`);
const value = (name) => {
  const hit = argv.find((arg) => arg.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : null;
};

const HELP = `Usage: node tools/create-categories.mjs [--mock] [options]

  --mock              use the local scripted endpoint (no network, no key)
  --live              use ATOZ_LLM_BASE_URL (default when --mock is absent)
  --count=N           ideas to ask for and generate (default 3)
  --drafts=PATH       where candidate files are written (default out/drafts)
  --db=PATH           store to use (default out/machine.db)
  --json              print the summary as JSON

Gates come from the atoz-category-factory skill's gates.json: data integrity,
playability, Jaccard overlap, cross-category negatives, sensitivity, difficulty.
A passing category is a needs-review proposal only — never scheduled.`;

async function main() {
  if (flag("help")) {
    console.log(HELP);
    return 0;
  }
  const config = loadLlmConfig();
  const creator = (() => {
    try {
      return readJson("config/creator.json");
    } catch {
      return {};
    }
  })();
  const game = loadGame();
  const store = openStore(value("db") || config.settings.dbPath);
  const mock = flag("mock") || !flag("live");
  let server = null;
  let baseUrl = endpointFromEnv();
  let apiKey = apiKeyFromEnv(process.env, baseUrl).key;

  try {
    if (mock) {
      server = await startMockServer({ prompts: game.prompts, personas: loadPersonas() });
      baseUrl = server.url;
      apiKey = "mock";
    } else if (!apiKey) {
      console.error(`No API key for ${baseUrl}. Put ATOZ_LLM_API_KEY in .env, or run with --mock.`);
      return 1;
    }
    const ledger = new SqliteLedger(store, {
      budgets: mock ? {} : Object.fromEntries(Object.entries(config.roles).map(([role, cfg]) => [role, cfg.dailyRequestBudget]))
    });
    const client = new LlmClient({ config, ledger, baseUrl, apiKey, keySource: mock ? "mock" : "env", command: mock ? "creator-mock" : "creator" });

    const summary = await createCategories({
      client,
      store,
      game,
      prompts: game.prompts,
      config: { ...config, creator },
      count: Number(value("count")) || creator.ideasPerRun || 3,
      draftDir: value("drafts") || creator.draftDir
    });

    console.log(`AtoZ content machine - category creator${mock ? "  (local mock)" : `  ${baseUrl}`}`);
    if (summary.skipped) {
      console.error(summary.skipped);
      return 1;
    }
    if (summary.error) {
      console.error(`creator call failed: ${summary.error}`);
      return 1;
    }
    console.log("");
    console.log(
      formatTable([
        { ideas: summary.ideas, generated: summary.generated, passed: summary.passed, rejected: summary.rejected, requests: summary.requests }
      ])
    );
    if (summary.drafts.length) {
      console.log("");
      console.log(formatTable(summary.drafts.map((draft) => ({ id: draft.id, status: draft.status, file: draft.path }))));
    }
    const accepted = store.proposals({ status: "pending", kind: "new-category", limit: 50 });
    if (accepted.length) {
      console.log("");
      console.log("Needs review (never scheduled):");
      console.log(formatTable(accepted.map((row) => ({
        proposal: row.id,
        id: row.category_id,
        title: row.provenance?.category || row.category_id,
        letters: row.provenance?.letters ?? "",
        stars: row.provenance?.difficulty?.stars ?? ""
      }))));
      console.log("Review with `node tools/review.mjs --kind=new-category`.");
    }
    if (flag("json")) console.log(JSON.stringify(summary, null, 2));
    return 0;
  } catch (err) {
    console.error(`create-categories failed: ${err?.message || err}`);
    return 1;
  } finally {
    if (server) await server.close();
    store.close();
  }
}

try {
  process.exitCode = await main();
} catch (err) {
  console.error(err && err.stack ? err.stack : String(err));
  process.exitCode = 1;
}
await flushOutput();
