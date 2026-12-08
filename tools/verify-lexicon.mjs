#!/usr/bin/env node
/*
 * LEXICON GOAL LOOP
 *
 *   node tools/verify-lexicon.mjs              # score the newest build
 *   node tools/verify-lexicon.mjs --version=v1-xxxx
 *   node tools/verify-lexicon.mjs --json
 *
 * Prints id, measured value, threshold, PASS/FAIL/UNVERIFIED and appends every
 * run to lexicon/verify-history.jsonl. Thresholds live in goals.json
 * (lexiconGoals) and may not be edited by the pipeline.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { gunzipSync } from "node:zlib";
import { ROOT, loadGame, parseArgs } from "./prompts.mjs";
import { lookupKeys } from "./lexicon/normalize.mjs";

const { flags, value } = parseArgs();
const asJson = flags.has("--json");
const goalsDoc = JSON.parse(readFileSync(join(ROOT, "goals.json"), "utf8"));
const goals = goalsDoc.lexiconGoals || [];
const HEAD_N = Number(goalsDoc.lexiconHeadN) || 250000;

/* ------------------------------------------------------------------ build */
const buildRoot = join(ROOT, "out", "lexicon");
const versions = existsSync(buildRoot) ? readdirSync(buildRoot).filter((name) => /^v1-[0-9a-f]+$/.test(name)) : [];
// Version ids are content hashes, so sorting them by name picks an arbitrary
// build: f2c… sorts after 6dd…. The newest build is the one generated last.
const builtAt = (name) => {
  try {
    return JSON.parse(readFileSync(join(buildRoot, name, "manifest.json"), "utf8")).generatedAt || "";
  } catch {
    return "";
  }
};
const newest = versions
  .map((name) => ({ name, at: builtAt(name) }))
  .sort((a, b) => a.at.localeCompare(b.at) || a.name.localeCompare(b.name))
  .pop()?.name;
const version = value("version") || newest;
if (!version) {
  console.error("No lexicon build found in out/lexicon. Run node tools/build-lexicon.mjs first.");
  process.exit(2);
}
const dir = join(buildRoot, version);
const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
const itemsDoc = JSON.parse(readFileSync(join(dir, "items.json"), "utf8"));
const items = itemsDoc.items;
const byCategory = new Map();
for (const item of items) for (const cat of item.cats) {
  if (!byCategory.has(cat)) byCategory.set(cat, new Set());
  byCategory.get(cat).add(item.key);
}

/* probes: frozen, hashed, never used to tune */
const probesPath = join(ROOT, "lexicon", "probes", "probes.raw.json");
const probesText = readFileSync(probesPath, "utf8");
const probesHash = createHash("sha256").update(probesText).digest("hex");
const probes = JSON.parse(probesText);
const splitOf = (category, letter, answer) =>
  createHash("sha256").update(`${category}/${letter}/${answer}`).digest()[0] % 2 === 0 ? "train" : "test";

const results = [];
const record = (goal, measured, shown, detail) => {
  const pass = goal.op === ">=" ? measured >= goal.threshold : goal.op === "<=" ? measured <= goal.threshold : measured === goal.threshold;
  results.push({ id: goal.id, title: goal.title, measured, shown, detail, status: pass ? "PASS" : "FAIL", op: goal.op, threshold: goal.threshold });
};
const unverified = (goal, detail) => results.push({ id: goal.id, title: goal.title, measured: null, shown: "—", detail, status: "UNVERIFIED", op: goal.op, threshold: goal.threshold });
const findGoal = (id) => goals.find((goal) => goal.id === id);

/* shard loader for lookups */
const shardCache = new Map();
const shard = (category, letter) => {
  const path = join(dir, category, `${letter}.json`);
  if (!shardCache.has(path)) shardCache.set(path, existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : null);
  return shardCache.get(path);
};
const accepts = (category, letter, answer) => {
  const data = shard(category, letter);
  if (!data) return false;
  return lookupKeys(answer).some((key) => binarySearch(data.keys, key));
};
function binarySearch(sorted, target) {
  let lo = 0;
  let hi = sorted.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid] === target) return true;
    if (sorted[mid] < target) lo = mid + 1;
    else hi = mid - 1;
  }
  return false;
}

