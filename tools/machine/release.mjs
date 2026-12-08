/*
 * RELEASE MANAGER (Phase 3).
 *
 * The machine proposes; a human approves; this module turns *approved* proposals
 * into a versioned release and refuses to publish it if any gate regresses.
 *
 * Nothing here edits atoz.html or the daily schedule. A release is data on disk:
 * `out/releases/<version>/` with a manifest, the additions per category, the new
 * negatives, the audit sample and a changelog. Every version is kept, and
 * `current.json` is the pointer a later build reads — that is what makes rollback
 * a one-line operation instead of a rewrite.
 *
 * Gates are measured with the game's own `validateAnswer`/`isAccepted`, run
 * against a *clone* of the category with the approved terms merged in. So the
 * release is judged by exactly the rules a player faces, not by a second copy of
 * the matching logic that could drift.
 *
 * Status rules:
 *   PASS  every measurement within its threshold and not worse than the last
 *         published release.
 *   FAIL  a regression or a broken budget; publishing is refused.
 *   n/a   nothing to measure yet (no TEST-split answers, no additions). Not a
 *         PASS: it is reported as n/a in the manifest and the changelog.
 *   UNVERIFIED  blocks publishing exactly like FAIL.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { gzipSync } from "node:zlib";
import { auditSample } from "./review.mjs";
import { appendJsonl, ensureDir, nowIso, resolvePath, sha256 } from "./util.mjs";

export const DEFAULT_RELEASE_CONFIG = {
  releasesDir: "out/releases",
  probesPath: "tests/probes.test.json",
  goalsPath: "goals.json",
  maxAdditionsPerCategory: 25,
  maxTotalAdditions: 200,
  auditSample: 30,
  minAuditPrecision: 0.9,
  maxFalseAcceptRate: 0.01,
  minHeldOutRecall: 95,
  maxShardKB: 300,
  maxTotalMB: 150
};

export function loadReleaseConfig(path = resolvePath("config/release.json")) {
  let raw = {};
  if (existsSync(path)) raw = JSON.parse(readFileSync(path, "utf8"));
  const clean = Object.fromEntries(Object.entries(raw).filter(([key]) => !key.startsWith("$")));
  return { ...DEFAULT_RELEASE_CONFIG, ...clean };
}

export function loadProbes(path) {
  return JSON.parse(readFileSync(resolvePath(path), "utf8"));
}

export function probesDigest(path) {
  return sha256(readFileSync(resolvePath(path)));
}

/** Only proposals a person approved. `decided_by` is required, not just status. */
export function collectApproved(store) {
  const rows = store.proposals({ status: "approved", limit: 100000 }).filter((row) => row.decided_by);
  const additions = [];
  const negatives = [];
  for (const row of rows) {
    const record = {
      id: row.id,
      category_id: row.category_id,
      letter: row.letter,
      term: row.term,
      display: row.provenance?.display || row.term,
      provenance: row.provenance || {}
    };
    if (row.kind === "add-term" && row.action === "accept") additions.push(record);
    else if (row.kind === "add-negative") negatives.push(record);
    // A human may have approved a queued ("review") term; if so it is an addition
    // too, and the audit gate is what judges it.
    else if (row.kind === "add-term") additions.push(record);
  }
  return { proposals: rows, additions, negatives };
}

/** Group additions by category and letter, dropping anything already accepted. */
export function groupAdditions({ additions, game, prompts }) {
  const byId = new Map(prompts.map((prompt) => [prompt.id, prompt]));
  const groups = new Map();
  const skipped = [];
  for (const item of additions) {
    const prompt = byId.get(item.category_id);
    const letter = String(item.letter || "").toUpperCase();
    if (!prompt) {
      skipped.push({ ...item, why: "unknown category" });
      continue;
    }
    if (!/^[A-Z]$/.test(letter) || !prompt.letters?.[letter]) {
      skipped.push({ ...item, why: "no such letter" });
      continue;
    }
    const term = String(item.term || "").trim().toLowerCase();
    if (!term) {
      skipped.push({ ...item, why: "empty term" });
      continue;
    }
    if (game.validateAnswer(prompt, letter, term).ok) {
      skipped.push({ ...item, why: "already accepted" });
      continue;
    }
    if (!groups.has(item.category_id)) groups.set(item.category_id, new Map());
    const letters = groups.get(item.category_id);
    if (!letters.has(letter)) letters.set(letter, []);
    const list = letters.get(letter);
    if (!list.some((entry) => entry.term === term)) list.push({ term, display: item.display, id: item.id, provenance: item.provenance });
  }
  return { groups, skipped };
}

