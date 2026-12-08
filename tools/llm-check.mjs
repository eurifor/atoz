#!/usr/bin/env node
/*
 * LLM-CHECK — prove the endpoint works before a real cycle.
 *
 *   node tools/llm-check.mjs              # endpoint from ATOZ_LLM_BASE_URL
 *   node tools/llm-check.mjs --mock       # local mock, no network
 *   node tools/llm-check.mjs --list-models
 *   node tools/llm-check.mjs --role=judgeB
 *   node tools/llm-check.mjs --role=judgeB --debug-raw
 *
 * It lists GET /v1/models when the gateway has it, then sends one tiny request
 * per role with that role's model, temperature and token cap, and prints
 * latency, success and JSON-parse success. Requests are recorded in the quota
 * ledger so the check cannot be used to go around the budgets.
 *
 * --debug-raw prints what the endpoint actually returned for each post: status,
 * finish_reason, token usage (reasoning included), content length and its first
 * 300 characters, which reasoning fields exist, and the exact parse or schema
 * error. It never prints the key or the Authorization header.
 *
 * Exit is graceful on purpose: no process.exit(), every response body read, the
 * socket closed before the request returns, and stdout flushed before main()
 * resolves. On Windows, tearing a process down with a handle still closing
 * aborts in libuv ("Assertion failed: ... src\win\async.c", nodejs/node#56645).
 */
import { loadGame } from "./prompts.mjs";
import { loadDotEnv } from "./machine/env.mjs";
import { LlmClient, apiKeyFromEnv, endpointFromEnv, isIgnoredModel, loadLlmConfig } from "./machine/llm.mjs";
import { loadPersonas } from "./machine/players.mjs";
import { startMockServer } from "./machine/mock-server.mjs";
import { openStore, SqliteLedger } from "./machine/store.mjs";
import { formatTable, flushOutput } from "./machine/util.mjs";

