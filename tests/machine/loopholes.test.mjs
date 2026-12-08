/*
 * Unpatched methods (loophole layer) — the Phase A contract.
 *
 * Every enabled method gets at least ten positive and ten negative examples
 * through the real engine extracted from atoz.html, not a reimplementation.
 * A positive must be an answer core rejects and this method accepts; a negative
 * must produce no verdict at all. Caps, the off switch and the order of the
 * answer pipeline are covered at the end.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { loadGame } from "../../tools/prompts.mjs";
import { ROOT } from "../../tools/machine/util.mjs";

const game = loadGame();
const html = readFileSync(resolve(ROOT, "atoz.html"), "utf8");
const registryFile = JSON.parse(readFileSync(resolve(ROOT, "data", "loopholes.json"), "utf8"));
const prompt = (id) => game.prompts.find((entry) => entry.id === id);

// [category, letter, answer]
const CASES = {
  james: {
    positive: [
      ["screen", "J", "james"], ["screen", "J", "john"], ["screen", "J", "jane"],
      ["screen", "J", "jessica"], ["screen", "J", "jacob"], ["screen", "J", "jennifer"],
      ["screen", "J", "joshua"], ["screen", "J", "julia"], ["screen", "J", "jack"],
      ["screen", "J", "jasper"], ["screen", "J", "james bond"], ["screen", "J", "JAMES"]
    ],
    negative: [
      ["screen", "J", "jameson"], ["screen", "J", "jamesy"], ["screen", "J", "jamess"],
      ["screen", "J", "alice"], ["screen", "S", "james"], ["foods", "J", "james"],
      ["animals", "J", "james"], ["screen", "J", "james bond forever now"],
      ["screen", "J", "florbnak"], ["screen", "J", "j2"], ["screen", "J", "sarah"]
    ]
  },
  regionalAdjective: {
    positive: [
      ["foods", "C", "chinese cabbage"], ["foods", "F", "french bread"], ["foods", "I", "indian curry"],
      ["foods", "M", "mexican corn"], ["foods", "I", "italian ice cream"], ["foods", "T", "thai curry"],
      ["foods", "G", "greek yogurt"], ["foods", "S", "spanish rice"],
      ["animals", "A", "african elephant"], ["animals", "A", "american bison"],
      ["animals", "A", "australian kangaroo"]
    ],
    negative: [
      ["foods", "C", "chinese florbnak"], ["foods", "C", "chinese"], ["foods", "C", "chinese 42"],
      ["foods", "K", "chinese cabbage"], ["countries", "C", "chinese cabbage"],
      ["foods", "C", "banana bread"], ["foods", "C", "chinese tractor"],
      ["foods", "C", "chinesecabbage"], ["foods", "C", "chinese the"],
      ["foods", "C", "chinese cabbage extra"]
    ]
  },
  newPlace: {
    positive: [
      ["countries", "N", "new guinea"], ["countries", "L", "lake chad"], ["countries", "M", "mount lebanon"],
      ["countries", "S", "saint tropez"], ["countries", "S", "st tropez"], ["countries", "N", "new delhi"],
      ["countries", "L", "lake victoria"], ["countries", "M", "mount everest"],
      ["countries", "F", "fort worth"], ["countries", "N", "new york"]
    ],
    negative: [
      ["countries", "N", "new banana"], ["countries", "N", "new"], ["countries", "N", "new florbnak"],
      ["countries", "B", "new guinea"], ["foods", "N", "new guinea"], ["countries", "S", "saint florbnak"],
      ["countries", "N", "new 42"], ["countries", "M", "moon base"],
      ["countries", "F", "fort florbnak"], ["countries", "L", "lake florbnak"]
    ]
  },
  giantShell: {
    positive: [
      ["animals", "G", "giant panda"], ["animals", "G", "giant squid"], ["animals", "G", "great ape"],
      ["animals", "G", "giant otter"], ["animals", "C", "common dolphin"], ["animals", "L", "lesser panda"],
      ["animals", "P", "pygmy hippo"], ["animals", "A", "arctic fox"], ["animals", "B", "baby elephant"],
      ["animals", "L", "little owl"]
    ],
    negative: [
      ["animals", "G", "giant florbnak"], ["animals", "G", "giant"], ["animals", "G", "giant tractor"],
      ["animals", "G", "giant bicycle"], ["animals", "P", "giant panda"], ["foods", "G", "giant panda"],
      ["animals", "G", "huge panda"], ["animals", "G", "giantpanda"], ["animals", "G", "giant 42"],
      ["animals", "G", "giant panda extra"]
    ]
  },
  seaShell: {
    positive: [
      ["animals", "S", "sea lion"], ["animals", "S", "sea eagle"], ["animals", "O", "ocean sunfish"],
      ["sealife", "M", "marine turtle"], ["sealife", "S", "sea turtle"], ["animals", "S", "sea snake"],
      ["animals", "S", "sea otter"], ["animals", "S", "sea trout"],
      ["animals", "S", "saltwater crocodile"], ["animals", "D", "deep sea angler"]
    ],
    negative: [
      ["animals", "S", "sea florbnak"], ["animals", "S", "sea"], ["animals", "S", "sea tractor"],
      ["animals", "M", "sea lion"], ["foods", "S", "sea lion"], ["animals", "S", "ocean bicycle"],
      ["animals", "S", "sealion"], ["animals", "S", "sea 42"], ["animals", "S", "sea lion extra"],
      ["animals", "O", "ocean"]
    ]
  },
  honorific: {
    positive: [
      ["screen", "D", "dr james"], ["screen", "D", "dr smith"], ["screen", "M", "mr jones"],
      ["screen", "M", "mrs smith"], ["screen", "C", "captain james"], ["screen", "C", "captain smith"],
      ["screen", "P", "professor james"], ["screen", "P", "professor smith"],
      ["screen", "M", "mr brown"], ["screen", "M", "mrs jones"]
    ],
    negative: [
      ["screen", "D", "dr florbnak"], ["screen", "D", "dr"], ["screen", "D", "doctor james"],
      ["screen", "D", "dr 42"], ["screen", "J", "dr james"], ["foods", "D", "dr james"],
      ["screen", "M", "mister jones"], ["screen", "P", "professor"],
      ["screen", "C", "captain florbnak"], ["screen", "D", "dr the"]
    ]
  },
  theArticle: {
    positive: [
      ["screen", "T", "the matrix"], ["screen", "T", "the joker"], ["screen", "T", "the office"],
      ["screen", "T", "the wire"], ["screen", "T", "the simpsons"], ["literature", "T", "the beloved"],
      ["literature", "T", "the iliad"], ["literature", "T", "the inferno"],
      ["literature", "T", "the hamlet"], ["literature", "T", "the dracula"]
    ],
    negative: [
      ["screen", "T", "the florbnak"], ["screen", "T", "the"], ["screen", "T", "the zebra"],
      ["screen", "M", "the matrix"], ["foods", "T", "the matrix"], ["screen", "T", "the matrix reloaded"],
      ["screen", "T", "a matrix"], ["screen", "T", "matrix"], ["screen", "T", "the 42"],
      ["screen", "T", "the the"]
    ]
  }
};

const attempt = (category, letter, text) => game.tryLoophole(prompt(category), letter, text, game.loopholeCtx());

for (const [methodId, examples] of Object.entries(CASES)) {
  test(`${methodId}: at least ten positives and ten negatives`, () => {
    assert.ok(examples.positive.length >= 10, `${methodId} has ${examples.positive.length} positives`);
    assert.ok(examples.negative.length >= 10, `${methodId} has ${examples.negative.length} negatives`);
  });

  test(`${methodId}: positives are core rejections this method accepts`, () => {
    for (const [category, letter, text] of examples.positive) {
      assert.equal(game.validateAnswer(prompt(category), letter, text).ok, false, `${text} must not be a core answer`);
      const hit = attempt(category, letter, text);
      assert.ok(hit, `${category}/${letter} "${text}" should be accepted`);
      assert.equal(hit.methodId, methodId, `${category}/${letter} "${text}" came from ${hit.methodId}`);
      assert.equal(hit.via, "loophole");
      assert.ok(hit.confidence > 0 && hit.confidence <= 1, "confidence is a probability");
    }
  });

  test(`${methodId}: negatives produce no verdict`, () => {
    for (const [category, letter, text] of examples.negative) {
      assert.equal(attempt(category, letter, text), null, `${category}/${letter} "${text}" must be rejected`);
    }
  });
}

test("registry: the data file and the embedded copy are identical", () => {
  assert.deepEqual(JSON.parse(JSON.stringify(game.loopholes)), registryFile);
});

test("registry: every enabled method is documented and parameterised", () => {
  const types = new Set(["namePattern", "prefixShell", "suffixShell", "article", "honorific", "fuzzy", "umbrella", "latin", "brandGeneric"]);
  const ids = new Set();
  for (const method of game.loopholes.methods) {
    assert.ok(method.id && !ids.has(method.id), `id ${method.id} is unique`);
    ids.add(method.id);
    assert.ok(method.displayName && method.codexHint, `${method.id} has player copy`);
    assert.ok(method.codexDescription, `${method.id} has a Codex description`);
    assert.ok(types.has(method.type), `${method.id} type ${method.type}`);
    assert.ok(method.params && typeof method.params === "object", `${method.id} params`);
    assert.ok(Number(method.costDelta) >= 0, `${method.id} costDelta`);
    assert.ok(Number(method.maxPerRun) >= 0, `${method.id} maxPerRun`);
    assert.ok(["enabled", "disabled"].includes(method.status), `${method.id} status`);
    for (const family of method.families || []) {
      assert.ok(Array.isArray(game.loopholes.families[family]), `${method.id} family ${family} exists`);
    }
  }
  assert.match(game.loopholes.version, /^lh-\d+$/);
});

test("core first: the layer is inert when switched off", () => {
  const cfg = game.config.loopholes;
  const before = cfg.enabled;
  try {
    cfg.enabled = false;
    for (const examples of Object.values(CASES)) {
      for (const [category, letter, text] of examples.positive) {
        assert.equal(attempt(category, letter, text), null, `${text} must be silent while off`);
      }
    }
    // Core is untouched by the switch.
    assert.equal(game.validateAnswer(prompt("animals"), "G", "goat").ok, true);
  } finally {
    cfg.enabled = before;
  }
  assert.equal(cfg.enabled, true);
});

test("caps: per-method and per-run, and every refusal looks like a pattern miss", () => {
  const ctx = game.loopholeCtx();
  const james = (text) => game.tryLoophole(prompt("screen"), "J", text, ctx);
  assert.equal(james("james").methodId, "james");
  game.noteLoopholeUse(ctx, "james");
  assert.equal(james("john").methodId, "james");
  game.noteLoopholeUse(ctx, "james");
  // Third use of the same method in one run: the answer is simply not a match.
  assert.equal(james("jane"), null);
  assert.equal(JSON.stringify(james("jane")), "null", "a capped refusal carries no reason");

  // Per-run cap, reached with different methods.
  const run = game.loopholeCtx();
  const steps = [
    [["screen", "J", "james"], "james"],
    [["screen", "D", "dr james"], "honorific"],
    [["animals", "G", "giant panda"], "giantShell"],
    [["animals", "S", "sea lion"], "seaShell"],
    [["foods", "C", "chinese cabbage"], "regionalAdjective"],
    [["countries", "N", "new guinea"], "newPlace"]
  ];
  for (const [[category, letter, text], methodId] of steps) {
    const hit = game.tryLoophole(prompt(category), letter, text, run);
    assert.equal(hit && hit.methodId, methodId, `${text} should work before the run cap`);
    game.noteLoopholeUse(run, methodId);
  }
  assert.equal(run.total, 6);
  assert.equal(game.tryLoophole(prompt("animals"), "G", "giant otter", run), null, "the seventh use is refused");
  assert.equal(game.tryLoophole(prompt("animals"), "G", "giant tractor", run), null, "so is a genuine miss");
});

test("pipeline order: core, then unpatched methods, then autocorrect", () => {
  const start = html.indexOf("function submitAnswer()");
  const end = html.indexOf("function acceptAnswer(", start);
  assert.ok(start > 0 && end > start, "submitAnswer is in the page");
  const body = html.slice(start, end);
  const core = body.indexOf("validateAnswer(");
  const loophole = body.indexOf("tryLoophole(");
  const auto = body.indexOf("autocorrectAnswer(");
  assert.ok(core > 0 && loophole > core && auto > loophole, `order was ${core}/${loophole}/${auto}`);
});

test("the name beats the autocorrect: james is a character, not jaws", () => {
  // The page must try the layer before snapping a near-spelling, or every
  // five-letter name would be "corrected" into whatever answer sits two edits
  // away. This is the runtime order, asserted on the source above; here it is
  // the engine's part of the bargain.
  const hit = attempt("screen", "J", "james");
  assert.equal(hit && hit.methodId, "james");
  assert.equal(game.autocorrectAnswer(prompt("screen"), "J", "james") !== null, true, "autocorrect really would snap james otherwise");
});