/** The category as it would look with the approved terms, for the game's validator. */
export function candidatePrompt(prompt, letters) {
  if (!letters || !letters.size) return prompt;
  const cloned = { ...prompt, letters: { ...prompt.letters } };
  for (const [letter, list] of letters) {
    const cell = prompt.letters[letter] || {};
    cloned.letters[letter] = {
      ...cell,
      accepted: [...(cell.accepted || []), ...list.map((entry) => entry.term)]
    };
  }
  return cloned;
}

function rate(part, whole) {
  return whole ? (part / whole) * 100 : null;
}

/**
 * Measure every gate. Pure: reads the candidate, the probes, the store and the
 * previous release; writes nothing.
 */
export function evaluateGates({ game, store, config, prompts, groups, additions, negatives, previous }) {
  const gates = [];
  const candidateById = new Map(
    prompts.map((prompt) => [prompt.id, candidatePrompt(prompt, groups.get(prompt.id))])
  );
  const probes = loadProbes(config.probesPath);
  const goals = JSON.parse(readFileSync(resolvePath(config.goalsPath), "utf8"));

  // --- probes untouched ---------------------------------------------------
  const digest = probesDigest(config.probesPath);
  gates.push({
    id: "PRB",
    title: "Human probe file unchanged",
    metric: "sha256",
    value: digest.slice(0, 12),
    op: "==",
    threshold: String(goals.probes_sha256 || "").slice(0, 12),
    status: digest === goals.probes_sha256 ? "PASS" : "FAIL",
    detail: "tests/probes.test.json must keep the hash recorded in goals.json"
  });

  // --- fixed negatives ----------------------------------------------------
  const negativesList = Array.isArray(probes.negatives) ? probes.negatives : [];
  const accepts = (prompt, letter, text) => !!game.validateAnswer(prompt, letter, text).ok;
  const baseFalse = negativesList.filter((item) => {
    const base = prompts.find((prompt) => prompt.id === item.category);
    return base ? accepts(base, item.letter, item.text) : false;
  }).length;
  const candidateFalse = negativesList.filter((item) => {
    const prompt = candidateById.get(item.category);
    return prompt ? accepts(prompt, item.letter, item.text) : false;
  }).length;
  const falseRate = rate(candidateFalse, negativesList.length);
  const baseFalseRate = rate(baseFalse, negativesList.length);
  gates.push({
    id: "FA",
    title: "False accepts on fixed negatives",
    metric: "false accepts %",
    value: falseRate == null ? "n/a" : falseRate.toFixed(2),
    op: "<=",
    threshold: config.maxFalseAcceptRate * 100,
    status:
      falseRate == null
        ? "n/a"
        : falseRate <= config.maxFalseAcceptRate * 100 && falseRate <= baseFalseRate
          ? "PASS"
          : "FAIL",
    detail: `${candidateFalse}/${negativesList.length} negatives accepted (base ${baseFalse}/${negativesList.length})`
  });

  // --- held-out recall ----------------------------------------------------
  const positives = probes.positives || {};
  let probesTotal = 0;
  let probesAccepted = 0;
  for (const [categoryId, letters] of Object.entries(positives)) {
    const prompt = candidateById.get(categoryId);
    if (!prompt) continue;
    for (const [letter, list] of Object.entries(letters || {})) {
      for (const text of list || []) {
        probesTotal += 1;
        if (accepts(prompt, letter, text)) probesAccepted += 1;
      }
    }
  }
  const recall = rate(probesAccepted, probesTotal);
  const previousRecall = previous?.manifest?.metrics?.heldOutRecall ?? null;
  gates.push({
    id: "REC",
    title: "Held-out recall",
    metric: "valid probes accepted %",
    value: recall == null ? "n/a" : recall.toFixed(1),
    op: ">=",
    threshold: config.minHeldOutRecall,
    status:
      recall == null
        ? "n/a"
        : recall >= config.minHeldOutRecall && (previousRecall == null || recall >= previousRecall)
          ? "PASS"
          : "FAIL",
    detail: `${probesAccepted}/${probesTotal} probes accepted${previousRecall == null ? "" : ` (previous release ${previousRecall.toFixed(1)}%)`}`
  });

  // --- held-out TEST split: a release may add, never stop accepting --------
  const testRows = store.testAnswers();
  let testAccepted = 0;
  for (const row of testRows) {
    const prompt = candidateById.get(row.category_id);
    if (prompt && accepts(prompt, row.letter, row.normalized)) testAccepted += 1;
  }
  gates.push({
    id: "TST",
    title: "Held-out TEST-split answers still accepted",
    metric: "TEST answers accepted %",
    value: testRows.length ? rate(testAccepted, testRows.length).toFixed(1) : "n/a",
    op: "==",
    threshold: 100,
    status: !testRows.length ? "n/a" : testAccepted === testRows.length ? "PASS" : "FAIL",
    detail: testRows.length ? `${testAccepted}/${testRows.length} TEST answers accepted` : "no TEST-split answers recorded yet"
  });

  // --- audit precision ----------------------------------------------------
  const audit = auditSample(additions, config.auditSample, `audit:${additions.length}`);
  const sound = audit.filter(
    (item) => item.provenance?.quorum?.status === "pass" || item.provenance?.evidence?.found === true
  ).length;
  const precision = audit.length ? rate(sound, audit.length) : null;
  gates.push({
    id: "AUD",
    title: "Precision of the audit sample",
    metric: "audited additions corroborated %",
    value: precision == null ? "n/a" : precision.toFixed(1),
    op: ">=",
    threshold: config.minAuditPrecision * 100,
    status: precision == null ? "n/a" : precision >= config.minAuditPrecision * 100 ? "PASS" : "FAIL",
    detail: `${sound}/${audit.length} sampled additions have quorum agreement or evidence`
  });

  // --- caps ---------------------------------------------------------------
  const perCategory = {};
  for (const [categoryId, letters] of groups) {
    perCategory[categoryId] = [...letters.values()].reduce((sum, list) => sum + list.length, 0);
  }
  const totalAdditions = additions.length;
  const overCategory = Object.entries(perCategory).filter(([, n]) => n > config.maxAdditionsPerCategory);
  gates.push({
    id: "CAP",
    title: "Additions per category and in total",
    metric: "max per category / total",
    value: `${Math.max(0, ...Object.values(perCategory))} / ${totalAdditions}`,
    op: "<=",
    threshold: `${config.maxAdditionsPerCategory} / ${config.maxTotalAdditions}`,
    status: !overCategory.length && totalAdditions <= config.maxTotalAdditions ? "PASS" : "FAIL",
    detail: overCategory.length
      ? overCategory.map(([id, n]) => `${id} has ${n}`).join(", ")
      : `${Object.keys(perCategory).length} categories`
  });

  // --- size budgets -------------------------------------------------------
  const files = releaseFiles({ groups, negatives });
  const shardSizes = files.categoryFiles.map((file) => ({
    name: file.name,
    gzip: gzipSync(Buffer.from(file.body)).length
  }));
  const overShard = shardSizes.filter((file) => file.gzip > config.maxShardKB * 1024);
  const totalGzip = shardSizes.reduce((sum, file) => sum + file.gzip, gzipSync(Buffer.from(files.additions.body)).length + gzipSync(Buffer.from(files.negatives.body)).length);
  gates.push({
    id: "SIZE",
    title: "Shard and total size budgets",
    metric: "largest shard gz KB / total gz KB",
    value: `${(Math.max(0, ...shardSizes.map((s) => s.gzip)) / 1024).toFixed(1)} / ${(totalGzip / 1024).toFixed(1)}`,
    op: "<=",
    threshold: `${config.maxShardKB} KB / ${config.maxTotalMB} MB`,
    status: !overShard.length && totalGzip <= config.maxTotalMB * 1024 * 1024 ? "PASS" : "FAIL",
    detail: overShard.length ? overShard.map((file) => `${file.name} ${(file.gzip / 1024).toFixed(1)} KB`).join(", ") : "within budget"
  });

  return {
    gates,
    metrics: {
      heldOutRecall: recall,
      falseAcceptRate: falseRate,
      baseFalseAcceptRate: baseFalseRate,
      testSplitRecall: testRows.length ? rate(testAccepted, testRows.length) : null,
      auditPrecision: precision,
      probes: { total: probesTotal, accepted: probesAccepted },
      negatives: { total: negativesList.length, accepted: candidateFalse, baseAccepted: baseFalse }
    },
    audit,
    probesDigest: digest,
    perCategory
  };
}