/* L1 — coverage of head items */
{
  const goal = findGoal("L1");
  const head = [...items].sort((a, b) => b.weight - a.weight || a.key.localeCompare(b.key)).slice(0, Math.min(HEAD_N, items.length));
  const covered = head.filter((item) => item.cats.length >= 5).length;
  const share = head.length ? (100 * covered) / head.length : 0;
  record(goal, share, `${share.toFixed(1)}% of head items`, `${covered}/${head.length} head items in >=5 categories · N=${Math.min(HEAD_N, items.length)} of ${items.length} · distribution ${Object.entries(manifest.membership).map(([k, v]) => `${k}:${v}`).join(" ")}`);
}

/* L2 — recall on the held-out half of the probes */
{
  const goal = findGoal("L2");
  if (probesHash !== goalsDoc.lexiconProbesSha256) {
    unverified(goal, `probe file changed: recorded ${goalsDoc.lexiconProbesSha256}, actual ${probesHash}`);
  } else {
    let testTotal = 0;
    let testHits = 0;
    const cells = [];
    for (const [category, letters] of Object.entries(probes.categories)) {
      for (const [letter, answers] of Object.entries(letters)) {
        const test = answers.filter((answer) => splitOf(category, letter, answer) === "test");
        if (!test.length) continue;
        const hits = test.filter((answer) => accepts(category, letter, answer)).length;
        testTotal += test.length;
        testHits += hits;
        cells.push({ category, letter, n: test.length, hits, rate: hits / test.length });
      }
    }
    const share = testTotal ? (100 * testHits) / testTotal : 0;
    const scored = cells.filter((cell) => cell.n >= 5);
    const weak = scored.filter((cell) => cell.rate < 0.85);
    const worst = scored.sort((a, b) => a.rate - b.rate).slice(0, 3).map((cell) => `${cell.category}/${cell.letter} ${(100 * cell.rate).toFixed(0)}% (${cell.hits}/${cell.n})`);
    results.push({
      id: goal.id, title: goal.title, measured: share, shown: `${share.toFixed(1)}% of test probes`, op: goal.op, threshold: goal.threshold,
      status: share >= goal.threshold && weak.length === 0 ? "PASS" : "FAIL",
      detail: `${testHits}/${testTotal} test probes accepted · ${scored.length} cells with >=5 probes · ${weak.length} below 85%${worst.length ? ` (${worst.join(", ")})` : ""}`,
    });
  }
}

/* L3 — false accepts on distant-category items */
{
  const goal = findGoal("L3");
  const families = new Map(JSON.parse(readFileSync(join(ROOT, "lexicon", "categories.yaml"), "utf8")).categories.map((c) => [c.id, c.family]));
  const familyOf = (cat) => families.get(cat) || "type";
  let tested = 0;
  let wrong = 0;
  const examples = [];
  for (const [category, members] of byCategory) {
    const family = familyOf(category);
    const distant = items.filter((item) => item.cats.every((cat) => familyOf(cat) !== family));
    const sample = distant.filter((_, index) => index % Math.max(1, Math.floor(distant.length / 50)) === 0).slice(0, 50);
    for (const item of sample) {
      if (members.has(item.key)) continue;
      tested += 1;
      const letter = item.label[0].toUpperCase();
      if (accepts(category, letter, item.label)) {
        wrong += 1;
        if (examples.length < 4) examples.push(`${category}<-${item.label}`);
      }
    }
  }
  const rate = tested ? (100 * wrong) / tested : 0;
  record(goal, rate, `${rate.toFixed(2)}% false accepts`, `${wrong}/${tested} distant items accepted in the wrong category${examples.length ? ` · e.g. ${examples.join(", ")}` : ""}`);
}

