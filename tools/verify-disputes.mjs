#!/usr/bin/env node
/*
 * VERIFY-DISPUTES — Phase 2: judge the review queue's candidates.
 *
 *   node tools/verify-disputes.mjs                 # live endpoint from .env / env
 *   node tools/verify-disputes.mjs --mock          # local scripted judges, no network
 *   node tools/verify-disputes.mjs --limit=60 --category=animals
 *   node tools/verify-disputes.mjs --mock --evidence=config/evidence.json
 *
 * Every pending list dispute is batched and sent to each judge role; the family
 * quorum turns the verdicts into pending proposals. Nothing is approved here: the
 * output is a queue for `node tools/review.mjs`.
 *
 * Exit codes: 0 finished, 1 anything that stopped the run (a spent budget, no key).
 */
import { loadGame } from "./prompts.mjs";
import { loadDotEnv } from "./machine/env.mjs";
import { createEvidence, createJsonEvidence, noEvidence } from "./machine/evidence.mjs";
import { LlmClient, apiKeyFromEnv, endpointFromEnv, loadLlmConfig } from "./machine/llm.mjs";
import { startMockServer } from "./machine/mock-server.mjs";
import { loadPersonas } from "./machine/players.mjs";
import { openStore, SqliteLedger } from "./machine/store.mjs";
import { flushOutput, formatTable } from "./machine/util.mjs";
import { judgeRoles, verifyDisputes } from "./machine/verifiers.mjs";

loadDotEnv();

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(`--${name}`);
const value = (name) => {
  const hit = argv.find((arg) => arg.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : null;
};

const HELP = `Usage: node tools/verify-disputes.mjs [--mock] [options]

  --mock             use the local scripted judges (no network, no key)
  --live             use ATOZ_LLM_BASE_URL (default when --mock is absent)
  --limit=N          maximum disputes to judge this pass (default 500)
  --category=ID      only judge one category
  --batch=N          override settings.judgeBatchSize (default 30)
  --db=PATH          store to use (default out/machine.db)
  --evidence=PATH    JSON evidence index { "term": ["category", ...] }
  --json             print the summary as JSON
  --help             this text

Judges are the judge* roles in config/llm.json that have a model. judgeC having
none is fine: the quorum needs two known families, and an empty slot is never PASS.`;

async function main() {
  if (flag("help")) {
    console.log(HELP);
    return 0;
  }

  const config = loadLlmConfig();
  const game = loadGame();
  const store = openStore(value("db") || config.settings.dbPath);
  const mock = flag("mock") || !flag("live");
  let server = null;
  let baseUrl = endpointFromEnv();
  let apiKey = apiKeyFromEnv(process.env, baseUrl).key;

  try {
    const roles = judgeRoles(config);
    if (!roles.length) {
      console.error("No judge role has a model in config/llm.json.");
      return 1;
    }

    if (mock) {
      server = await startMockServer({ prompts: game.prompts, personas: loadPersonas() });
      baseUrl = server.url;
      apiKey = "mock";
    } else if (!apiKey) {
      console.error(`No API key for ${baseUrl}. Put ATOZ_LLM_API_KEY in .env, or run with --mock.`);
      return 1;
    }

    const ledger = new SqliteLedger(store, {
      // The mock is free: never spend a real daily budget on it.
      budgets: mock ? {} : Object.fromEntries(Object.entries(config.roles).map(([role, cfg]) => [role, cfg.dailyRequestBudget])),
      breakerThreshold: Number(config.settings.breakerThreshold) || 3,
      breakerCooldownMs: Number(config.settings.breakerCooldownMs) || 60000
    });
    const client = new LlmClient({
      config,
      ledger,
      baseUrl,
      apiKey,
      keySource: mock ? "mock" : "env",
      command: mock ? "verify-mock" : "verify"
    });
    const evidencePath = value("evidence");
    const evidence = evidencePath ? createEvidence([createJsonEvidence(evidencePath)]) : createEvidence([noEvidence]);

    const summary = await verifyDisputes({
      client,
      store,
      prompts: game.prompts,
      config,
      evidence,
      limit: Number(value("limit")) || 500,
      category: value("category"),
      batchSize: value("batch") ? Number(value("batch")) : null
    });

    console.log(`AtoZ content machine - verify disputes${mock ? "  (local scripted judges)" : `  ${baseUrl}`}`);
    console.log(`judges    ${roles.join(", ")}${config.roles.judgeC && !config.roles.judgeC.models.length ? "  (judgeC empty: UNVERIFIED slot)" : ""}`);
    console.log(`evidence  ${evidence.describe()}`);
    console.log("");
    if (!summary.disputes) {
      console.log("Nothing to judge: no pending list disputes. Run a cycle first.");
      return 0;
    }
    console.log(
      formatTable([
        {
          disputes: summary.disputes,
          batches: summary.batches,
          requests: summary.requests,
          pass: summary.outcomes.pass,
          reject: summary.outcomes.reject,
          queue: summary.outcomes.unverified
        }
      ])
    );
    console.log("");
    console.log(
      formatTable(
        roles.map((role) => ({
          role,
          ok: summary.judges[role].ok,
          failed: summary.judges[role].failed,
          last: summary.judges[role].errors.at(-1) || ""
        }))
      )
    );
    console.log("");
    console.log(
      formatTable([
        {
          "proposal": "add-term/accept",
          n: summary.proposals.byAction.accept
        },
        { proposal: "add-negative/add", n: summary.proposals.byAction.add },
        { proposal: "add-term/review", n: summary.proposals.byAction.review },
        { proposal: "new rows", n: summary.proposals.created },
        { proposal: "already existed", n: summary.proposals.existing }
      ])
    );
    console.log("");
    console.log(`Next: node tools/review.mjs --list${mock ? ` --db=${store.path}` : ""}`);
    if (flag("json")) console.log(JSON.stringify(summary, null, 2));
    return 0;
  } catch (err) {
    console.error(`verify-disputes failed: ${err?.message || err}`);
    if (err?.name === "BudgetExceededError") console.error("The pass stopped at a daily budget; verdicts already saved are kept.");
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
