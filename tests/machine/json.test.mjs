import assert from "node:assert/strict";
import { test } from "node:test";
import { extractJson, parseAndValidate, validateValue } from "../../tools/machine/json.mjs";

test("strict JSON parses directly", () => {
  const result = extractJson('{"answers":{"A":["ant"]}}');
  assert.equal(result.ok, true);
  assert.equal(result.mode, "strict");
});

test("a fenced block is unwrapped", () => {
  const result = extractJson('Here you go:\n```json\n{"ok": true}\n```\nHope that helps.');
  assert.equal(result.ok, true);
  assert.deepEqual(result.data, { ok: true });
});

test("the outermost object is sliced out of prose", () => {
  const result = extractJson('Sure. The answers are {"answers":{"B":["bear"]}} as requested.');
  assert.equal(result.ok, true);
  assert.equal(result.mode, "sliced");
  assert.deepEqual(result.data.answers.B, ["bear"]);
});

test("non-JSON is reported, not thrown", () => {
  const result = extractJson("I would rather not answer in JSON.");
  assert.equal(result.ok, false);
  assert.equal(result.error, "not JSON");
});

test("schema validation rejects extra keys and wrong shapes", () => {
  const schema = {
    type: "object",
    required: ["answers"],
    properties: {
      answers: {
        type: "object",
        patternProperties: { "^[A-Z]$": { type: "array", items: { type: "string" }, maxItems: 2 } },
        additionalProperties: false
      }
    },
    additionalProperties: false
  };
  assert.deepEqual(validateValue({ answers: { A: ["ant"] } }, schema), []);
  const errors = validateValue({ answers: { A: ["ant", "ant", "ant"], a: ["ant"] }, extra: 1 }, schema);
  assert.ok(errors.some((e) => e.includes("more than 2 items")));
  assert.ok(errors.some((e) => e.includes("$.answers.a: not allowed")));
  assert.ok(errors.some((e) => e.includes("$.extra: not allowed")));
});

test("parseAndValidate needs both JSON and a matching schema", () => {
  const bad = parseAndValidate('{"answers":{"1":["ant"]}}', "answers");
  assert.equal(bad.ok, false);
  assert.ok(bad.errors[0].includes("$.answers.1"));
  const good = parseAndValidate('{"answers":{"A":["ant","antelope"]}}', "answers");
  assert.equal(good.ok, true);
});