/* L4 — precision audit of sampled assignments */
{
  const goal = findGoal("L4");
  const reviewedPath = join(ROOT, "lexicon", "audit-reviewed.json");
  const familyByCat = new Map(JSON.parse(readFileSync(join(ROOT, "lexicon", "categories.yaml"), "utf8")).categories.map((c) => [c.id, c.family]));
  const assignmentsList = [];
  for (const item of items) for (const cat of item.cats) assignmentsList.push({ item: item.label, category: cat, family: familyByCat.get(cat) || "type", memberships: item.cats.length });
  const pairOf = (row) => `${row.item}\u0000${row.category}`;
  const buildPairs = new Map(assignmentsList.map((row) => [pairOf(row), row]));
  // The sample used to be a stride over items.json, so adding 11 items shifted
  // every later row and retired 203 of 1,111 reviewed pairs. A verdict is about an
  // (item, category) pair and does not go stale when the build or its route
  // changes, so the pair itself decides membership: one pair in SAMPLE_ONE_IN is
  // drawn, the same pairs on every rebuild, and only new pairs join.
  const SAMPLE_ONE_IN = 13; // ≈ 1,111 of 14,462, the density the panel already had
  const sampled = new Set(
    [...buildPairs.keys()].filter((pair) => createHash("sha256").update(`sample/${pair}`).digest()[0] % SAMPLE_ONE_IN === 0)
  );
  const sampleRows = [...sampled].sort().map((pair) => buildPairs.get(pair));
  writeFileSync(
    join(dir, "audit-sample.json"),
    `${JSON.stringify({ version, drawnFrom: `sha256(sample/<item>\\u0000<category>)[0] % ${SAMPLE_ONE_IN} === 0`, sample: sampleRows }, null, 2)}\n`
  );
  if (!existsSync(reviewedPath)) {
    unverified(goal, "no lexicon/audit-reviewed.json: no human-reviewed sample yet (self-judged precision needs a labelled sample)");
  } else {
    const reviewedDoc = JSON.parse(readFileSync(reviewedPath, "utf8"));
    const reviewed = Array.isArray(reviewedDoc.judgements) ? reviewedDoc.judgements : [];
    // Precision of the rows someone chose to judge is not precision of the sample.
    // Coverage is the goal: every drawn pair needs exactly one verdict. Verdicts
    // for pairs this build no longer has are retired, not scored, and not a gap —
    // the sample is drawn from the build, so a removed assignment leaves it. An
    // audit that belongs to another lexicon is still refused: none of its pairs are
    // drawn here, so every drawn pair comes back unjudged.
    const judged = new Map();
    let malformed = 0;
    const contradicted = [];
    for (const row of reviewed) {
      const pair = typeof row?.item === "string" && typeof row?.category === "string" ? pairOf(row) : null;
      if (!pair || typeof row.correct !== "boolean") { malformed += 1; continue; }
      const prev = judged.get(pair);
      if (prev && prev.correct !== row.correct) contradicted.push(pair.replace("\u0000", "/"));
      else judged.set(pair, row);
    }
    const missing = [...sampled].filter((pair) => !judged.has(pair));
    const retired = [...judged.keys()].filter((pair) => !sampled.has(pair));
    const shown = (list) => `${list.slice(0, 5).map((pair) => pair.replace("\u0000", "/")).join(", ")}${list.length > 5 ? ", …" : ""}`;
    if (missing.length || malformed || contradicted.length) {
      const gaps = [
        missing.length ? `${missing.length} of ${sampled.size} sample rows unjudged (${shown(missing)})` : "",
        malformed ? `${malformed} malformed verdicts (need item, category and a boolean correct)` : "",
        contradicted.length ? `${contradicted.length} pairs judged both ways (${shown(contradicted)})` : "",
      ].filter(Boolean);
      unverified(goal, `judgement set does not cover the sample: ${gaps.join(" · ")} — re-review out/lexicon/${version}/audit-sample.json`);
    } else {
      const ok = [...sampled].filter((pair) => judged.get(pair).correct).length;
      const rate = (100 * ok) / sampled.size;
      record(goal, rate, `${rate.toFixed(1)}% precise`, `${ok}/${sampled.size} hand-reviewed assignments correct (self-judged) · ${retired.length} verdicts retired with their assignment${retired.length === 1 ? "" : "s"} · sample written to out/lexicon/${version}/audit-sample.json`);
    }
  }
}

