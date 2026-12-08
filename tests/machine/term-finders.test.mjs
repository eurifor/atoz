/*
 * Phase 4 term finders: the model discovers, the verifiers decide.
 *
 * These tests prove that a finder's suggestions land in the same queue players'
 * rejections use, that already-accepted and wrong-letter words never enter it,
 * and that one judge is never enough to accept a term.
 */
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { loadGame } from "../../tools/prompts.mjs";
import { loadLlmConfig, LlmClient } from "../../tools/machine/llm.mjs";
import { startMockServer } from "../../tools/machine/mock-server.mjs";
import { loadPersonas } from "../../tools/machine/players.mjs";
import { openStore, SqliteLedger } from "../../tools/machine/store.mjs";
import { findTerms } from "../../tools/machine/term-finders.mjs";
import { verifyDisputes } from "../../tools/machine/verifiers.mjs";
import { queueRows } from "../../tools/machine/review.mjs";
import { ROOT, LETTERS } from "../../tools/machine/util.mjs";

const config = loadLlmConfig();
const game = loadGame();
const animals = game.prompts.find((prompt) => prompt.id === "animals");

let counter = 0;
function freshStore() {
  counter += 1;
  const path = join(ROOT, "out", "tmp", `terms-${process.pid}-${counter}.db`);
  for (const suffix of ["", "-wal", "-shm"]) rmSync(`${path}${suffix}`, { force: true });
  return { store: openStore(path), path };
}
function cleanup(store, path) {
  store.close();
  for (const suffix of ["", "-wal", "-shm"]) rmSync(`${path}${suffix}`, { force: true });
}

/** A termFinder that answers from `reply({ letters, category })`. */
function termsClient(reply) {
  const calls = [];
  return {
    config,
    calls,
    async call(role, { messages, schema }) {
      const text = messages.map((message) => message.content).join("\n");
      const head = text.match(/\[atoz job=terms role=termFinder category=(\S+) letters=([A-Z,]+)\]/);
      const letters = head ? head[2].split(",") : [];
      calls.push({ role, schema, letters });
      return { ok: true, role, model: "qwen/qwen3.8-27b", data: { terms: reply({ letters, category: head?.[1] }) } };
    }
  };
}

const judge = (rule) => ({
  config,
  async call(role, { messages }) {
    const text = messages.map((message) => message.content).join("\n");
    const items = [...text.matchAll(/\[(d\d+)\]\s+([A-Z])\s+"([^"]*)"/g)].map(([, id, letter, term]) => ({ id, letter, term }));
    return {
      ok: true,
      role,
      model: config.roles[role].models[0],
      data: { verdicts: items.map((item) => ({ id: item.id, ...rule({ role, item }) })) }
    };
  }
});

test("only genuinely missing, correctly-lettered words become candidates", async () => {
  const { store, path } = freshStore();
  try {
    const acceptedA = animals.letters.A.accepted[0];
    const client = termsClient(({ letters }) => {
      assert.deepEqual(letters, ["A", "B"]);
      return {
        A: [acceptedA, "azzcandidate", "zzwrongletter"],
        B: ["bzzcandidate"],
        Z: ["zznotrequested"]
      };
    });

    const summary = await findTerms({
      client,
      store,
      game,
      prompts: game.prompts,
      config,
      categories: ["animals"],
      letters: ["A", "B"]
    });

    assert.equal(summary.batches, 1);
    assert.equal(summary.returned, 4, "only items for requested letters are counted as returns");
    assert.equal(summary.alreadyAccepted, 1, "a listed answer is not a discovery");
    assert.equal(summary.wrongLetter, 1);
    assert.equal(summary.invalid, 1, "a letter that was not asked for is ignored");
    assert.equal(summary.candidates, 2);

    const queued = store.pendingDisputes({ limit: 10 });
    assert.deepEqual(queued.map((row) => row.normalized).sort(), ["azzcandidate", "bzzcandidate"]);
    assert.ok(queued.every((row) => row.route === "list"));
    assert.ok(queued.every((row) => row.personas.includes("termFinder")));
    assert.equal(store.proposals({ limit: 10 }).length, 0, "a finder never creates a proposal by itself");
  } finally {
    cleanup(store, path);
  }
});

