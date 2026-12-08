import assert from "node:assert/strict";
import { test } from "node:test";
import { loadGame } from "../../tools/prompts.mjs";
import { classify, disputeRow, leash } from "../../tools/machine/disputes.mjs";
import { judgeUnit } from "../../tools/machine/players.mjs";

const game = loadGame();
const prompt = game.prompts.find((p) => p.id === "animals");
const letterFor = (predicate) => {
  for (const letter of "ABCDEFGHIJKLMNOPQRSTUVWXYZ") {
    const data = prompt.letters[letter];
    const word = (data?.accepted || []).find(predicate);
    if (word) return { letter, word, data };
  }
  return null;
};

test("a plausibly misspelled answer is a matching-rule candidate, not a new term", () => {
  const found = letterFor((word) => word.length >= 6 && !word.includes(" "));
  assert.ok(found, "animals has a long single-word answer");
  const typo = `${found.word.slice(0, 2)}${found.word[3]}${found.word[2]}${found.word.slice(4)}`;
  const verdict = classify({ game, prompt, letter: found.letter, raw: typo, reason: "unknown" });
  assert.equal(verdict.route, "matching");
  assert.equal(verdict.variant, "spelling");
  assert.equal(verdict.suggestion, found.word);
});

test("a real word that is not in the list is a list candidate", () => {
  const verdict = classify({ game, prompt, letter: "A", raw: "accordion", reason: "unknown" });
  assert.equal(verdict.route, "list");
  assert.equal(verdict.variant, "candidate");
});

test("an answer for the wrong letter is junk, not a candidate", () => {
  const verdict = classify({ game, prompt, letter: "A", raw: "zebra", reason: "start" });
  assert.equal(verdict.route, "reject");
  assert.equal(verdict.variant, "wrong-letter");
});

test("an empty answer is rejected", () => {
  const verdict = classify({ game, prompt, letter: "A", raw: "", reason: "empty" });
  assert.equal(verdict.route, "reject");
  assert.equal(verdict.variant, "empty");
});

test("the leash matches the game's autocorrect distances", () => {
  assert.equal(leash(3), 1);
  assert.equal(leash(6), 2);
  assert.equal(leash(7), 3);
  assert.equal(leash(9), 3);
  assert.equal(leash(12), 4);
});

test("dispute rows carry provenance and dedupe to one normalised key", () => {
  const one = disputeRow({ game, prompt, letter: "A", raw: "  Antler ", reason: "unknown", personaId: "kid", runId: "r1" });
  const two = disputeRow({ game, prompt, letter: "A", raw: "antler", reason: "unknown", personaId: "brit", runId: "r2" });
  assert.equal(one.normalized, two.normalized);
  assert.deepEqual(one.personas, ["kid"]);
});

test("judging a unit uses the game's validation and drops repeats", () => {
  const accepted = prompt.letters.A.accepted[0];
  const judged = judgeUnit({
    game,
    prompt,
    data: { answers: { A: [accepted, accepted.toUpperCase(), "zebra"], Z: ["no such animal"] } }
  });
  const acceptedRows = judged.answers.filter((row) => row.ok);
  assert.equal(acceptedRows.length, 1, "the case variant is the same answer");
  assert.equal(judged.stats.duplicates, 1);
  assert.ok(judged.rejected.some((row) => row.reason === "start"), "wrong letter is rejected with the game's reason");
});
