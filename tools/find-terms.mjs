#!/usr/bin/env node
/*
 * FIND-TERMS — Phase 4: ask one model for members a category is missing.
 *
 *   node tools/find-terms.mjs --mock --category=animals --verify
 *   node tools/find-terms.mjs --category=animals --letters=A,B,C
 *   node tools/find-terms.mjs --verify            # judge whatever is queued
 *
 * Candidates are inserted as ordinary list disputes, so the same verifiers and
 * the same release gates judge them. Nothing here accepts a term: without
 * --verify you only add candidates to the queue.
 *
 * Exit codes: 0 done, 1 the term finder could not run (no key, no model).
 */
import { readFileSync } from "node:fs";
import { loadGame } from "./prompts.mjs";
import { loadDotEnv } from "./machine/env.mjs";
import { LlmClient, apiKeyFromEnv, endpointFromEnv, loadLlmConfig } from "./machine/llm.mjs";
import { startMockServer } from "./machine/mock-server.mjs";
import { loadPersonas } from "./machine/players.mjs";
import { openStore, SqliteLedger } from "./machine/store.mjs";
import { createEvidence, noEvidence } from "./machine/evidence.mjs";
import { findTerms } from "./machine/term-finders.mjs";
import { flushOutput, formatTable, LETTERS, resolvePath } from "./machine/util.mjs";
import { verifyDisputes } from "./machine/verifiers.mjs";

loadDotEnv();

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(`--${name}`);
const value = (name) => {
  const hit = argv.find((arg) => arg.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : null;
};
const listValue = (name) =>
  value(name)
    ? value(name)
        .split(",")
        .map((part) => part.trim().toUpperCase())
        .filter(Boolean)
    : null;

const HELP = `Usage: node tools/find-terms.mjs [--mock] [options]

  --mock                 use the local scripted endpoint (no network, no key)
  --live                 use ATOZ_LLM_BASE_URL (default when --mock is absent)
  --category=a,b         categories to search (default: all shipped)
  --letters=A,B          letters to ask about (default: A-Z)
  --batch=N              letters per request (default config/creator.json)
  --per-letter=N         most candidates kept per letter (default 4)
  --verify               run the verifiers over the queue afterwards
  --limit=N              disputes the verifier pass may judge (default 200)
  --db=PATH              store to use (default out/machine.db)
  --json                 print the summary as JSON

Candidates become pending proposals only after the judge quorum agrees, and only
approved proposals can reach a release.`;

async function main() {
  if (flag("help")) {
    console.log(HELP);
    return 0;
  }
  const config = loadLlmConfig();
  const game = loadGame();
  const store = openStore(value("db") || config.settings.dbPath);
  let creator = {};
  try {
    creator = JSON.parse(readFileSync(resolvePath("config/creator.json"), "utf8"));
  } catch {
    creator = {};
  }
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
    const client = new LlmClient({ config, ledger, baseUrl, apiKey, keySource: mock ? "mock" : "env", command: mock ? "terms-mock" : "terms" });

    const summary = await findTerms({
      client,
      store,
      game,
      prompts: game.prompts,
      config: { ...config, ...creator },
      categories: value("category") ? value("category").split(",").map((id) => id.trim()) : null,
      letters: listValue("letters") || LETTERS,
      lettersPerBatch: value("batch") ? Number(value("batch")) : creator.termsLettersPerBatch,
      perLetter: value("per-letter") ? Number(value("per-letter")) : creator.termsPerLetter || 4
    });

    console.log(`AtoZ content machine - find terms${mock ? "  (local mock)" : `  ${baseUrl}`}`);
    if (summary.skipped) {
      console.error(summary.skipped);
      return 1;
    }
    console.log("");
    console.log(
      formatTable([
        {
          categories: summary.categories,
          batches: summary.batches,
          requests: summary.requests,
          failed: summary.failed,
          returned: summary.returned,
          new: summary.candidates,
          "already accepted": summary.alreadyAccepted,
          duplicates: summary.duplicates,
          "wrong letter": summary.wrongLetter
        }
      ])
    );

    if (flag("verify")) {
      console.log("");
      const verified = await verifyDisputes({
        client,
        store,
        prompts: game.prompts,
        config,
        evidence: createEvidence([noEvidence]),
        limit: Number(value("limit")) || 200
      });
      console.log(
        formatTable([
          {
            disputes: verified.disputes,
            batches: verified.batches,
            requests: verified.requests,
            pass: verified.outcomes.pass,
            reject: verified.outcomes.reject,
            queue: verified.outcomes.unverified
          }
        ])
      );
      console.log("");
      console.log("No term is accepted here: check the queue with `node tools/review.mjs`.");
    }
    if (flag("json")) console.log(JSON.stringify(summary, null, 2));
    return 0;
  } catch (err) {
    console.error(`find-terms failed: ${err?.message || err}`);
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