test("candidates are asked about once, even across runs", async () => {
  const { store, path } = freshStore();
  try {
    const client = termsClient(() => ({ A: ["azzcandidate"] }));
    const first = await findTerms({ client, store, game, prompts: game.prompts, config, categories: ["animals"], letters: ["A"] });
    const second = await findTerms({ client, store, game, prompts: game.prompts, config, categories: ["animals"], letters: ["A"] });
    assert.equal(first.candidates, 1);
    assert.equal(second.candidates, 0);
    assert.equal(second.duplicates, 1);
    assert.equal(store.pendingDisputes({ limit: 10 }).length, 1);
  } finally {
    cleanup(store, path);
  }
});

test("letters are batched, not sent as one 26-letter request", async () => {
  const { store, path } = freshStore();
  try {
    const client = termsClient(({ letters }) => ({ [letters[0]]: [`${letters[0].toLowerCase()}zzbatch`] }));
    const summary = await findTerms({
      client,
      store,
      game,
      prompts: game.prompts,
      config,
      categories: ["animals"],
      letters: LETTERS,
      lettersPerBatch: 8
    });
    assert.equal(summary.batches, 4);
    assert.deepEqual(client.calls.map((call) => call.letters.length), [8, 8, 8, 2]);
  } finally {
    cleanup(store, path);
  }
});

test("one judge agreeing is not enough: a found term stays in review", async () => {
  const { store, path } = freshStore();
  try {
    const finder = termsClient(() => ({ A: ["azzcandidate"] }));
    await findTerms({ client: finder, store, game, prompts: game.prompts, config, categories: ["animals"], letters: ["A"] });

    const summary = await verifyDisputes({
      client: judge(({ role }) =>
        role === "judgeA"
          ? { verdict: "valid", confidence: 0.95, reason: "a real thing" }
          : { verdict: "unsure", confidence: 0.4, reason: "not sure" }
      ),
      store,
      prompts: game.prompts,
      config
    });

    assert.equal(summary.outcomes.pass, 0);
    assert.equal(summary.outcomes.unverified, 1);
    const [proposal] = store.proposals({ status: "pending" });
    assert.equal(proposal.action, "review");
    assert.equal(proposal.provenance.quorum.status, "unverified");
  } finally {
    cleanup(store, path);
  }
});

test("a category's free-skip letters are never asked about", async () => {
  const { store, path } = freshStore();
  try {
    const withSkips = game.prompts.find((prompt) => (prompt.freeSkipLetters || []).length);
    const skip = withSkips.freeSkipLetters[0];
    const client = termsClient(({ letters }) => {
      assert.ok(!letters.includes(skip), `${skip} is a free skip and must not be requested`);
      return { [letters[0]]: [`${letters[0].toLowerCase()}zzskip`] };
    });

    const summary = await findTerms({
      client,
      store,
      game,
      prompts: game.prompts,
      config,
      categories: [withSkips.id],
      letters: [skip, "A"]
    });

    assert.equal(summary.freeSkipsSkipped, 1);
    assert.deepEqual(client.calls.map((call) => call.letters), [["A"]]);
    assert.equal(summary.candidates, 1);

    // Only free skips requested: no request is made at all.
    const none = termsClient(() => ({}));
    const empty = await findTerms({
      client: none,
      store,
      game,
      prompts: game.prompts,
      config,
      categories: [withSkips.id],
      letters: withSkips.freeSkipLetters
    });
    assert.equal(none.calls.length, 0);
    assert.equal(empty.freeSkipsSkipped, withSkips.freeSkipLetters.length);
  } finally {
    cleanup(store, path);
  }
});