export const publishable = (gates) => gates.every((gate) => gate.status === "PASS" || gate.status === "n/a");

/** The bytes a release ships. Kept separate so sizes can be measured before writing. */
export function releaseFiles({ groups, negatives }) {
  const categories = {};
  const categoryFiles = [];
  for (const [categoryId, letters] of groups) {
    const body = JSON.stringify(
      Object.fromEntries([...letters].map(([letter, list]) => [letter, list.map((entry) => entry.term)])),
      null,
      2
    );
    categories[categoryId] = JSON.parse(body);
    categoryFiles.push({ name: `categories/${categoryId}.json`, body });
  }
  return {
    categories,
    categoryFiles,
    additions: { name: "additions.json", body: `${JSON.stringify(categories, null, 2)}\n` },
    negatives: {
      name: "negatives.json",
      body: `${JSON.stringify(negatives.map((item) => ({ category: item.category_id, letter: item.letter, term: item.term })), null, 2)}\n`
    }
  };
}

export function renderChangelog({ version, status, generatedAt, base, gates, groups, negatives, counts, previous }) {
  const lines = [`# ${version}`, ""];
  lines.push(`Generated ${generatedAt} · status **${status}** · base ${base || "(none)"}`);
  if (previous) lines.push(`Previous published release: ${previous.version}`);
  lines.push("", "## Gates", "", "| gate | metric | value | rule | status |", "| --- | --- | --- | --- | --- |");
  for (const gate of gates) lines.push(`| ${gate.id} ${gate.title} | ${gate.metric} | ${gate.value} | ${gate.op} ${gate.threshold} | ${gate.status} |`);
  lines.push("", `## Added terms (${counts.additions})`);
  if (!counts.additions) lines.push("", "None.");
  for (const [categoryId, letters] of groups) {
    for (const [letter, list] of letters) {
      lines.push(`- **${categoryId}/${letter}**: ${list.map((entry) => entry.term).join(", ")}`);
    }
  }
  const distinctNegatives = new Map();
  for (const item of negatives) distinctNegatives.set(`${item.category_id}/${item.letter}:${item.term}`, item);
  lines.push("", `## New negatives (${distinctNegatives.size})`);
  if (!distinctNegatives.size) lines.push("", "None.");
  for (const item of distinctNegatives.values()) lines.push(`- ${item.category_id}/${item.letter}: ${item.term}`);
  lines.push(
    "",
    "## Rollback",
    "",
    base ? `\`node tools/release.mjs --rollback=${base}\`` : "This is the first release; nothing to roll back to.",
    ""
  );
  return lines.join("\n");
}

