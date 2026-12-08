import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { loadGame } from "../../tools/prompts.mjs";
import { runCycle } from "../../tools/machine/cycle.mjs";
import { openStore, splitFor } from "../../tools/machine/store.mjs";

const game = loadGame();
const promptById = new Map(game.prompts.map((p) => [p.id, p]));
let counter = 0;
const dbPath = () => `out/tmp/machine-tests/cycle-${process.pid}-${counter++}.db`;

function inspect(path, runId) {
  const store = openStore(path);
  const answers = store.db.prepare("SELECT persona_id, category_id, letter, raw, normalized, ok FROM answers WHERE run_id = ?").all(runId);
  const run = store.getRun(runId);
  store.close();
  return { answers, run };
}

test("a dry run validates every answer with the live game function and commits whole units", async () => {
  const db = dbPath();
  const summary = await runCycle({
    mock: true,
    seed: 11,
    categories: ["animals"],
    personas: ["kid", "brit"],
    runId: "t-full",
    dbPath: db,
    logPath: "out/tmp/machine-tests/t-full.jsonl"
  });

  assert.equal(summary.status, "done");
  assert.deepEqual(summary.units, { planned: 2, done: 2, failed: 0, pending: 0 });
  assert.ok(summary.answers.total > 0);
  assert.ok(summary.answers.accepted > 0);
  assert.equal(summary.answers.total, summary.answers.accepted + summary.answers.rejected);
  assert.equal(summary.split, splitFor("t-full"));

  const { answers } = inspect(db, "t-full");
  for (const answer of answers.filter((row) => row.ok === 1)) {
    const verdict = game.validateAnswer(promptById.get("animals"), answer.letter, answer.raw);
    assert.equal(verdict.ok, true, `${answer.letter}/${answer.raw} should still validate`);
  }
});

test("two runs with the same seed produce byte-identical logs", async () => {
  const options = { mock: true, seed: 4, categories: ["animals", "foods"], personas: ["kid", "student"], dbPath: dbPath() };
  await runCycle({ ...options, runId: "t-det-a", logPath: "out/tmp/machine-tests/t-det-a.jsonl" });
  await runCycle({ ...options, runId: "t-det-b", logPath: "out/tmp/machine-tests/t-det-b.jsonl" });
  const a = readFileSync("out/tmp/machine-tests/t-det-a.jsonl", "utf8");
  const b = readFileSync("out/tmp/machine-tests/t-det-b.jsonl", "utf8");
  assert.equal(a, b);
  assert.equal(a.trim().split("\n").length, 6, "4 units + start + end");
});

test("a simulated crash loses nothing and the rerun finishes the same answers", async () => {
  const db = dbPath();
  const crashed = await runCycle({
    mock: true,
    seed: 21,
    categories: ["animals"],
    personas: ["kid", "brit", "student"],
    runId: "t-crash",
    dbPath: db,
    logPath: "out/tmp/machine-tests/t-crash.jsonl",
    crashAfter: 1
  });
  assert.equal(crashed.status, "running");
  assert.equal(crashed.units.done, 1);
  assert.equal(crashed.units.pending, 2);

  const resumed = await runCycle({
    mock: true,
    resume: "t-crash",
    dbPath: db,
    logPath: "out/tmp/machine-tests/t-crash-resumed.jsonl"
  });
  assert.equal(resumed.status, "done");
  assert.deepEqual(resumed.units, { planned: 3, done: 3, failed: 0, pending: 0 });

  // Same seed and units: a run that never crashed produces the same answers.
  const straight = await runCycle({
    mock: true,
    seed: 21,
    categories: ["animals"],
    personas: ["kid", "brit", "student"],
    runId: "t-straight",
    dbPath: db,
    logPath: "out/tmp/machine-tests/t-straight.jsonl"
  });
  assert.equal(resumed.answers.total, straight.answers.total);

  const { answers } = inspect(db, "t-crash");
  const unique = new Set(answers.map((row) => `${row.persona_id}|${row.category_id}|${row.letter}|${row.normalized}`));
  assert.equal(unique.size, answers.length, "resume did not re-commit a unit's answers");
});

test("a spent budget stops the cycle cleanly with the rest still pending", async () => {
  const db = dbPath();
  const summary = await runCycle({
    mock: true,
    seed: 31,
    categories: ["animals"],
    personas: ["kid", "brit", "student", "commuter"],
    runId: "t-budget",
    dbPath: db,
    logPath: "out/tmp/machine-tests/t-budget.jsonl",
    budgets: { player: 2 }
  });
  assert.equal(summary.status, "stopped");
  assert.equal(summary.units.done, 2);
  assert.equal(summary.units.pending, 2);
  assert.equal(summary.answers.total > 0, true);
});