test("finder candidates are recorded as termFinder, not as player rejections", async () => {
  const { store, path } = freshStore();
  try {
    await findTerms({
      client: termsClient(() => ({ A: ["azzcandidate"] })),
      store,
      game,
      prompts: game.prompts,
      config,
      categories: ["animals"],
      letters: ["A"]
    });

    const [candidate] = store.pendingDisputes({ limit: 5 });
    assert.equal(candidate.source, "termFinder");
    assert.equal(candidate.count, 0, "nobody typed it, so it is not a rejection count");

    // A real player rejection still records itself as one.
    store.createRun({ run_id: "source-run", kind: "dry", seed: 1, categories: ["animals"], personas: ["kid"] });
    store.planUnits("source-run", [{ persona_id: "kid", category_id: "animals" }]);
    store.commitUnit("source-run", {
      persona_id: "kid",
      category_id: "animals",
      model: "mock",
      answers: [],
      disputes: [
        {
          category_id: "animals",
          letter: "B",
          normalized: "bzzplayer",
          display: "bzzplayer",
          reason: "candidate",
          route: "list",
          personas: ["kid"],
          run_ids: ["source-run"]
        }
      ]
    });
    const player = store.pendingDisputes({ limit: 5 }).find((row) => row.normalized === "bzzplayer");
    assert.equal(player.source, "player");
    assert.equal(player.count, 1);

    // And the queue shows where it came from.
    await verifyDisputes({
      client: judge(({ role }) =>
        role === "judgeA"
          ? { verdict: "valid", confidence: 0.9, reason: "plausible" }
          : { verdict: "valid", confidence: 0.9, reason: "plausible" }
      ),
      store,
      prompts: game.prompts,
      config
    });
    const proposals = store.proposals({ status: "pending" });
    const finderProposal = proposals.find((row) => row.term === "azzcandidate");
    assert.equal(finderProposal.provenance.source, "termFinder");
    assert.equal(proposals.find((row) => row.term === "bzzplayer").provenance.source, "player");

    const rows = queueRows(store);
    assert.equal(rows.find((row) => row.term === "azzcandidate").source, "termFinder");
    assert.equal(rows.find((row) => row.term === "azzcandidate").seen, null, "not shown as player rejections");
    assert.equal(rows.find((row) => row.term === "bzzplayer").seen, 1);
  } finally {
    cleanup(store, path);
  }
});

test("an older database gains the source column and its finder rows are backfilled", () => {
  const path = join(ROOT, "out", "tmp", `legacy-${process.pid}.db`);
  for (const suffix of ["", "-wal", "-shm"]) rmSync(`${path}${suffix}`, { force: true });
  const legacy = new DatabaseSync(path);
  legacy.exec(`CREATE TABLE disputes (
    id INTEGER PRIMARY KEY AUTOINCREMENT, category_id TEXT NOT NULL, letter TEXT NOT NULL,
    normalized TEXT NOT NULL, display TEXT NOT NULL, reason TEXT, suggestion TEXT,
    route TEXT NOT NULL DEFAULT 'pending', count INTEGER NOT NULL DEFAULT 1,
    personas TEXT NOT NULL DEFAULT '[]', run_ids TEXT NOT NULL DEFAULT '[]',
    first_seen TEXT NOT NULL, last_seen TEXT NOT NULL, UNIQUE (category_id, letter, normalized))`);
  const stamp = new Date(0).toISOString();
  const insert = legacy.prepare(
    "INSERT INTO disputes (category_id, letter, normalized, display, reason, route, first_seen, last_seen) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
  );
  insert.run("animals", "A", "azzold", "azzold", "term-finder: not on the accepted list", "list", stamp, stamp);
  insert.run("animals", "B", "bzzold", "bzzold", "candidate", "list", stamp, stamp);
  legacy.close();

  const store = openStore(path);
  try {
    const rows = store.db.prepare("SELECT normalized, source FROM disputes ORDER BY normalized").all().map((row) => ({ ...row }));
    assert.deepEqual(rows, [
      { normalized: "azzold", source: "termFinder" },
      { normalized: "bzzold", source: "player" }
    ]);
  } finally {
    cleanup(store, path);
  }
});

test("the mock endpoint drives the whole finder → verifier path offline", async () => {
  const { store, path } = freshStore();
  const server = await startMockServer({ prompts: game.prompts, personas: loadPersonas() });
  try {
    const client = new LlmClient({
      config,
      ledger: new SqliteLedger(store, { budgets: {} }),
      baseUrl: server.url,
      apiKey: "mock",
      keySource: "mock"
    });

    const found = await findTerms({
      client,
      store,
      game,
      prompts: game.prompts,
      config,
      categories: ["animals"],
      letters: ["A", "B", "C"]
    });
    assert.ok(found.candidates > 0, "the mock finder suggests missing words");
    assert.equal(found.failed, 0);

    const verified = await verifyDisputes({ client, store, prompts: game.prompts, config });
    assert.equal(verified.disputes, found.candidates);
    assert.equal(verified.requests, 2, "one request per judge family");
    assert.ok(store.proposals({ status: "pending" }).length >= 1);
    assert.equal(store.proposals({ status: "approved" }).length, 0);
  } finally {
    await server.close();
    cleanup(store, path);
  }
});
