/*
 * Phase 4 category creators: a generated category must survive the skill's gates
 * before it is even a proposal, and a passing one is only ever "needs-review".
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { loadGame } from "../../tools/prompts.mjs";
import { LlmClient, loadLlmConfig } from "../../tools/machine/llm.mjs";
import { startMockServer } from "../../tools/machine/mock-server.mjs";
import { loadPersonas } from "../../tools/machine/players.mjs";
import { openStore, SqliteLedger } from "../../tools/machine/store.mjs";
import { buildRelease, loadReleaseConfig } from "../../tools/machine/release.mjs";
import { createCategories, evaluateCategory, loadCreatorGates } from "../../tools/machine/creators.mjs";
import { LETTERS, ROOT } from "../../tools/machine/util.mjs";

const config = loadLlmConfig();
const game = loadGame();
const creatorConfig = JSON.parse(readFileSync(join(ROOT, "config/creator.json"), "utf8"));
const gates = loadCreatorGates(creatorConfig);

let counter = 0;
function freshStore() {
  counter += 1;
  const path = join(ROOT, "out", "tmp", `creators-${process.pid}-${counter}.db`);
  for (const suffix of ["", "-wal", "-shm"]) rmSync(`${path}${suffix}`, { force: true });
  return { store: openStore(path), path };
}
function cleanup(store, path, draftDir = null) {
  store.close();
  for (const suffix of ["", "-wal", "-shm"]) rmSync(`${path}${suffix}`, { force: true });
  if (draftDir) rmSync(join(ROOT, draftDir), { recursive: true, force: true });
}

/** A category that should pass: 25 playable letters, one justified free skip. */
function cleanCategory({ id = "test-topic", skip = { Q: "no fair answer" }, drop = [] } = {}) {
  const letters = {};
  for (const letter of LETTERS) {
    if (drop.includes(letter) || letter in skip) continue;
    letters[letter] = { accepted: [`${letter.toLowerCase()}term`, `${letter.toLowerCase()}other`] };
  }
  return {
    id,
    title: "Test topic",
    subtitle: "A category used only by this test suite.",
    freeSkipLetters: Object.keys(skip),
    freeSkipReasons: skip,
    letters
  };
}

const IDEA = { id: "test-topic", title: "Test topic", subtitle: "A category used only by this test suite.", why: "It has an answer for almost every letter." };

