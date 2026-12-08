/*
 * Phase 3 acceptance: only approved proposals become a release, the gates run
 * against the game's own validator, publishing is refused when a gate fails, and
 * a deliberately bad proposal is what makes it fail.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { loadGame } from "../../tools/prompts.mjs";
import { buildRelease, currentPointer, loadReleaseConfig, rollbackTo } from "../../tools/machine/release.mjs";
import { openStore } from "../../tools/machine/store.mjs";
import { ROOT } from "../../tools/machine/util.mjs";

const game = loadGame();

let counter = 0;
function sandbox() {
  counter += 1;
  const base = join(ROOT, "out", "tmp", `release-${process.pid}-${counter}`);
  for (const suffix of ["", "-wal", "-shm"]) rmSync(`${base}.db${suffix}`, { force: true });
  const store = openStore(`${base}.db`);
  const config = { ...loadReleaseConfig(), releasesDir: join("out", "tmp", `release-${process.pid}-${counter}`) };
  return {
    store,
    config,
    dir: join(ROOT, config.releasesDir),
    cleanup() {
      store.close();
      for (const suffix of ["", "-wal", "-shm"]) rmSync(`${base}.db${suffix}`, { force: true });
      rmSync(join(ROOT, config.releasesDir), { recursive: true, force: true });
    }
  };
}

/** Insert a proposal, then approve it as a human would. */
function approve(store, { kind = "add-term", action = "accept", category = "animals", letter = "C", term, quorum = "pass", evidence = false }) {
  store.insertProposal({
    kind,
    category_id: category,
    letter,
    term,
    action,
    provenance: {
      category,
      display: term,
      count: 2,
      personas: ["kid"],
      quorum: { status: quorum, reason: "test", families: quorum === "pass" ? ["gpt-oss", "qwen"] : [] },
      judges: [],
      evidence: { found: evidence, source: evidence ? "test" : "none", detail: evidence ? "listed" : "no evidence" }
    }
  });
  const row = store
    .proposals({ status: "pending", limit: 10000 })
    .find((item) => item.kind === kind && item.category_id === category && item.letter === letter && item.term === term);
  assert.ok(row, `proposal ${kind} ${term} was inserted`);
  store.decideProposal(row.id, { status: "approved", by: "tester" });
  return row.id;
}

test("approved additions publish with a manifest, changelog and current pointer", () => {
  const box = sandbox();
  try {
    approve(box.store, { term: "cobblestone", letter: "C" });
    const result = buildRelease({ store: box.store, game, config: box.config, publish: true });

    assert.equal(result.status, "published");
    assert.equal(result.counts.additions, 1);
    const manifest = JSON.parse(readFileSync(join(result.dir, "manifest.json"), "utf8"));
    assert.equal(manifest.status, "published");
    assert.equal(manifest.base, null);
    assert.ok(manifest.gates.every((gate) => gate.status === "PASS" || gate.status === "n/a"));
    assert.equal(manifest.metrics.heldOutRecall, 100);
    assert.equal(manifest.metrics.falseAcceptRate, 0);
    assert.equal(manifest.metrics.auditPrecision, 100);
    assert.equal(manifest.audit.length, 1);
    assert.ok(existsSync(join(result.dir, "additions.json")));
    assert.ok(existsSync(join(result.dir, "categories/animals.json")));
    assert.ok(existsSync(join(result.dir, "audit.json")));
    assert.ok(existsSync(join(result.dir, "changelog.md")));

    const changelog = readFileSync(join(result.dir, "changelog.md"), "utf8");
    assert.match(changelog, /cobblestone/);
    assert.match(changelog, /\| FA False accepts/);
    assert.match(changelog, /status \*\*published\*\*/);

    const pointer = currentPointer(box.config);
    assert.equal(pointer.version, result.version);
    assert.equal(box.store.latestPublishedRelease().version, result.version);
  } finally {
    box.cleanup();
  }
});

test("a deliberately bad proposal — a term on the fixed negatives list — is refused", () => {
  const box = sandbox();
  try {
    approve(box.store, { term: "cobblestone", letter: "C" });
    const good = buildRelease({ store: box.store, game, config: box.config, publish: true });
    assert.equal(good.status, "published");
    const before = currentPointer(box.config);

    approve(box.store, { term: "bicycle", letter: "B" }); // animals/B, and a fixed negative
    const bad = buildRelease({ store: box.store, game, config: box.config, publish: true });

    assert.equal(bad.status, "rejected");
    const fa = bad.gates.find((gate) => gate.id === "FA");
    assert.equal(fa.status, "FAIL");
    assert.match(fa.detail, /1\/30/);
    const manifest = JSON.parse(readFileSync(join(bad.dir, "manifest.json"), "utf8"));
    assert.equal(manifest.status, "rejected");
    assert.deepEqual(currentPointer(box.config), before, "the published pointer did not move");
  } finally {
    box.cleanup();
  }
});

