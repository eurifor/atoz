import assert from "node:assert/strict";
import { test } from "node:test";
import { openStore, splitFor } from "../../tools/machine/store.mjs";

let counter = 0;
const freshStore = () => openStore(`out/tmp/machine-tests/store-${process.pid}-${counter++}.db`);

test("TRAIN/TEST is 70/30 and stable per run id", () => {
  assert.equal(splitFor("run-a"), splitFor("run-a"));
  let train = 0;
  const total = 4000;
  for (let i = 0; i < total; i += 1) if (splitFor(`run-${i}`) === "TRAIN") train += 1;
  const share = train / total;
  assert.ok(share > 0.65 && share < 0.75, `TRAIN share ${share}`);
});

test("a unit commits its answers and disputes together", () => {
  const store = freshStore();
  store.createRun({ run_id: "s1", kind: "dry", seed: 1, categories: ["animals"], personas: ["kid"] });
  store.planUnits("s1", [{ persona_id: "kid", category_id: "animals" }]);
  assert.deepEqual(store.unitCounts("s1"), { pending: 1 });

  store.commitUnit("s1", {
    persona_id: "kid",
    category_id: "animals",
    model: "mock/good",
    answers: [{ letter: "A", raw: "ant", normalized: "ant", ok: true, reason: null }],
    disputes: [
      {
        category_id: "animals",
        letter: "A",
        normalized: "annt",
        display: "annt",
        reason: "spelling",
        route: "matching",
        suggestion: "ant",
        personas: ["kid"],
        run_ids: ["s1"]
      }
    ]
  });

  assert.deepEqual(store.unitCounts("s1"), { done: 1 });
  assert.equal(store.totalAnswers("s1"), 1);
  assert.equal(store.disputes()[0].count, 1);
  assert.equal(store.disputes()[0].suggestion, "ant");
  store.close();
});

test("a failed insert rolls the whole unit back", () => {
  const store = freshStore();
  store.createRun({ run_id: "s2", kind: "dry", seed: 1, categories: ["animals"], personas: ["kid"] });
  store.planUnits("s2", [{ persona_id: "kid", category_id: "animals" }]);
  assert.throws(() =>
    store.commitUnit("s2", {
      persona_id: "kid",
      category_id: "animals",
      model: "mock/good",
      answers: [{ letter: "A", raw: null, normalized: "", ok: false, reason: "empty" }],
      disputes: []
    })
  );
  assert.deepEqual(store.unitCounts("s2"), { pending: 1 }, "the unit is still pending");
  assert.equal(store.totalAnswers("s2"), 0, "no partial answers survived");
  store.close();
});

test("the same rejection is one dispute with a count, personas merged", () => {
  const store = freshStore();
  store.createRun({ run_id: "s3", kind: "dry", seed: 1, categories: ["animals"], personas: ["kid", "brit"] });
  store.planUnits("s3", [
    { persona_id: "kid", category_id: "animals" },
    { persona_id: "brit", category_id: "animals" }
  ]);
  const row = (persona) => ({
    category_id: "animals",
    letter: "A",
    normalized: "annte",
    display: "annte",
    reason: "typo",
    route: "matching",
    personas: [persona],
    run_ids: ["s3"]
  });
  for (const persona of ["kid", "brit"]) {
    store.commitUnit("s3", { persona_id: persona, category_id: "animals", model: "mock/good", answers: [], disputes: [row(persona)] });
  }
  const disputes = store.disputes();
  assert.equal(disputes.length, 1);
  assert.equal(disputes[0].count, 2);
  assert.deepEqual(disputes[0].personas, ["kid", "brit"]);
  store.close();
});

test("failed units become pending again on resume", () => {
  const store = freshStore();
  store.createRun({ run_id: "s4", kind: "dry", seed: 1, categories: ["animals"], personas: ["kid"] });
  store.planUnits("s4", [{ persona_id: "kid", category_id: "animals" }]);
  store.failUnit("s4", "kid", "animals", "mock/dead");
  assert.deepEqual(store.unitCounts("s4"), { failed: 1 });
  assert.equal(store.resetFailedUnits("s4"), 1);
  assert.deepEqual(store.unitCounts("s4"), { pending: 1 });
  store.close();
});
