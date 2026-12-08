import assert from "node:assert/strict";
import { after, test } from "node:test";
import { loadGame } from "../../tools/prompts.mjs";
import { BudgetExceededError, LlmClient, MemoryLedger } from "../../tools/machine/llm.mjs";
import { startMockServer } from "../../tools/machine/mock-server.mjs";
import { loadPersonas } from "../../tools/machine/players.mjs";

const game = loadGame();
const servers = [];
after(async () => {
  await Promise.all(servers.map((server) => server.close()));
});

async function mock() {
  const server = await startMockServer({ prompts: game.prompts, personas: loadPersonas() });
  servers.push(server);
  return server;
}

function configFor(models, settings = {}) {
  return {
    roles: {
      player: {
        family: "test",
        models,
        requestsPerMinute: 0,
        dailyRequestBudget: 100,
        concurrency: 1,
        maxTokens: 64,
        temperature: 0,
        timeoutMs: 5000
      }
    },
    settings: {
      retries: 3,
      backoffBaseMs: 2,
      backoffMaxMs: 20,
      breakerThreshold: 3,
      breakerCooldownMs: 10000,
      demoteAfterAttempts: 4,
      demoteParseFailureRate: 0.5,
      judgeBatchSize: 30,
      dbPath: "out/machine.db",
      logDir: "out/logs",
      ...settings
    }
  };
}

async function client(models, { settings, ledger } = {}) {
  const server = await mock();
  return {
    server,
    client: new LlmClient({
      config: configFor(models, settings),
      baseUrl: server.url,
      apiKey: "mock",
      keySource: "mock",
      ledger: ledger || new MemoryLedger({ budgets: { player: 100 } })
    })
  };
}

test("GET /v1/models is listed when the gateway provides it", async () => {
  const { client: llm } = await client(["mock/good"]);
  const listing = await llm.listModels();
  assert.equal(listing.ok, true);
  assert.ok(listing.models.includes("mock/good"));
});

test("a prose reply gets exactly one repair retry and then passes", async () => {
  const { client: llm } = await client(["mock/repair"]);
  const result = await llm.checkRole("player");
  assert.equal(result.ok, true);
  assert.equal(result.posts, 2);
  assert.equal(result.model, "mock/repair");
});

test("a model that never returns JSON is logged as unparsable after the repair retry", async () => {
  const ledger = new MemoryLedger({ budgets: { player: 100 } });
  const { client: llm } = await client(["mock/garbage"], { ledger });
  const result = await llm.checkRole("player");
  assert.equal(result.ok, false);
  assert.equal(result.error, "unparsable");
  assert.equal(result.posts, 2);
  const stats = ledger.models.get("mock/garbage");
  assert.equal(stats.parse_failures, 2);
});

test("a 429 is honoured with Retry-After and retried", async () => {
  const { client: llm } = await client(["mock/mute"], { settings: { backoffMaxMs: 40 } });
  const started = Date.now();
  const result = await llm.checkRole("player");
  assert.equal(result.ok, true);
  assert.equal(result.posts, 2);
  assert.ok(Date.now() - started >= 40, "waited at least once");
});

test("5xx is retried, and a model that only fails trips the circuit breaker", async () => {
  const { client: llm } = await client(["mock/dead"]);
  const first = await llm.checkRole("player");
  assert.equal(first.ok, false);
  assert.match(first.error, /circuit-open|http-503/);
  assert.equal(first.posts, 3, "three failed posts, then the breaker opens");
  const second = await llm.checkRole("player");
  assert.equal(second.ok, false);
  assert.equal(second.error, "circuit-open");
  assert.equal(second.posts, 0, "an open breaker makes no request");
});

test("a model with a high parse-failure rate is demoted behind its fallback", async () => {
  const { client: llm } = await client(["mock/garbage", "mock/good"], {
    settings: { demoteAfterAttempts: 1, demoteParseFailureRate: 0 }
  });
  const first = await llm.call("player", {
    messages: [{ role: "user", content: "Return {\"ok\": true}" }],
    schema: "echo"
  });
  assert.equal(first.ok, true, "the fallback answers when the first model is unparsable");
  assert.equal(first.model, "mock/good");
  assert.equal(llm.modelOrder("player")[0], "mock/good", "the unparsable model is demoted");
});

test("the ledger blocks the request once the daily budget is spent", async () => {
  const ledger = new MemoryLedger({ budgets: { player: 1 } });
  const { client: llm } = await client(["mock/good"], { ledger });
  const first = await llm.checkRole("player");
  assert.equal(first.ok, true);
  await assert.rejects(() => llm.checkRole("player"), (err) => err instanceof BudgetExceededError);
  assert.equal(ledger.used("player"), 1);
});

test("the model that actually answered is recorded, not just the one requested", async () => {
  const ledger = new MemoryLedger({ budgets: { player: 100 } });
  const { client: llm } = await client(["mock/good"], { ledger });
  await llm.checkRole("player");
  const row = ledger.rows[0];
  assert.equal(row.modelRequested, "mock/good");
  assert.equal(row.modelServed, "mock/good");
  assert.ok(row.promptTokens > 0);
});

test("reasoning fields never reach the parser, only the final message does", async () => {
  const bodies = [];
  const fakeFetch = async (_url, init) => {
    bodies.push(JSON.parse(init.body));
    return new Response(
      JSON.stringify({
        model: "openai/gpt-oss-120b",
        choices: [
          {
            message: {
              content: [{ type: "reasoning", text: "{\"ok\": false}" }, { type: "text", text: "{\"ok\": true}" }],
              reasoning: "{\"ok\": false}",
              reasoning_content: "not json at all"
            }
          }
        ],
        usage: { prompt_tokens: 3, completion_tokens: 2 }
      }),
      { status: 200, headers: { "content-type": "application/json" } }
    );
  };
  const llm = new LlmClient({
    config: configFor(["openai/gpt-oss-120b"]),
    ledger: new MemoryLedger({ budgets: { player: 100 } }),
    fetchImpl: fakeFetch,
    baseUrl: "http://mock/v1",
    apiKey: "x"
  });
  const result = await llm.checkRole("player");
  assert.equal(result.ok, true);
  assert.equal(result.model, "openai/gpt-oss-120b");
  assert.equal(bodies[0].max_tokens, 32);
});
