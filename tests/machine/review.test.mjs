/*
 * Phase 2 review side: the queue a person reads, the decisions they make, and a
 * report that is safe to open. Nothing here can approve a proposal on its own.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { auditSample, decideMany, queueRows, renderReport } from "../../tools/machine/review.mjs";
import { openStore } from "../../tools/machine/store.mjs";
import { ROOT } from "../../tools/machine/util.mjs";

let counter = 0;
function freshStore() {
  counter += 1;
  const path = join(ROOT, "out", "tmp", `review-${process.pid}-${counter}.db`);
  for (const suffix of ["", "-wal", "-shm"]) rmSync(`${path}${suffix}`, { force: true });
  return { store: openStore(path), path };
}

function cleanup(store, path) {
  store.close();
  for (const suffix of ["", "-wal", "-shm"]) rmSync(`${path}${suffix}`, { force: true });
}

function seed(store) {
  store.insertProposal({
    kind: "add-term",
    category_id: "animals",
    letter: "C",
    term: "cobblestone",
    action: "accept",
    provenance: {
      category: "Animals",
      display: "cobblestone",
      count: 4,
      personas: ["kid", "brit"],
      dispute_reason: "candidate",
      quorum: { status: "pass", reason: "2 known families agree", families: ["gpt-oss", "qwen"] },
      judges: [
        { model: "openai/gpt-oss-120b", verdict: "valid", confidence: 0.9, reason: "a real thing" },
        { model: "qwen/qwen3.8-27b", verdict: "valid", confidence: 0.86, reason: "recognisable" }
      ],
      evidence: { found: false, source: "none", detail: "no evidence source configured" }
    }
  });
  store.insertProposal({
    kind: "add-negative",
    category_id: "foods",
    letter: "K",
    term: "<script>alert(1)</script>",
    action: "add",
    provenance: {
      category: "Foods",
      display: "<script>alert(1)</script>",
      quorum: { status: "reject", reason: "a counted judge confidently says invalid", families: ["gpt-oss"] },
      judges: [{ model: "openai/gpt-oss-120b", verdict: "invalid", confidence: 0.97, reason: "not food" }],
      evidence: { found: false, source: "none", detail: "no evidence source configured" }
    }
  });
  store.insertProposal({
    kind: "add-term",
    category_id: "countries",
    letter: "Q",
    term: "quaintland",
    action: "review",
    provenance: {
      category: "Countries",
      display: "quaintland",
      quorum: { status: "unverified", reason: "a counted judge is unsure", families: ["gpt-oss", "qwen"] },
      judges: [],
      evidence: { found: false, source: "none", detail: "no evidence source configured" }
    }
  });
}

test("the queue exposes what a person needs to decide", () => {
  const { store, path } = freshStore();
  try {
    seed(store);
    const rows = queueRows(store);
    assert.equal(rows.length, 3);
    const cobble = rows.find((row) => row.term === "cobblestone");
    assert.equal(cobble.category, "Animals");
    assert.equal(cobble.quorum, "pass");
    assert.equal(cobble.families, "gpt-oss+qwen");
    assert.match(cobble.votes, /valid 0\.90 openai\/gpt-oss-120b/);
    assert.equal(cobble.evidence, "no evidence");
    assert.equal(cobble.count, 4);

    const filtered = queueRows(store, { kind: "add-negative" });
    assert.equal(filtered.length, 1);
    assert.equal(filtered[0].quorum, "reject");
  } finally {
    cleanup(store, path);
  }
});

test("proposals written before the source field are still labelled by their origin", () => {
  const { store, path } = freshStore();
  try {
    store.insertProposal({
      kind: "add-term",
      category_id: "animals",
      letter: "A",
      term: "accordion",
      action: "review",
      provenance: { category: "Animals", display: "accordion", dispute_reason: "term-finder: not on the accepted list", count: 0 }
    });
    store.insertProposal({
      kind: "add-term",
      category_id: "animals",
      letter: "B",
      term: "banjo",
      action: "accept",
      provenance: { category: "Animals", display: "banjo", dispute_reason: "candidate", count: 2 }
    });
    const rows = queueRows(store);
    const finder = rows.find((row) => row.term === "accordion");
    assert.equal(finder.source, "termFinder");
    assert.equal(finder.seen, null, "a finder guess is not a player rejection count");
    const player = rows.find((row) => row.term === "banjo");
    assert.equal(player.source, "player");
    assert.equal(player.seen, 2);
  } finally {
    cleanup(store, path);
  }
});

test("decisions are explicit, recorded, and reject unknown ids", () => {
  const { store, path } = freshStore();
  try {
    seed(store);
    const rows = queueRows(store);
    const result = decideMany(store, [rows[0].id, 9999], "approved", { by: "tester" });
    assert.equal(result.decided.length, 1);
    assert.deepEqual(result.missing, [9999]);

    const row = store.proposalById(rows[0].id);
    assert.equal(row.status, "approved");
    assert.equal(row.decided_by, "tester");
    assert.ok(row.decided_at, "a decision is timestamped");
    assert.equal(store.proposals({ status: "pending" }).length, 2, "the others are untouched");
    assert.equal(store.proposalStats().byStatus.approved, 1);
  } finally {
    cleanup(store, path);
  }
});

test("the audit sample is deterministic, bounded and part of the queue", () => {
  const rows = Array.from({ length: 90 }, (_, index) => ({ id: index + 1 }));
  const first = auditSample(rows, 30).map((row) => row.id);
  const second = auditSample(rows, 30).map((row) => row.id);
  assert.deepEqual(first, second, "the same queue gives the same forced sample");
  assert.equal(first.length, 30);
  assert.equal(new Set(first).size, 30, "no duplicates");
  assert.equal(auditSample(rows, 500).length, 90, "never more than the queue");
  assert.deepEqual(auditSample(rows, 0), []);
});

test("the report is static, escapes model output and marks the audit sample", () => {
  const { store, path } = freshStore();
  try {
    seed(store);
    const rows = queueRows(store);
    const audit = auditSample(rows, 1, "fixed");
    const html = renderReport({ rows, audit, stats: store.proposalStats(), generatedAt: "2026-01-01T00:00:00.000Z" });

    assert.match(html, /^<!doctype html>/);
    assert.ok(!/<script>/.test(html), "proposal text is escaped, never executed");
    assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
    assert.match(html, /class="audit"/);
    assert.match(html, /forced random audit sample \(1\)/);
    assert.ok(!/http(s)?:\/\//.test(html), "no external assets, so it opens offline");
  } finally {
    cleanup(store, path);
  }
});

test("the review CLI lists and decides through the real database", () => {
  const { store, path } = freshStore();
  try {
    seed(store);
    const run = (args) =>
      execFileSync(process.execPath, [join(ROOT, "tools/review.mjs"), `--db=${path}`, "--json", ...args], {
        cwd: ROOT,
        encoding: "utf8"
      });

    const listed = JSON.parse(run([]));
    assert.equal(listed.queue.length, 3);
    assert.equal(listed.audit.length, 3, "every pending row can be audited");

    const target = listed.queue.find((row) => row.action === "accept");
    const decided = JSON.parse(run([`--approve=${target.id}`, "--by=cli-test"]));
    assert.equal(decided.decisions[0].decided.length, 1);
    assert.equal(decided.queue.length, 2, "the approved row left the pending queue");

    const stored = JSON.parse(run(["--status=approved"]));
    assert.equal(stored.queue.length, 1);
    assert.equal(stored.queue[0].id, target.id);
  } finally {
    cleanup(store, path);
  }
});