/**
 * Build a release. Writes `out/releases/<version>/` and records it in SQLite.
 * `publish: true` flips the pointer only when every gate allows it.
 */
export function buildRelease({ store, game, config = loadReleaseConfig(), version = null, publish = false, by = "human" }) {
  const approved = collectApproved(store);
  const { groups, skipped } = groupAdditions({ additions: approved.additions, game, prompts: game.prompts });
  const previous = store.latestPublishedRelease();

  if (!approved.additions.length && !approved.negatives.length) {
    return { status: "empty", gates: [], skipped, additions: 0, negatives: 0 };
  }

  const evaluation = evaluateGates({
    game,
    store,
    config,
    prompts: game.prompts,
    groups,
    additions: approved.additions,
    negatives: approved.negatives,
    previous
  });

  const files = releaseFiles({ groups, negatives: approved.negatives });
  const allowed = publishable(evaluation.gates);
  const counts = {
    additions: approved.additions.length,
    negatives: approved.negatives.length,
    categories: groups.size,
    perCategory: evaluation.perCategory
  };
  const seq = store.releases().length + 1;
  const contentHash = sha256(`${files.additions.body}\n${files.negatives.body}`).slice(0, 12);
  const resolvedVersion = version || `v${seq}-${contentHash}`;
  const status = publish ? (allowed ? "published" : "rejected") : allowed ? "candidate" : "rejected";
  const generatedAt = nowIso();
  const base = previous?.version || null;
  const dir = resolvePath(join(config.releasesDir, resolvedVersion));

  const manifest = {
    version: resolvedVersion,
    generatedAt,
    status,
    base,
    by,
    counts,
    metrics: evaluation.metrics,
    gates: evaluation.gates,
    audit: evaluation.audit.map((item) => ({ id: item.id, category: item.category_id, letter: item.letter, term: item.term })),
    proposals: approved.proposals.map((row) => row.id),
    skipped,
    probes: { path: config.probesPath, sha256: evaluation.probesDigest },
    files: [files.additions, files.negatives, ...files.categoryFiles].map((file) => ({
      name: file.name,
      bytes: Buffer.byteLength(file.body),
      sha256: sha256(file.body)
    }))
  };
  const changelog = renderChangelog({
    version: resolvedVersion,
    status,
    generatedAt,
    base,
    gates: evaluation.gates,
    groups,
    negatives: approved.negatives,
    counts,
    previous
  });
  manifest.changelog = `${resolvedVersion}/changelog.md`;

  ensureDir(join(dir, "categories"));
  writeFileSync(join(dir, files.additions.name), files.additions.body);
  writeFileSync(join(dir, files.negatives.name), files.negatives.body);
  for (const file of files.categoryFiles) writeFileSync(join(dir, file.name), file.body);
  writeFileSync(join(dir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  writeFileSync(join(dir, "changelog.md"), changelog);
  writeFileSync(
    join(dir, "audit.json"),
    `${JSON.stringify(
      {
        note: "Forced random audit sample. Each row is an approved addition; corroborated means a judge quorum or evidence supported it.",
        rows: evaluation.audit.map((item) => ({
          id: item.id,
          category: item.category_id,
          letter: item.letter,
          term: item.term,
          quorum: item.provenance?.quorum?.status || null,
          evidence: item.provenance?.evidence?.found === true
        }))
      },
      null,
      2
    )}\n`
  );

  if (!store.releaseByVersion(resolvedVersion)) {
    store.insertRelease({ version: resolvedVersion, status, manifest, changelog });
  }

  let pointer = null;
  if (status === "published") {
    pointer = writeCurrentPointer({ config, version: resolvedVersion, previous: base, by });
    appendJsonl(join(config.releasesDir, "history.jsonl"), {
      at: generatedAt,
      event: "publish",
      version: resolvedVersion,
      base,
      additions: counts.additions,
      negatives: counts.negatives
    });
  }

  return {
    status,
    version: resolvedVersion,
    dir,
    base,
    gates: evaluation.gates,
    counts,
    metrics: evaluation.metrics,
    skipped,
    published: status === "published",
    pointer,
    changelog
  };
}

export function currentPointer(config = loadReleaseConfig()) {
  const path = resolvePath(join(config.releasesDir, "current.json"));
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

export function writeCurrentPointer({ config, version, previous = null, by = "human" }) {
  const path = resolvePath(join(config.releasesDir, "current.json"));
  ensureDir(dirname(path));
  const pointer = { version, previous, by, at: nowIso() };
  writeFileSync(path, `${JSON.stringify(pointer, null, 2)}\n`);
  return pointer;
}

/** Point the machine at an earlier published release. Data and history stay. */
export function rollbackTo({ store, config = loadReleaseConfig(), version, by = "human" }) {
  const target = store.releaseByVersion(version);
  if (!target) return { ok: false, error: `no such release: ${version}` };
  if (target.status !== "published") return { ok: false, error: `${version} is ${target.status}, not published` };
  const current = currentPointer(config);
  if (current?.version === version) return { ok: false, error: `${version} is already current` };
  const pointer = writeCurrentPointer({ config, version, previous: current?.version || null, by });
  appendJsonl(join(config.releasesDir, "history.jsonl"), {
    at: pointer.at,
    event: "rollback",
    from: current?.version || null,
    to: version,
    by
  });
  return { ok: true, pointer, from: current?.version || null, to: version };
}
