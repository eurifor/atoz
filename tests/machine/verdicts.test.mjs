import assert from "node:assert/strict";
import { test } from "node:test";
import { familyFor, judgeQuorum } from "../../tools/machine/verdicts.mjs";
import { isIgnoredModel, loadLlmConfig } from "../../tools/machine/llm.mjs";

const verdict = (judge, servedModel, value, confidence) => ({ judge, servedModel, verdict: value, confidence });

test("a served model id maps to a known family, an alias does not", () => {
  assert.equal(familyFor("openai/gpt-oss-120b"), "gpt-oss");
  assert.equal(familyFor("groq/openai/gpt-oss-20b"), "gpt-oss");
  assert.equal(familyFor("qwen/qwen3.8-27b"), "qwen");
  assert.equal(familyFor("auto"), null);
  assert.equal(familyFor("quality"), null);
  assert.equal(familyFor("meta-llama/llama-prompt-guard-2-86m"), null);
  assert.equal(familyFor("openai/gpt-oss-safeguard-20b"), null);
  assert.equal(familyFor(null), null);
});

test("both known families valid at the threshold is the only PASS", () => {
  const result = judgeQuorum([
    verdict("judgeA", "openai/gpt-oss-120b", "valid", 0.9),
    verdict("judgeB", "qwen/qwen3.8-27b", "valid", 0.85),
    verdict("judgeC", null, "unsure", 0)
  ]);
  assert.equal(result.status, "pass");
  assert.equal(result.quorum, 2);
  assert.deepEqual(result.families, ["gpt-oss", "qwen"]);
  const third = result.slots.find((slot) => slot.judge === "judgeC");
  assert.equal(third.counts, false);
  assert.equal(third.family, null);
});

test("an alias that hides its backend cannot fill a judge slot", () => {
  const result = judgeQuorum([
    verdict("judgeA", "openai/gpt-oss-120b", "valid", 0.9),
    verdict("judgeB", "auto", "valid", 0.95),
    verdict("judgeC", null, "unsure", 0)
  ]);
  assert.equal(result.status, "unverified");
  assert.equal(result.quorum, 1);
  assert.notEqual(result.status, "pass");
});

test("two judges on one family are still one vote", () => {
  const result = judgeQuorum([
    verdict("judgeA", "openai/gpt-oss-120b", "valid", 0.9),
    verdict("judgeB", "openai/gpt-oss-20b", "valid", 0.9)
  ]);
  assert.equal(result.quorum, 1);
  assert.equal(result.status, "unverified");
});

test("a confident invalid rejects the word", () => {
  const result = judgeQuorum([
    verdict("judgeA", "openai/gpt-oss-120b", "valid", 0.9),
    verdict("judgeB", "qwen/qwen3.8-27b", "invalid", 0.9)
  ]);
  assert.equal(result.status, "reject");
});

test("agreement below the confidence threshold stays unverified", () => {
  const result = judgeQuorum([
    verdict("judgeA", "openai/gpt-oss-120b", "valid", 0.9),
    verdict("judgeB", "qwen/qwen3.8-27b", "valid", 0.6)
  ]);
  assert.equal(result.status, "unverified");
  assert.match(result.reason, /threshold/);
});

test("an unfilled third slot is never PASS and is reported unverified", () => {
  const result = judgeQuorum([
    verdict("judgeA", "openai/gpt-oss-120b", "valid", 0.95),
    verdict("judgeB", "qwen/qwen3.8-27b", "valid", 0.95),
    verdict("judgeC", undefined, "unsure", 0)
  ]);
  assert.equal(result.status, "pass");
  assert.equal(result.slots.filter((slot) => slot.counts).length, 2);
  const third = result.slots.find((slot) => slot.judge === "judgeC");
  assert.equal(third.counts, false);
  assert.equal(third.family, null);
  assert.equal(third.servedModel, null);
});

test("config assigns only chat models and leaves judgeC empty and unverified", () => {
  const config = loadLlmConfig();
  assert.deepEqual(config.roles.judgeA.models, ["openai/gpt-oss-120b"]);
  assert.deepEqual(config.roles.judgeB.models, ["qwen/qwen3.8-27b"]);
  assert.deepEqual(config.roles.player.models, ["openai/gpt-oss-20b", "qwen/qwen3.8-27b"]);
  assert.deepEqual(config.roles.judgeC.models, []);
  assert.equal(config.roles.judgeC.status, "UNVERIFIED");
  for (const pattern of ["whisper-large-v3", "canopylabs/orpheus-v1", "meta-llama/llama-prompt-guard-2-86m", "openai/gpt-oss-safeguard-20b", "allam-2-7b"]) {
    assert.equal(isIgnoredModel(pattern.replace(/\*$/, "x"), config.ignore), true, pattern);
  }
  for (const role of Object.values(config.roles)) {
    for (const model of role.models) assert.equal(isIgnoredModel(model, config.ignore), false, model);
  }
});