// .env (gitignored) may carry the endpoint and key; real environment wins.
loadDotEnv();

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(`--${name}`);
const value = (name) => {
  const hit = argv.find((arg) => arg.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : null;
};

/** One sanitized diagnostic per request, printed under the role being checked. */
function debugPrinter() {
  return (diag) => {
    const usage = diag.usage || {};
    const fields = Object.entries(diag.reasoning || {});
    const reasoningText = fields.length
      ? fields.map(([key, len]) => `${key}=${typeof len === "number" ? `${len} chars` : len}`).join(" · ")
      : "none";
    const errors = Array.isArray(diag.errors) && diag.errors.length > 1 ? `  (${diag.errors.length} errors: ${diag.errors.slice(0, 3).join("; ")})` : "";
    const lines = [
      `  raw   post ${diag.posts}  HTTP ${diag.status || "—"}  served ${diag.served || "—"}  finish_reason ${diag.finishReason ?? "—"}`,
      `  raw   usage prompt=${usage.prompt ?? "—"} completion=${usage.completion ?? "—"} total=${usage.total ?? "—"} reasoning=${usage.reasoning ?? "—"}`,
      `  raw   content ${diag.contentLength} chars${diag.contentTruncated ? " (first 300 shown)" : ""}: ${JSON.stringify(diag.contentPreview)}`,
      `  raw   reasoning fields: ${reasoningText}`,
      `  raw   error: ${diag.error || "none"}${errors}`
    ];
    if (!diag.served && diag.bodyPreview) lines.push(`  raw   body ${JSON.stringify(diag.bodyPreview)}`);
    console.log(lines.join("\n"));
  };
}

async function run() {
  const mock = flag("mock");
  const only = value("role");
  const listOnly = flag("list-models");
  const debugRaw = flag("debug-raw");
  const config = loadLlmConfig();

  if (flag("help")) {
    console.log(`Usage: node tools/llm-check.mjs [--mock] [--role=<role>] [--list-models] [--debug-raw]

  --mock         start the local deterministic mock gateway (no network, no key)
  --role=name    check one role instead of all six
  --list-models  only call GET /v1/models
  --debug-raw    print status, finish_reason, token usage, content preview and
                 the exact parse error for every reply (never the key)

Endpoint: ATOZ_LLM_BASE_URL (default http://localhost:8080/v1)
Key:      ATOZ_LLM_API_KEY (any placeholder on a keyless loopback gateway)
Start a local freellmpool gateway with:  freellmpool proxy --port 8080`);
    return 0;
  }

  let mockServer = null;
  let baseUrl = endpointFromEnv();
  let key = apiKeyFromEnv(process.env, baseUrl);
  let keySource = key.source;
  let apiKey = key.key;

  if (mock) {
    const game = loadGame();
    mockServer = await startMockServer({ prompts: game.prompts, personas: loadPersonas() });
    baseUrl = mockServer.url;
    apiKey = "mock";
    keySource = "mock";
  }

  const roles = only ? [only] : Object.keys(config.roles);
  if (only && !config.roles[only]) {
    console.error(`Unknown role "${only}". Roles: ${Object.keys(config.roles).join(", ")}`);
    if (mockServer) await mockServer.close();
    return 1;
  }

  console.log(`AtoZ content machine - llm-check`);
  console.log(`endpoint  ${baseUrl}${mock ? "  (local mock)" : ""}`);
  console.log(`key       ${keySource === "env" ? "from ATOZ_LLM_API_KEY" : keySource}`);
  if (debugRaw) console.log(`debug     printing sanitized reply diagnostics (--debug-raw)`);
  if (!apiKey) {
    console.error("\nNo API key. Set ATOZ_LLM_API_KEY, or run against the mock with --mock.");
    console.error("On a keyless loopback gateway any placeholder value works.");
    if (mockServer) await mockServer.close();
    return 1;
  }
  if (config.ignoredAssignments.length) {
    console.log(`warning   ignored model assigned to a role: ${config.ignoredAssignments.map((r) => `${r.model} (${r.role})`).join(", ")}`);
  }

  const store = openStore(config.settings.dbPath);
  const budgets = Object.fromEntries(Object.entries(config.roles).map(([role, cfg]) => [role, cfg.dailyRequestBudget]));
  const ledger = new SqliteLedger(store, { budgets });
  const client = new LlmClient({
    config,
    ledger,
    baseUrl,
    apiKey,
    keySource,
    command: "llm-check",
    onDebug: debugRaw ? debugPrinter() : null
  });

  try {
    const listing = await client.listModels();
    if (listing.ok) {
      console.log(`models    ${listing.models.length} from GET /v1/models${listing.models.length ? `: ${listing.models.slice(0, 24).join(", ")}${listing.models.length > 24 ? ", ..." : ""}` : ""}`);
    } else {
      console.log(`models    GET /v1/models unavailable (${listing.error}); roles use the ids in config/llm.json`);
    }
    if (config.ignore.length) {
      const offered = listing.ok ? listing.models.filter((model) => isIgnoredModel(model, config.ignore)) : [];
      console.log(`ignore    ${config.ignore.join(", ")}${offered.length ? `  (also offered by the gateway: ${offered.join(", ")})` : ""}`);
    }

    if (listOnly) {
      if (listing.ok) console.log(listing.models.join("\n"));
      return listing.ok ? 0 : 1;
    }

    const results = [];
    for (const role of roles) {
      const cfg = config.roles[role];
      const row = await client.checkRole(role);
      const unverified = row.unverified || !cfg.models.length;
      results.push({
        role,
        family: cfg.family ?? "—",
        requested: row.modelRequested ?? "—",
        served: row.model || "—",
        "ms": row.latencyMs,
        json: unverified ? "—" : row.ok ? "yes" : "no",
        status: unverified ? "UNVERIFIED" : row.ok ? "PASS" : `FAIL (${row.error})`
      });
      process.stdout.write(`  ${row.ok ? "ok" : unverified ? "skip" : "fail"}  ${role.padEnd(11)} ${String(row.modelRequested ?? "—").padEnd(38)} ${String(row.latencyMs).padStart(6)} ms\n`);
    }

    console.log("");
    console.log(formatTable(results));

    const checked = results.filter((r) => r.status !== "UNVERIFIED");
    const unverified = results.length - checked.length;
    const families = new Set(checked.map((r) => r.family));
    const judgeFamilies = checked.filter((r) => r.role.startsWith("judge")).map((r) => r.family);
    console.log("");
    console.log(`Judge families: ${judgeFamilies.length ? judgeFamilies.join(", ") : "no judge role checked"}${new Set(judgeFamilies).size !== judgeFamilies.length ? "  (WARNING: two judges share a family)" : ""}`);
    console.log(`Roles checked: ${checked.length}/${results.length}${unverified ? `, ${unverified} UNVERIFIED (${results.filter((r) => r.status === "UNVERIFIED").map((r) => r.role).join(", ")})` : ""}, distinct families: ${families.size}`);

    const stats = store.modelStats().filter((row) => row.parse_attempts > 0);
    console.log(`Parse failures per model: ${stats.length ? stats.map((row) => `${row.model} ${row.parse_failures}/${row.parse_attempts}`).join(" · ") : "none recorded"}`);

    const usage = store.dailyUsage();
    console.log(`Requests today: ${usage.map((u) => `${u.role} ${u.requests}/${budgets[u.role] ?? "—"}`).join(" · ") || "none"}`);

    return results.every((r) => r.status === "UNVERIFIED" || r.json === "yes") ? 0 : 1;
  } finally {
    store.close();
    if (mockServer) await mockServer.close();
  }
}

async function main() {
  try {
    return await run();
  } finally {
    // Every write has landed and the event loop has nothing left to close
    // before the process is allowed to exit.
    await flushOutput();
  }
}

main().then(
  (code) => {
    // Let the event loop drain instead of tearing handles down mid-close.
    process.exitCode = code;
  },
  (err) => {
    console.error(err && err.stack ? err.stack : String(err));
    process.exitCode = 1;
  }
);
