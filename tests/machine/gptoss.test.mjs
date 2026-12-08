/*
 * gpt-oss on Groq returned empty message.content with finish_reason "length"
 * while qwen answered, which llm-check reported as "unparsable". The cause is
 * the health check's 32-token cap: gpt-oss reasons by default (include_reasoning
 * defaults to true and reasoning counts as completion tokens), so the whole
 * budget went to thinking and the answer never started.
 *
 * These tests pin the diagnostic that shows it, the documented fix
 * (reasoning_effort / reasoning_format, per model id), and that nothing else got
 * looser: an empty reply and a wrong-typed reply are still failures.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { LlmClient, MemoryLedger, loadLlmConfig } from "../../tools/machine/llm.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURE = JSON.parse(readFileSync(join(HERE, "..", "fixtures", "groq-gpt-oss-length.json"), "utf8"));
const GPT_OSS = { "openai/gpt-oss-20b": { reasoning_effort: "low", reasoning_format: "hidden" } };

function completion(model, content, finishReason = "stop") {
  return {
    id: "chatcmpl-test",
    object: "chat.completion",
    created: 0,
    model,
    choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: finishReason }],
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }
  };
}

function configWith(models, { modelParams = {}, checkMaxTokens } = {}) {
  return {
    roles: {
      player: {
        family: "test",
        models,
        requestsPerMinute: 0,
        dailyRequestBudget: 100,
        concurrency: 1,
        maxTokens: 64,
        ...(checkMaxTokens ? { checkMaxTokens } : {}),
        temperature: 0,
        timeoutMs: 5000
      }
    },
    modelParams,
    ignore: [],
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
      logDir: "out/logs"
    }
  };
}

/** A fetch that replays replies in order, then repeats the last one. */
function replay(replies, { modelParams = {}, checkMaxTokens } = {}) {
  const bodies = [];
  const fetchImpl = async (_url, init) => {
    bodies.push(JSON.parse(init.body));
    const reply = replies[Math.min(bodies.length - 1, replies.length - 1)];
    return new Response(JSON.stringify(reply), { status: 200, headers: { "content-type": "application/json" } });
  };
  const llm = new LlmClient({
    config: configWith(replies[0].model ? [replies[0].model] : ["openai/gpt-oss-20b"], { modelParams, checkMaxTokens }),
    ledger: new MemoryLedger({ budgets: { player: 100 } }),
    fetchImpl,
    baseUrl: "http://mock/v1",
    apiKey: "sk-test-secret"
  });
  return { llm, bodies };
}

test("a 32-token gpt-oss health check is diagnosed as reasoning eating the budget", async () => {
  const { llm, bodies } = replay([FIXTURE]);
  const result = await llm.checkRole("player");

  assert.equal(bodies[0].max_tokens, 32, "the old check cap was the whole budget");
  assert.equal(result.ok, false);
  assert.equal(result.error, "unparsable");

  const diag = result.debug;
  assert.equal(diag.status, 200, "the request itself succeeded");
  assert.equal(diag.finishReason, "length", "not a fence or a schema problem: the reply was cut off");
  assert.equal(diag.contentLength, 0, "content is empty");
  assert.equal(diag.contentPreview, "");
  assert.equal(typeof diag.reasoning.reasoning, "number");
  assert.ok(diag.reasoning.reasoning > 0, "the budget went to the reasoning field");
  assert.equal(diag.usage.reasoning, 32);
  assert.equal(diag.usage.completion, 32);
  assert.equal(diag.error, "empty response", "the exact parse error");
});

test("the real config sends Groq's documented gpt-oss reasoning controls and a usable cap", async () => {
  const config = loadLlmConfig();
  const bodies = [];
  const replies = [FIXTURE, completion("openai/gpt-oss-120b", '{"ok": true}')];
  const llm = new LlmClient({
    config,
    ledger: new MemoryLedger({ budgets: {} }),
    baseUrl: "http://mock/v1",
    apiKey: "sk-test-secret",
    fetchImpl: async (_url, init) => {
      bodies.push(JSON.parse(init.body));
      const reply = replies[Math.min(bodies.length - 1, replies.length - 1)];
      return new Response(JSON.stringify(reply), { status: 200, headers: { "content-type": "application/json" } });
    }
  });

  const result = await llm.checkRole("judgeA");

  assert.equal(bodies[0].model, "openai/gpt-oss-120b");
  assert.equal(bodies[0].reasoning_effort, "low", "documented gpt-oss effort tier");
  assert.equal(bodies[0].reasoning_format, "hidden", "reasoning stays out of the answer");
  assert.equal(bodies[0].max_tokens, 1024, "the check no longer starves the model");
  assert.equal(result.ok, true, "a real answer parses");
  assert.equal(result.posts, 2, "the empty reply still got exactly one repair retry");
  assert.equal(result.debug.finishReason, "stop");
});

