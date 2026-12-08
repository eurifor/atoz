/*
 * Phase 2 acceptance: scripted judges must produce exactly the expected
 * accept / reject / queue outcomes, through the real verifier, the real quorum
 * and the real store — with no network.
 */
import assert from "node:assert/strict";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { loadGame } from "../../tools/prompts.mjs";
import { loadLlmConfig } from "../../tools/machine/llm.mjs";
import { openStore } from "../../tools/machine/store.mjs";
import { createEvidence, noEvidence } from "../../tools/machine/evidence.mjs";
import { chunk, judgeRoles, verifyDisputes } from "../../tools/machine/verifiers.mjs";
import { parseAndValidate } from "../../tools/machine/json.mjs";
import { ROOT } from "../../tools/machine/util.mjs";

const config = loadLlmConfig();
const game = loadGame();
const CATEGORY = "animals";

let counter = 0;
function freshStore() {
  counter += 1;
  const path = join(ROOT, "out", "tmp", `verifiers-${process.pid}-${counter}.db`);
  rmSync(path, { force: true });
  rmSync(`${path}-wal`, { force: true });
  rmSync(`${path}-shm`, { force: true });
  return { store: openStore(path), path };
}

function cleanup(store, path) {
  store.close();
  for (const suffix of ["", "-wal", "-shm"]) rmSync(`${path}${suffix}`, { force: true });
}

function seedDisputes(store, rows, { runId = `verify-${counter}`, category = CATEGORY } = {}) {
  store.createRun({ run_id: runId, kind: "dry", seed: 1, categories: [category], personas: ["kid"] });
  store.planUnits(runId, [{ persona_id: "kid", category_id: category }]);
  store.commitUnit(runId, {
    persona_id: "kid",
    category_id: category,
    model: "mock",
    answers: [],
    disputes: rows.map((row) => ({
      category_id: category,
      letter: row.letter || "C",
      normalized: row.term,
      display: row.display || row.term,
      reason: row.reason || "candidate",
      route: row.route || "list",
      personas: ["kid"],
      run_ids: [runId]
    }))
  });
}

/**
 * A judge that reads the batch out of the prompt and applies `rule`, so the test
 * proves the prompt actually carries the ids and words the verifier needs.
 */
function scriptedClient({ rule, fail = [], cfg = config }) {
  const calls = [];
  return {
    config: cfg,
    calls,
    async call(role, { messages, schema }) {
      const text = messages.map((message) => message.content).join("\n");
      const items = [...text.matchAll(/\[(d\d+)\]\s+([A-Z])\s+"([^"]*)"/g)].map(([, id, letter, term]) => ({ id, letter, term }));
      calls.push({ role, schema, items: items.length });
      if (fail.includes(role)) return { ok: false, error: "unparsable", role };
      return {
        ok: true,
        role,
        model: cfg.roles[role].models[0],
        data: { verdicts: items.map((item) => ({ id: item.id, ...rule({ role, item }) })) }
      };
    }
  };
}

const always = (verdict, confidence) => () => ({ verdict, confidence, reason: `${verdict} because the test says so` });

test("two known families agreeing writes one pending accept proposal with full provenance", async () => {
  const { store, path } = freshStore();
  try {
    seedDisputes(store, [{ term: "cobblestone" }]);
    const client = scriptedClient({ rule: always("valid", 0.9) });
    const summary = await verifyDisputes({ client, store, prompts: game.prompts, config, evidence: createEvidence([noEvidence]) });

    assert.equal(summary.disputes, 1);
    assert.equal(summary.outcomes.pass, 1);
    assert.equal(summary.proposals.byAction.accept, 1);

    const [proposal] = store.proposals({ status: "pending" });
    assert.equal(proposal.kind, "add-term");
    assert.equal(proposal.action, "accept");
    assert.equal(proposal.term, "cobblestone");
    assert.equal(proposal.status, "pending", "nothing is auto-approved");
    assert.equal(proposal.provenance.quorum.status, "pass");
    assert.deepEqual(proposal.provenance.quorum.families.sort(), ["gpt-oss", "qwen"]);
    assert.equal(proposal.provenance.judges.length, 2);
    assert.ok(proposal.provenance.judges.every((judge) => judge.model && judge.verdict === "valid"));
    assert.equal(proposal.provenance.evidence.found, false);
    assert.deepEqual(proposal.provenance.personas, ["kid"]);
    assert.equal(proposal.provenance.run_ids.length, 1);
  } finally {
    cleanup(store, path);
  }
});