/* L5 — budgets and lookup latency */
{
  const goal = findGoal("L5");
  const maxShard = Math.max(...manifest.shards.map((s) => s.gzipBytes));
  const total = manifest.shards.reduce((sum, s) => sum + s.gzipBytes, 0);
  const daily = new Map();
  for (const s of manifest.shards) daily.set(s.category, (daily.get(s.category) || 0) + s.gzipBytes);
  const worstDaily = Math.max(...daily.values());
  const biggest = manifest.shards.reduce((max, s) => (s.gzipBytes > max.gzipBytes ? s : max), manifest.shards[0]);
  const data = JSON.parse(readFileSync(join(dir, biggest.path), "utf8"));
  const keys = data.keys;
  const probe = keys[keys.length - 1] || "zzzz";
  const started = process.hrtime.bigint();
  for (let i = 0; i < 2000; i += 1) binarySearch(keys, probe);
  const ms = Number(process.hrtime.bigint() - started) / 1e6 / 2000;
  const maxShardKB = Number(goalsDoc.lexiconShardKB) || 300;
  const dailyKB = Number(goalsDoc.lexiconDailyKB) || 1536;
  const totalMB = Number(goalsDoc.lexiconTotalMB) || 150;
  const pass = maxShard / 1024 <= maxShardKB && worstDaily / 1024 <= dailyKB && total / 1024 / 1024 <= totalMB && ms <= 150;
  results.push({
    id: goal.id, title: goal.title, measured: Math.max(maxShard / 1024, worstDaily / 1024, ms), shown: `${(maxShard / 1024).toFixed(0)} KB max shard`, op: goal.op, threshold: goal.threshold,
    status: pass ? "PASS" : "FAIL",
    detail: `biggest shard ${(maxShard / 1024).toFixed(1)} KB gz (limit ${maxShardKB}) · heaviest category ${(worstDaily / 1024).toFixed(1)} KB gz (limit ${dailyKB}) · total ${(total / 1024 / 1024).toFixed(2)} MB gz (limit ${totalMB}) · lookup ${ms.toFixed(4)} ms (limit 150)`,
  });
}

/* L6 — reproducibility and provenance */
{
  const goal = findGoal("L6");
  const missingProv = items.filter((item) => !item.prov || item.cats.some((cat) => !(item.prov[cat] || []).length));
  const rerun = spawnSync(process.execPath, [join(ROOT, "tools", "build-lexicon.mjs"), "--out=out/lexicon-rerun", ...(manifest.sources.some((s) => s.name === "ConceptNet assertions" && s.sha256) ? [] : ["--no-conceptnet"])], { encoding: "utf8" });
  let identical = null;
  if (rerun.status === 0) {
    const rerunManifest = JSON.parse(readFileSync(join(ROOT, "out", "lexicon-rerun", rerun.stdout.match(/lexicon (v1-[0-9a-f]+)/)?.[1] || "", "manifest.json"), "utf8"));
    const a = manifest.shards.map((s) => `${s.path}:${s.sha256}`).sort().join("\n");
    const b = rerunManifest.shards.map((s) => `${s.path}:${s.sha256}`).sort().join("\n");
    identical = a === b && a.length > 0;
  }
  const pass = identical === true && missingProv.length === 0;
  results.push({
    id: goal.id, title: goal.title, measured: pass ? 1 : 0, shown: identical === true ? "shards identical" : "shards differ", op: goal.op, threshold: goal.threshold,
    status: pass ? "PASS" : identical === null ? "UNVERIFIED" : "FAIL",
    detail: `rebuild ${identical === true ? "byte-identical" : identical === null ? `did not run (${(rerun.stderr || "").slice(0, 120)})` : "produced different shards"} · ${items.length - missingProv.length}/${items.length} items carry provenance`,
  });
}