test("an approved term with no quorum or evidence fails the audit gate", () => {
  const box = sandbox();
  try {
    approve(box.store, { term: "quernstone", letter: "Q", quorum: "unverified", evidence: false });
    const result = buildRelease({ store: box.store, game, config: box.config, publish: true });
    assert.equal(result.status, "rejected");
    const audit = result.gates.find((gate) => gate.id === "AUD");
    assert.equal(audit.status, "FAIL");
    assert.equal(audit.value, "0.0");
    assert.equal(currentPointer(box.config), null);
  } finally {
    box.cleanup();
  }
});

test("the per-category addition cap is enforced", () => {
  const box = sandbox();
  try {
    const count = box.config.maxAdditionsPerCategory + 1;
    for (let index = 0; index < count; index += 1) {
      const letter = String.fromCharCode(65 + (index % 26));
      approve(box.store, { term: `${letter.toLowerCase()}zy${index}`, letter });
    }
    const result = buildRelease({ store: box.store, game, config: box.config, publish: true });
    assert.equal(result.status, "rejected");
    const cap = result.gates.find((gate) => gate.id === "CAP");
    assert.equal(cap.status, "FAIL");
    assert.match(cap.value, new RegExp(`^${count} / ${count}$`));
  } finally {
    box.cleanup();
  }
});

test("only approved proposals are consumed", () => {
  const box = sandbox();
  try {
    box.store.insertProposal({
      kind: "add-term",
      category_id: "animals",
      letter: "C",
      term: "cobblestone",
      action: "accept",
      status: "pending",
      provenance: { quorum: { status: "pass" } }
    });
    const result = buildRelease({ store: box.store, game, config: box.config, publish: true });
    assert.equal(result.status, "empty");
    assert.equal(box.store.releases().length, 0);
  } finally {
    box.cleanup();
  }
});

test("rollback points at an earlier published release and keeps the newer one", () => {
  const box = sandbox();
  try {
    approve(box.store, { term: "cobblestone", letter: "C" });
    const first = buildRelease({ store: box.store, game, config: box.config, publish: true });
    approve(box.store, { term: "granite", letter: "G" });
    const second = buildRelease({ store: box.store, game, config: box.config, publish: true });

    assert.equal(first.status, "published");
    assert.equal(second.status, "published");
    assert.equal(second.base, first.version);
    assert.equal(currentPointer(box.config).version, second.version);

    const rolled = rollbackTo({ store: box.store, config: box.config, version: first.version, by: "tester" });
    assert.equal(rolled.ok, true);
    assert.equal(rolled.from, second.version);
    assert.equal(currentPointer(box.config).version, first.version);

    const releases = box.store.releases();
    assert.equal(releases.length, 2, "both releases are kept for later rollback");
    assert.ok(releases.every((row) => row.status === "published"));
    const history = readFileSync(join(box.dir, "history.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
    assert.deepEqual(history.map((row) => row.event), ["publish", "publish", "rollback"]);

    const refused = rollbackTo({ store: box.store, config: box.config, version: "v99-nope" });
    assert.equal(refused.ok, false);
  } finally {
    box.cleanup();
  }
});

test("the release CLI builds, publishes and lists through the real files", () => {
  const box = sandbox();
  try {
    approve(box.store, { term: "cobblestone", letter: "C" });
    const run = (args) =>
      execFileSync(process.execPath, [join(ROOT, "tools/release.mjs"), `--db=${box.store.path}`, `--releases=${box.config.releasesDir}`, ...args], {
        cwd: ROOT,
        encoding: "utf8"
      });

    const published = run(["--publish", "--json"]);
    assert.match(published, /Published\. Current pointer/);
    const payload = JSON.parse(published.slice(published.indexOf("{")));
    assert.equal(payload.status, "published");

    const listed = run(["--list"]);
    assert.match(listed, new RegExp(`current ${payload.version}`));
    assert.match(listed, /published/);
  } finally {
    box.cleanup();
  }
});