test("one confident invalid rejects the term and files it as a future negative", async () => {
  const { store, path } = freshStore();
  try {
    seedDisputes(store, [{ term: "granite" }]);
    const rule = ({ role }) => (role === "judgeA"
      ? { verdict: "invalid", confidence: 0.95, reason: "a rock, not an animal" }
      : { verdict: "valid", confidence: 0.9, reason: "the test disagrees" });
    const summary = await verifyDisputes({ client: scriptedClient({ rule }), store, prompts: game.prompts, config });

    assert.equal(summary.outcomes.reject, 1);
    const [proposal] = store.proposals({ status: "pending" });
    assert.equal(proposal.kind, "add-negative");
    assert.equal(proposal.action, "add");
    assert.equal(proposal.provenance.quorum.status, "reject");
  } finally {
    cleanup(store, path);
  }
});

test("valid plus unsure is neither accepted nor rejected: it goes to the human queue", async () => {
  const { store, path } = freshStore();
  try {
    seedDisputes(store, [{ term: "hedgerow" }]);
    const rule = ({ role }) => (role === "judgeA"
      ? { verdict: "valid", confidence: 0.9, reason: "a real thing" }
      : { verdict: "unsure", confidence: 0.45, reason: "borderline" });
    const summary = await verifyDisputes({ client: scriptedClient({ rule }), store, prompts: game.prompts, config });

    assert.equal(summary.outcomes.unverified, 1);
    const [proposal] = store.proposals({ status: "pending" });
    assert.equal(proposal.kind, "add-term");
    assert.equal(proposal.action, "review");
    assert.equal(proposal.provenance.quorum.status, "unverified");
  } finally {
    cleanup(store, path);
  }
});

test("a failing judge cannot carry a quorum alone, and the run still finishes", async () => {
  const { store, path } = freshStore();
  try {
    seedDisputes(store, [{ term: "lantern" }]);
    const summary = await verifyDisputes({
      client: scriptedClient({ rule: always("valid", 0.9), fail: ["judgeB"] }),
      store,
      prompts: game.prompts,
      config
    });

    assert.equal(summary.judges.judgeB.failed, 1);
    assert.equal(summary.judges.judgeA.ok, 1);
    assert.equal(summary.outcomes.pass, 0, "one family is not a quorum");
    assert.equal(summary.outcomes.unverified, 1);
    assert.equal(store.proposals({ status: "pending" })[0].action, "review");
  } finally {
    cleanup(store, path);
  }
});

test("verdicts are cached per served model: a second pass asks nothing twice", async () => {
  const { store, path } = freshStore();
  try {
    seedDisputes(store, [{ term: "mandolin" }]);
    const client = scriptedClient({ rule: always("valid", 0.9) });
    await verifyDisputes({ client, store, prompts: game.prompts, config });
    const firstCalls = client.calls.length;

    const second = await verifyDisputes({ client, store, prompts: game.prompts, config });
    assert.equal(second.disputes, 0, "a cell with a proposal is never judged again");
    assert.equal(client.calls.length, firstCalls, "no extra requests");
    assert.equal(store.verdictsFor(CATEGORY, "C", "mandolin").length, 2, "one verdict per family");
    assert.equal(store.proposals({ status: "pending" }).length, 1);
  } finally {
    cleanup(store, path);
  }
});