function creatorClient(category) {
  const calls = [];
  return {
    config,
    calls,
    async call(role, { messages, schema }) {
      calls.push({ role, schema });
      if (schema === "ideas") return { ok: true, role, model: "openai/gpt-oss-120b", data: { ideas: [IDEA] } };
      assert.match(messages.map((message) => message.content).join("\n"), /\[atoz job=category role=creator/);
      return { ok: true, role, model: "openai/gpt-oss-120b", data: category };
    }
  };
}

const evaluate = (category, extra = {}) => evaluateCategory({ category, game, prompts: game.prompts, gates, blockedTerms: [], ...extra });
const gate = (result, id) => result.gates.find((row) => row.id === id);

test("a category that passes every gate becomes a needs-review proposal, never more", async () => {
  const { store, path } = freshStore();
  const draftDir = `out/tmp/drafts-${process.pid}-${counter}`;
  try {
    const summary = await createCategories({
      client: creatorClient(cleanCategory()),
      store,
      game,
      prompts: game.prompts,
      config: { ...config, creator: creatorConfig },
      count: 1,
      draftDir
    });

    assert.equal(summary.ideas, 1);
    assert.equal(summary.generated, 1);
    assert.equal(summary.passed, 1, `failing gates: ${JSON.stringify(summary)}`);
    assert.equal(summary.rejected, 0);

    const [proposal] = store.proposals({ status: "pending", kind: "new-category" });
    assert.equal(proposal.category_id, "test-topic");
    assert.equal(proposal.action, "review");
    assert.equal(proposal.provenance.status, "needs-review");
    assert.equal(proposal.provenance.difficulty.stars, 1);
    assert.ok(proposal.provenance.gates.every((row) => row.status === "PASS"));

    const draftPath = join(ROOT, draftDir, "test-topic.json");
    assert.ok(existsSync(draftPath), "the candidate is written for a human to read");
    const draft = JSON.parse(readFileSync(draftPath, "utf8"));
    assert.equal(draft.status, "needs-review");
    assert.equal(draft.gateSource, gates.source);

    // Approved for review purposes, a new category still cannot enter a release:
    // releases carry term/negative changes to shipped categories only.
    store.decideProposal(proposal.id, { status: "approved", by: "tester" });
    const release = buildRelease({ store, game, config: { ...loadReleaseConfig(), releasesDir: `out/tmp/releases-${process.pid}-${counter}` }, publish: true });
    assert.equal(release.status, "empty");
  } finally {
    cleanup(store, path, draftDir);
    rmSync(join(ROOT, `out/tmp/releases-${process.pid}-${counter}`), { recursive: true, force: true });
  }
});

test("too few playable letters fails playability", () => {
  const result = evaluate(cleanCategory({ drop: ["F", "G", "H", "I", "J"] }));
  assert.equal(result.passed, false);
  assert.equal(gate(result, "G2").status, "FAIL");
  assert.equal(result.playableLetters, 20);
});

test("a free skip carrying answers, or missing its reason, fails data integrity", () => {
  const withAnswer = cleanCategory();
  withAnswer.letters.Q = { accepted: ["qterm"] };
  const leaky = evaluate(withAnswer);
  assert.equal(gate(leaky, "G1").status, "FAIL");
  assert.match(gate(leaky, "G1").detail, /free skip carries/);

  const noReason = cleanCategory({ skip: { Q: "" } });
  const unreasoned = evaluate(noReason);
  assert.equal(gate(unreasoned, "G1").status, "FAIL");
  assert.match(gate(unreasoned, "G1").detail, /without a reason/);
});

test("a copy of a shipped category fails the overlap gate", () => {
  const animals = game.prompts.find((prompt) => prompt.id === "animals");
  const copy = {
    id: "animals-copy",
    title: "Animals again",
    subtitle: "The same answers under a new label, which is the point of G3.",
    freeSkipLetters: animals.freeSkipLetters || [],
    freeSkipReasons: Object.fromEntries((animals.freeSkipLetters || []).map((letter) => [letter, "test"])),
    letters: animals.letters
  };
  const result = evaluate(copy);
  assert.equal(gate(result, "G3").status, "FAIL");
  assert.equal(gate(result, "G3").value, "1.000");
});

test("accepting other categories' answers fails the negatives gate", () => {
  const everything = { id: "everything", title: "Everything", subtitle: "Accepts anything, so it must fail G4.", freeSkipLetters: [], freeSkipReasons: {}, letters: {} };
  for (const letter of LETTERS) {
    const accepted = new Set();
    for (const prompt of game.prompts) {
      for (const word of prompt.letters?.[letter]?.accepted || []) accepted.add(String(word).toLowerCase());
    }
    if (accepted.size) everything.letters[letter] = { accepted: [...accepted] };
  }
  const result = evaluate(everything);
  assert.equal(gate(result, "G4").status, "FAIL");
  assert.ok(Number(gate(result, "G4").value) < 99);
});

test("the sensitivity screen catches a blocked term", () => {
  const result = evaluate(cleanCategory(), { blockedTerms: ["aterm"] });
  assert.equal(gate(result, "G5").status, "FAIL");
  assert.match(gate(result, "G5").detail, /blocked/);
});

test("the mock endpoint produces a passing category offline", async () => {
  const { store, path } = freshStore();
  const draftDir = `out/tmp/drafts-mock-${process.pid}-${counter}`;
  const server = await startMockServer({ prompts: game.prompts, personas: loadPersonas() });
  try {
    const client = new LlmClient({
      config,
      ledger: new SqliteLedger(store, { budgets: {} }),
      baseUrl: server.url,
      apiKey: "mock",
      keySource: "mock"
    });
    const summary = await createCategories({
      client,
      store,
      game,
      prompts: game.prompts,
      config: { ...config, creator: creatorConfig },
      count: 1,
      draftDir
    });

    assert.equal(summary.generated, 1);
    assert.equal(summary.passed, 1, JSON.stringify(summary.drafts));
    const draft = JSON.parse(readFileSync(join(ROOT, draftDir, "building-parts.json"), "utf8"));
    assert.equal(draft.status, "needs-review");
    assert.ok(draft.gates.every((row) => row.status === "PASS"));
    assert.equal(store.proposals({ status: "pending", kind: "new-category" }).length, 1);
  } finally {
    await server.close();
    cleanup(store, path, draftDir);
  }
});
