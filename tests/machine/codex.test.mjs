/*
 * Phase B contract: the share grid and its count line, the "By a thread"
 * badge rule, the Methods Codex record (migration and corruption included) and
 * the version a history row carries. The browser half of LH7 (a real reload and
 * a corrupt localStorage value) lives in tools/verify.mjs.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { loadGame } from "../../tools/prompts.mjs";
import { ROOT } from "../../tools/machine/util.mjs";

const game = loadGame();
const html = readFileSync(resolve(ROOT, "atoz.html"), "utf8");
const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("");
const registryFile = JSON.parse(readFileSync(resolve(ROOT, "data", "loopholes.json"), "utf8"));

function blank() {
  return Object.fromEntries(LETTERS.map((L) => [L, { status: "empty", tier: 0 }]));
}

test("share: the five tiles map to the right states", () => {
  const letters = blank();
  letters.A = { status: "solved", tier: 0 };
  letters.B = { status: "solved", tier: 0.5 };
  letters.C = { status: "revealed", tier: 1 };
  letters.D = { status: "skipped", tier: 0 };
  letters.E = { status: "solved", tier: 0, loophole: { methodId: "james" } };
  letters.F = { status: "solved", tier: 0.5, loophole: { methodId: "giantShell" } };
  letters.G = { status: "solved", tier: 0, loophole: { methodId: "james" } };
  const emoji = game.resultEmoji(letters, ["D"]);
  // join() sidesteps the vm realm's own Array prototype.
  assert.equal(emoji.slice(0, 8).join(""), "🟩🟨🟥⬜🟧🟧🟧⬜");
  assert.equal(emoji.length, 26);
});

test("share: one count line, after the grid, only when there is one", () => {
  const letters = blank();
  letters.E = { status: "solved", tier: 0, loophole: { methodId: "james" } };
  letters.F = { status: "solved", tier: 0, loophole: { methodId: "james" } };
  letters.G = { status: "solved", tier: 0, loophole: { methodId: "james" } };
  const text = game.buildShareText({
    mode: "daily", dayNumber: 4, promptTitle: "Animals", cost: 1, timeMs: 61000,
    letters, freeSkipLetters: [], deepCuts: 0, challengeHref: null
  });
  const lines = text.split("\n");
  assert.equal(lines.filter((line) => line === "Loopholes: 3").length, 1);
  assert.equal(lines[lines.length - 1], "Loopholes: 3", "the count is the final line");
  assert.equal(text.includes("james"), false, "no method names");

  const none = game.buildShareText({
    mode: "practice", dayNumber: null, promptTitle: "Animals", cost: 0, timeMs: 61000,
    letters: blank(), freeSkipLetters: []
  });
  assert.equal(none.includes("Loopholes"), false);
});

test("share: no answer text or method name can leak", () => {
  const letters = blank();
  for (const [i, L] of ["E", "F", "G"].entries()) {
    letters[L] = { status: "solved", tier: 0, answer: ["james", "panda", "silver"][i], loophole: { methodId: "james" } };
  }
  const text = game.buildShareText({
    mode: "daily", dayNumber: 4, promptTitle: "Animals", cost: 1, timeMs: 61000,
    letters, freeSkipLetters: [], deepCuts: 2, challengeHref: "https://example.com/atoz.html"
  });
  for (const answer of ["james", "panda", "silver"]) assert.equal(text.toLowerCase().includes(answer), false);
  for (const method of game.loopholes.methods) {
    assert.equal(text.includes(method.displayName), false);
    assert.equal(text.includes(` ${method.id}`), false);
  }
});

test("badge: by a thread is cost <= 1 with three loophole letters", () => {
  assert.equal(game.byThread(1, 3), true);
  assert.equal(game.byThread(0.5, 3), true);
  assert.equal(game.byThread(0, 3), true);
  assert.equal(game.byThread(1.5, 3), false);
  assert.equal(game.byThread(1, 2), false);
  assert.equal(game.byThread(0, 0), false);
});

test("codex: a v0 list migrates into the versioned record", () => {
  const legacy = game.migrateCodex(["james", "giantShell"]);
  assert.equal(legacy.version, 1);
  assert.equal(legacy.methods.james.count, 1);
  assert.equal(legacy.methods.giantShell.count, 1);
  assert.equal(game.codexFoundCount(legacy, game.loopholes.methods), 2);
});

test("codex: first discovery is recorded once and survives a reload", () => {
  const first = game.discoverMethod(game.codexEmpty(), "james", 100);
  assert.equal(first.first, true);
  assert.equal(first.codex.methods.james.count, 1);
  assert.equal(first.codex.methods.james.firstAt, 100);
  // A reload is a JSON round trip through storage.
  const reloaded = game.migrateCodex(JSON.parse(JSON.stringify(first.codex)));
  const again = game.discoverMethod(reloaded, "james", 200);
  assert.equal(again.first, false);
  assert.equal(again.codex.methods.james.count, 2);
  assert.equal(again.codex.methods.james.firstAt, 100, "the first timestamp is not overwritten");
});

test("codex: corrupt or alien values never throw", () => {
  const junk = [null, undefined, 0, 42, "x", [], {}, { version: 99, methods: "nope" }, { methods: { james: null } }, { methods: [null, "james"] }];
  for (const value of junk) {
    const codex = game.migrateCodex(value);
    assert.equal(codex.version, 1);
    assert.equal(typeof codex.methods, "object");
  }
  assert.equal(game.migrateCodex("{not json").methods && Object.keys(game.migrateCodex("{not json").methods).length, 0);
});

test("history: every row carries the registry version and the loophole count", () => {
  const letters = blank();
  letters.E = { status: "solved", tier: 0, loophole: { methodId: "james" } };
  const entry = game.buildHistoryEntry(
    { cost: 1, timeMs: 1000, solved: 1, skipped: 0, bonusCount: 0, unaided: 1, unaidedTotal: 26, deepCuts: 0, clean: false },
    { dateKey: "2026-12-08", dayNumber: 7 }, "animals", letters
  );
  assert.equal(entry.loopholeVersion, game.loopholes.version);
  assert.equal(entry.loopholeVersion, registryFile.version);
  assert.equal(entry.loopholes, 1);
  assert.equal(entry.outcomes.length, 26);
  assert.equal(entry.clean, false);
});

test("practice: the Codex flag defaults to counting practice discoveries", () => {
  assert.equal(game.config.loopholes.practiceCountsTowardCodex, true);
  assert.equal(game.config.loopholes.stampInPractice, false);
});

test("runtime: the first discovery earns the stamp and later ones do not", () => {
  const accept = html.slice(html.indexOf("function acceptAnswer("), html.indexOf("function nextEditable("));
  assert.match(accept, /recordDiscovery\(unpatched\.methodId\)/);
  assert.match(accept, /showMethodStamp\(unpatched\.displayName\)/);
  assert.match(accept, /first && \(state\.mode !== "practice" \|\| CONFIG\.loopholes\.stampInPractice\)/);
});