test("batching respects judgeBatchSize", async () => {
  const { store, path } = freshStore();
  try {
    const rows = Array.from({ length: 45 }, (_, index) => ({ term: `word${String.fromCharCode(97 + (index % 26))}x${index}` }));
    seedDisputes(store, rows);
    const client = scriptedClient({ rule: always("valid", 0.9) });
    const summary = await verifyDisputes({ client, store, prompts: game.prompts, config, batchSize: 30 });

    assert.equal(summary.disputes, 45);
    assert.equal(summary.batches, 2);
    const perRole = client.calls.filter((call) => call.role === "judgeA");
    assert.equal(perRole.length, 2);
    assert.deepEqual(perRole.map((call) => call.items).sort((a, b) => a - b), [15, 30]);
    assert.equal(chunk([1, 2, 3, 4, 5], 2).length, 3);
  } finally {
    cleanup(store, path);
  }
});

test("judgeC has no model, so it is never called and its slot stays empty", async () => {
  const { store, path } = freshStore();
  try {
    const roles = judgeRoles(config);
    assert.deepEqual(roles, ["judgeA", "judgeB"]);
    seedDisputes(store, [{ term: "piccolo" }]);
    const client = scriptedClient({ rule: always("valid", 0.9) });
    await verifyDisputes({ client, store, prompts: game.prompts, config });
    assert.ok(!client.calls.some((call) => call.role === "judgeC"));
    assert.equal(store.proposals({ status: "pending" })[0].provenance.quorum.required, 2);
  } finally {
    cleanup(store, path);
  }
});

test("requireEvidence can hold a quorum-approved term back for review", async () => {
  const strict = { ...config, verification: { ...config.verification, requireEvidence: true } };
  const funded = {
    describe: () => "test evidence",
    lookup: async () => ({ found: true, source: "test", detail: "listed under animals" })
  };
  for (const [evidence, expected] of [
    [createEvidence([noEvidence]), "review"],
    [createEvidence([funded]), "accept"]
  ]) {
    const { store, path } = freshStore();
    try {
      seedDisputes(store, [{ term: "zither" }]);
      await verifyDisputes({ client: scriptedClient({ rule: always("valid", 0.9), cfg: strict }), store, prompts: game.prompts, config: strict, evidence });
      assert.equal(store.proposals({ status: "pending" })[0].action, expected);
    } finally {
      cleanup(store, path);
    }
  }
});

test("only list disputes are judged; wording variants and junk are not", async () => {
  const { store, path } = freshStore();
  try {
    seedDisputes(store, [
      { term: "banjo", route: "list" },
      { term: "banjos", route: "matching" },
      { term: "!!!", route: "reject" }
    ]);
    const summary = await verifyDisputes({ client: scriptedClient({ rule: always("valid", 0.9) }), store, prompts: game.prompts, config });
    assert.equal(summary.disputes, 1);
    assert.equal(store.proposals({ status: "pending" }).length, 1);
  } finally {
    cleanup(store, path);
  }
});

test("the verdicts schema stays strict", () => {
  const good = parseAndValidate('{"verdicts":[{"id":"d1","verdict":"valid","confidence":0.9,"reason":"ok"}]}', "verdicts");
  assert.equal(good.ok, true);

  const tooConfident = parseAndValidate('{"verdicts":[{"id":"d1","verdict":"valid","confidence":1.5,"reason":"ok"}]}', "verdicts");
  assert.equal(tooConfident.ok, false);
  assert.match(tooConfident.errors.join(" "), /confidence|above 1/);

  const noReason = parseAndValidate('{"verdicts":[{"id":"d1","verdict":"valid","confidence":0.9}]}', "verdicts");
  assert.equal(noReason.ok, false);
  assert.match(noReason.errors.join(" "), /reason: required/);

  const badEnum = parseAndValidate('{"verdicts":[{"id":"d1","verdict":"maybe","confidence":0.9,"reason":"ok"}]}', "verdicts");
  assert.equal(badEnum.ok, false);
});

test("a missing evidence file is no evidence, not a crash", async () => {
  const { createJsonEvidence } = await import("../../tools/machine/evidence.mjs");
  const evidence = createJsonEvidence("out/tmp/definitely-not-here.json");
  const result = await evidence.lookup({ category: CATEGORY, term: "cobblestone" });
  assert.equal(result.found, false);
  assert.equal(existsSync(join(ROOT, "out/tmp/definitely-not-here.json")), false);
});