test("reasoning parameters never reach a model that does not document them", async () => {
  const { llm, bodies } = replay([completion("qwen/qwen3.8-27b", '{"ok": true}')], { modelParams: GPT_OSS });
  const result = await llm.checkRole("player");

  assert.equal(result.ok, true);
  assert.equal(bodies[0].model, "qwen/qwen3.8-27b");
  assert.ok(!("reasoning_effort" in bodies[0]), "qwen would reject a gpt-oss reasoning tier");
  assert.ok(!("reasoning_format" in bodies[0]));
});

test("the schema is not loosened: valid JSON of the wrong type still fails after the repair", async () => {
  const { llm } = replay([completion("openai/gpt-oss-20b", '{"ok": "true"}')], { modelParams: GPT_OSS });
  const result = await llm.checkRole("player");

  assert.equal(result.ok, false);
  assert.equal(result.error, "unparsable");
  assert.equal(result.posts, 2);
  assert.match(result.debug.errors.join(" "), /\$\.ok: expected boolean/);
});

test("every real role call carries the role's max_tokens and the model's reasoning controls", async () => {
  // The tuning lives in post(), which is the single network path, so the real
  // roles inherit it exactly like llm-check. This walks client.call() -- what
  // cycle.mjs uses -- for each role in the shipped config.
  const config = loadLlmConfig();
  const seen = [];
  const llm = new LlmClient({
    config,
    ledger: new MemoryLedger({ budgets: {} }),
    baseUrl: "http://mock/v1",
    apiKey: "sk-test-secret",
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body);
      seen.push(body);
      return new Response(JSON.stringify(completion(body.model, '{"ok": true}')), {
        status: 200,
        headers: { "content-type": "application/json" }
      });
    }
  });

  for (const [role, cfg] of Object.entries(config.roles)) {
    const before = seen.length;
    // A health check must never be starved again: every role gets a real cap.
    assert.ok((cfg.checkMaxTokens ?? 32) >= 1024, `${role} check cap is ${cfg.checkMaxTokens ?? 32}, expected 1024`);
    const result = await llm.call(role, { messages: [{ role: "user", content: "hi" }], schema: "echo" });
    if (!cfg.models.length) {
      assert.equal(seen.length, before, `${role} has no model, so it must not post`);
      assert.equal(result.ok, false);
      continue;
    }
    assert.equal(seen.length - before, 1, `${role} answers on the first post`);
    const body = seen[seen.length - 1];
    assert.equal(body.model, cfg.models[0], `${role} starts with its first model`);
    assert.equal(body.max_tokens, cfg.maxTokens, `${role} sends its own max_tokens`);
    assert.equal(body.temperature, cfg.temperature, `${role} sends its own temperature`);
    if (String(body.model).startsWith("openai/gpt-oss")) {
      assert.equal(body.reasoning_effort, "low", `${role}/${body.model} reasons at the lowest tier`);
      assert.equal(body.reasoning_format, "hidden");
    } else {
      assert.ok(!("reasoning_effort" in body), `${role}/${body.model} gets no reasoning tier`);
      assert.ok(!("reasoning_format" in body));
    }
  }
  assert.ok(seen.length >= 5, "every configured role with a model posted once");
});

test("a diagnostic never contains the API key or an Authorization header", async () => {
  const { llm } = replay([FIXTURE]);
  const result = await llm.checkRole("player");
  const printed = JSON.stringify(result.debug);
  assert.doesNotMatch(printed, /sk-test-secret/);
  assert.doesNotMatch(printed, /authorization/i);
});