/* L7 — the game still behaves when the lexicon is off */
{
  const goal = findGoal("L7");
  const html = readFileSync(join(ROOT, "atoz.html"), "utf8");
  const gate = spawnSync(process.execPath, [join(ROOT, "tools", "check.mjs")], { encoding: "utf8" });
  const flagOff = /lexicon:\s*\{[^}]*enabled:\s*false/s.test(html);
  const pass = gate.status === 0 && flagOff;
  results.push({
    id: goal.id, title: goal.title, measured: pass ? 1 : 0, shown: pass ? "gate ok, lexicon off" : "see detail", op: goal.op, threshold: goal.threshold,
    status: pass ? "PASS" : "FAIL",
    detail: `tools/check.mjs exit ${gate.status} · CONFIG.lexicon.enabled default false: ${flagOff}`,
  });
}

/* L8 — attribution */
{
  const goal = findGoal("L8");
  const path = join(ROOT, "ATTRIBUTION.md");
  if (!existsSync(path)) unverified(goal, "ATTRIBUTION.md missing");
  else {
    const text = readFileSync(path, "utf8");
    const sources = ["Wikipedia", "Wikidata", "WordNet", "ConceptNet", "pageview"];
    const missing = sources.filter((name) => !new RegExp(name, "i").test(text));
    record(goal, missing.length, missing.length ? `missing ${missing.join(", ")}` : "all sources listed", `ATTRIBUTION.md ${(text.length / 1024).toFixed(1)} KB · sources covered ${sources.length - missing.length}/${sources.length}`);
  }
}

/* -------------------------------------------------------------- scoreboard */
results.sort((a, b) => goals.findIndex((g) => g.id === a.id) - goals.findIndex((g) => g.id === b.id));
const tally = results.reduce((acc, row) => ((acc[row.status] = (acc[row.status] || 0) + 1), acc), {});
if (asJson) {
  console.log(JSON.stringify({ version, probesHash, results, tally }, null, 2));
} else {
  console.log(`\nAtoZ lexicon goal loop — ${version}\n`);
  const pad = (text, n) => String(text).padEnd(n).slice(0, n);
  console.log(`${pad("id", 4)}${pad("goal", 44)}${pad("measured", 30)}${pad("rule", 10)}status`);
  console.log("-".repeat(94));
  for (const row of results) {
    const rule = `${row.op} ${row.threshold}`;
    console.log(`${pad(row.id, 4)}${pad(row.title, 44)}${pad(row.shown, 30)}${pad(rule, 10)}${row.status}`);
    if (row.detail) console.log(`    ${row.detail}`);
  }
  console.log(`\n${tally.PASS || 0} PASS · ${tally.FAIL || 0} FAIL · ${tally.UNVERIFIED || 0} UNVERIFIED — ${tally.FAIL ? "not done." : tally.UNVERIFIED ? "no failures, but unverified goals are not done." : "all lexicon goals pass."}`);
}

mkdirSync(join(ROOT, "lexicon"), { recursive: true });
const historyPath = join(ROOT, "lexicon", "verify-history.jsonl");
const previous = existsSync(historyPath)
  ? readFileSync(historyPath, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)).pop()
  : null;
if (previous) {
  const regressions = results
    .filter((row) => previous.results.find((old) => old.id === row.id && old.status === "PASS" && row.status !== "PASS"))
    .map((row) => `${row.id} PASS -> ${row.status}`);
  if (regressions.length) console.log(`Regressed: ${regressions.join(", ")}`);
}
appendFileSync(historyPath, `${JSON.stringify({ at: new Date().toISOString(), version, probesHash, results: results.map(({ id, measured, shown, status }) => ({ id, measured, shown, status })) })}\n`);
process.exit(results.some((row) => row.status === "FAIL") ? 1 : 0);
