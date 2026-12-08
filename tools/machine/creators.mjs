/*
 * CATEGORY CREATORS (Phase 4): propose a NEW category, then measure it.
 *
 * The numbers come from the atoz-category-factory skill's `gates.json`, read at
 * runtime so the machine cannot drift from the gate values the skill owns. The
 * semantics are mirrored here, in Node, because the machine is dependency-free
 * and a candidate is a proposal rather than one of the skill's data/<id>.json
 * files:
 *
 *   G1 data integrity   every letter present or a free skip, answers start with
 *                       their letter, no duplicates, a free skip carries no
 *                       answers and has a reason
 *   G2 playability      >= 22 playable letters, <= 4 free skips, >= 25 answers
 *   G3 overlap          Jaccard against every shipped category <= 0.6 unless the
 *                       category declares the other one as a parent
 *   G4 negatives        seeded sample of other categories' answers; the candidate
 *                       must reject >= 99% of them
 *   G5 sensitivity      structural screen (blocked list + well-formed words);
 *                       a human still reviews every term
 *   G7 difficulty       1-3 stars from answer depth per playable letter
 *
 * A category that fails is written to `out/drafts/<id>.json` with its gate values
 * and does NOT become a proposal. A category that passes becomes a PENDING
 * `new-category` proposal with `status: "needs-review"`; it is never approved,
 * never scheduled and never written to atoz.html by this machine.
 */
import { existsSync, readFileSync } from "node:fs";
import { resolvePath, writeJson, LETTERS, mulberry32, sha256 } from "./util.mjs";

export const CATEGORY_SYSTEM = `You design categories for AtoZ, a daily word game where a player fills every letter A-Z with a word from one category. A category is a set with a boundary two strangers read the same way, not a topic.

Rules:
- Every answer must start with its letter and be a real, commonly recognised member of the category.
- Up to 5 answers per letter. Leave a letter out when nothing fits, and say why it is a free skip.
- A letter with answers is played; never mark a letter as a free skip and also give it answers.
- At most 4 free-skip letters, and only for letters where no fair answer exists.
- Do not reuse a category that already ships, and do not pad a letter with an obscure word to make it look playable.

Reply with strict JSON only, no prose and no code fences:
{"id":"kebab-case-id","title":"Short title","subtitle":"One sentence fixing the boundary.","freeSkipLetters":["X"],"freeSkipReasons":{"X":"why"},"letters":{"A":{"accepted":["..."]}}} 
Only letters you have answers for need a key.`;

export const IDEA_SYSTEM = `You propose new categories for AtoZ, a daily word game where a player fills every letter A-Z with a word from one category.

A good category: a clear boundary, an answer for almost every letter, and it does not duplicate a category that already ships.

Reply with strict JSON only, no prose and no code fences:
{"ideas":[{"id":"kebab-case-id","title":"Short title","subtitle":"One sentence fixing the boundary.","why":"One line on why it is playable."}]}`;

export function ideaMessages({ count = 3, existing = [] }) {
  const list = existing.map((prompt) => `${prompt.id} (${prompt.title})`).join(", ");
  return [
    { role: "system", content: IDEA_SYSTEM },
    {
      role: "user",
      content: [
        `Propose ${count} categories that do not exist yet.`,
        list ? `Already shipping: ${list}` : "No categories ship yet.",
        "",
        "[atoz job=ideas role=creator]"
      ].join("\n")
    }
  ];
}

export function categoryMessages({ idea, existing = [] }) {
  return [
    { role: "system", content: CATEGORY_SYSTEM },
    {
      role: "user",
      content: [
        `Category: ${idea.title}`,
        `Suggested id: ${idea.id}`,
        `Boundary: ${idea.subtitle}`,
        "",
        "Give the per-letter data now. Use uppercase letter keys. Keep it to what a fair player would answer.",
        existing.length ? `Do not duplicate: ${existing.map((prompt) => prompt.id).join(", ")}` : null,
        "",
        `[atoz job=category role=creator id=${idea.id}]`
      ]
        .filter((line) => line !== null)
        .join("\n")
    }
  ];
}

/** Gate numbers: the skill's file wins, its fallback lives in config/creator.json. */
export function loadCreatorGates(config = {}) {
  const path = config.gatesPath;
  if (path && existsSync(resolvePath(path))) {
    const raw = JSON.parse(readFileSync(resolvePath(path), "utf8"));
    const fallback = config.fallbackGates || {};
    return {
      source: path,
      values: {
        minPlayableLetters: raw.g2?.minPlayableLetters ?? fallback.minPlayableLetters ?? 22,
        maxFreeSkipLetters: raw.g2?.maxFreeSkipLetters ?? fallback.maxFreeSkipLetters ?? 4,
        freeSkipMaxValidAnswers: raw.g2?.freeSkipMaxValidAnswers ?? 0,
        minTotalAccepted: raw.g2?.minTotalAccepted ?? fallback.minTotalAccepted ?? 25,
        maxJaccard: raw.g3?.maxJaccard ?? fallback.maxJaccard ?? 0.6,
        sampleSize: raw.g4?.sampleSize ?? fallback.sampleSize ?? 50,
        minRejectionRate: raw.g4?.minRejectionRate ?? fallback.minRejectionRate ?? 0.99,
        negativesSeed: raw.g4?.seed ?? fallback.negativesSeed ?? 20240101,
        depthFor2Stars: raw.g7?.depthFor2Stars ?? fallback.depthFor2Stars ?? 3,
        depthFor3Stars: raw.g7?.depthFor3Stars ?? fallback.depthFor3Stars ?? 6
      }
    };
  }
  // No skill file: use the configured fallback over the built-in defaults, so a
  // missing threshold can never become `undefined` and silently fail a gate.
  return {
    source: "built-in defaults + config/creator.json fallback",
    values: {
      minPlayableLetters: 22,
      maxFreeSkipLetters: 4,
      freeSkipMaxValidAnswers: 0,
      minTotalAccepted: 25,
      maxJaccard: 0.6,
      sampleSize: 50,
      minRejectionRate: 0.99,
      negativesSeed: 20240101,
      depthFor2Stars: 3,
      depthFor3Stars: 6,
      ...(config.fallbackGates || {})
    }
  };
}

const cleanTerm = (value) => String(value ?? "").trim().toLowerCase();

/** The candidate as the game would see it, for its own validator. */
export function candidateCategory(category) {
  const letters = {};
  for (const [key, cell] of Object.entries(category.letters || {})) {
    const letter = String(key).toUpperCase();
    const accepted = Array.isArray(cell?.accepted) ? cell.accepted.map(cleanTerm).filter(Boolean) : [];
    if (accepted.length) letters[letter] = { accepted };
  }
  return {
    id: category.id,
    title: category.title,
    subtitle: category.subtitle,
    freeSkipLetters: (category.freeSkipLetters || []).map((letter) => String(letter).toUpperCase()),
    letters
  };
}

function answerSets(prompts) {
  return prompts.map((prompt) => {
    const set = new Set();
    for (const cell of Object.values(prompt.letters || {})) {
      for (const word of cell?.accepted || []) set.add(cleanTerm(word));
    }
    return { id: prompt.id, title: prompt.title, family: prompt.family, parents: prompt.parents || [], set };
  });
}

function jaccard(a, b) {
  if (!a.size || !b.size) return 0;
  let shared = 0;
  for (const item of a) if (b.has(item)) shared += 1;
  return shared / (a.size + b.size - shared);
}

/** Answers drawn from OTHER categories, seeded so a rerun faces the same ones. */
function negativeSample({ prompts, id, categoryId, sampleSize, seed }) {
  const pool = [];
  for (const prompt of prompts) {
    if (prompt.id === categoryId) continue;
    for (const [letter, cell] of Object.entries(prompt.letters || {})) {
      for (const word of cell?.accepted || []) pool.push({ letter, term: cleanTerm(word), category: prompt.id });
    }
  }
  pool.sort((a, b) => `${a.letter}:${a.term}:${a.category}`.localeCompare(`${b.letter}:${b.term}:${b.category}`));
  const rand = mulberry32((Number(seed) ^ parseInt(sha256(String(id)).slice(0, 8), 16)) >>> 0);
  const copy = [...pool];
  const picked = [];
  while (picked.length < Math.min(sampleSize, pool.length)) {
    picked.push(copy.splice(Math.floor(rand() * copy.length) % copy.length, 1)[0]);
  }
  return picked;
}

/**
 * Measure one generated category. Pure: no writes, no model calls.
 * @returns {{ gates, passed, difficulty, playableLetters, totalAccepted, overlap, negatives }}
 */
export function evaluateCategory({ category, game, prompts, gates, blockedTerms = [] }) {
  const values = gates.values || gates;
  const candidate = candidateCategory(category);
  const blocked = new Set((blockedTerms || []).map(cleanTerm));
  const result = [];
  const problems = { integrity: [], sensitivity: [] };

  const freeSkips = new Set(candidate.freeSkipLetters);
  const reasons = category.freeSkipReasons || {};
  const playable = [];
  const allTerms = [];
  let totalAccepted = 0;

  for (const letter of LETTERS) {
    const cell = category.letters?.[letter];
    const accepted = (cell?.accepted || []).map(cleanTerm).filter(Boolean);
    if (!cell && !freeSkips.has(letter)) problems.integrity.push(`${letter}: missing (not a free skip)`);
    if (freeSkips.has(letter)) {
      if (accepted.length) problems.integrity.push(`${letter}: free skip carries ${accepted.length} answer(s)`);
      if (!String(reasons[letter] || "").trim()) problems.integrity.push(`${letter}: free skip without a reason`);
      continue;
    }
    if (accepted.length) playable.push(letter);
    const seen = new Set();
    for (const term of accepted) {
      if (!/^[a-z][a-z' -]*$/.test(term)) problems.integrity.push(`${letter}: "${term}" is not a plain word`);
      if (term[0] !== letter.toLowerCase()) problems.integrity.push(`${letter}: "${term}" does not start with ${letter}`);
      if (seen.has(term)) problems.integrity.push(`${letter}: duplicate "${term}"`);
      seen.add(term);
      allTerms.push(term);
      if (blocked.has(term)) problems.sensitivity.push(`${letter}: "${term}" is on the blocked list`);
    }
    totalAccepted += accepted.length;
  }
  for (const letter of freeSkips) {
    if (!LETTERS.includes(letter)) problems.integrity.push(`${letter}: free skip is not a letter`);
  }
  if (!/^[a-z][a-z0-9-]*$/.test(String(category.id || ""))) problems.integrity.push("id is not kebab-case");
  if (prompts.some((prompt) => prompt.id === category.id)) problems.integrity.push(`id "${category.id}" already ships`);
  if (String(category.title || "").trim().length < 2) problems.integrity.push("title is missing");
  if (String(category.subtitle || "").trim().length < 10) problems.integrity.push("subtitle is too short to fix a boundary");

  result.push({
    id: "G1",
    title: "Schema and data integrity",
    metric: "problems",
    value: problems.integrity.length,
    op: "==",
    threshold: 0,
    status: problems.integrity.length === 0 ? "PASS" : "FAIL",
    detail: problems.integrity.slice(0, 6).join("; ") || "letters, skips and answers consistent (clues not generated: n/a)"
  });

  const playableOk = playable.length >= values.minPlayableLetters;
  const skipOk = freeSkips.size <= values.maxFreeSkipLetters;
  const volumeOk = totalAccepted >= values.minTotalAccepted;
  result.push({
    id: "G2",
    title: "Letter playability",
    metric: "playable letters / free skips / answers",
    value: `${playable.length} / ${freeSkips.size} / ${totalAccepted}`,
    op: ">=",
    threshold: `>=${values.minPlayableLetters} / <=${values.maxFreeSkipLetters} / >=${values.minTotalAccepted}`,
    status: playableOk && skipOk && volumeOk ? "PASS" : "FAIL",
    detail: !playableOk
      ? `only ${playable.length} playable letters`
      : !skipOk
        ? `${freeSkips.size} free skips`
        : !volumeOk
          ? `only ${totalAccepted} answers`
          : "playable"
  });

  const candidateSet = new Set(allTerms);
  const others = answerSets(prompts.filter((prompt) => prompt.id !== category.id));
  let worst = { id: null, value: 0 };
  for (const other of others) {
    const exempt = other.id === category.id || (category.parents || []).includes(other.id) || other.parents.includes(category.id);
    const value = jaccard(candidateSet, other.set);
    if (!exempt && value > worst.value) worst = { id: other.id, value };
  }
  result.push({
    id: "G3",
    title: "Overlap with shipped categories",
    metric: "max Jaccard",
    value: worst.value.toFixed(3),
    op: "<=",
    threshold: values.maxJaccard,
    status: worst.value <= values.maxJaccard ? "PASS" : "FAIL",
    detail: worst.id ? `closest: ${worst.id}` : "no overlap"
  });

  const sample = negativeSample({
    prompts,
    id: category.id,
    categoryId: category.id,
    sampleSize: values.sampleSize,
    seed: values.negativesSeed
  });
  let rejected = 0;
  const leaked = [];
  for (const item of sample) {
    // The game's own validator decides whether the candidate would accept it.
    const verdict = game.validateAnswer(candidate, item.letter, item.term);
    if (verdict.ok) {
      leaked.push(`${item.term} (${item.category})`);
    } else {
      rejected += 1;
    }
  }
  const rejectionRate = sample.length ? rejected / sample.length : 1;
  result.push({
    id: "G4",
    title: "Cross-category negatives rejected",
    metric: "rejection rate %",
    value: (rejectionRate * 100).toFixed(1),
    op: ">=",
    threshold: values.minRejectionRate * 100,
    status: rejectionRate >= values.minRejectionRate ? "PASS" : "FAIL",
    detail: `${rejected}/${sample.length} rejected${leaked.length ? `; accepted ${leaked.slice(0, 4).join(", ")}` : ""}`
  });

  result.push({
    id: "G5",
    title: "Sensitivity screen",
    metric: "flagged terms",
    value: problems.sensitivity.length,
    op: "==",
    threshold: 0,
    status: problems.sensitivity.length === 0 ? "PASS" : "FAIL",
    detail:
      problems.sensitivity.slice(0, 4).join("; ") ||
      "structural screen only (blocked list + well-formed words); a human still reads every term"
  });

  const depth = playable.length ? totalAccepted / playable.length : 0;
  const stars = depth >= values.depthFor3Stars ? 3 : depth >= values.depthFor2Stars ? 2 : 1;
  const difficulty = { stars, label: stars === 3 ? "hard" : stars === 2 ? "medium" : "easy", depth: Number(depth.toFixed(2)), playableLetters: playable.length };
  result.push({
    id: "G7",
    title: "Difficulty rating",
    metric: "stars (answer depth per playable letter)",
    value: stars,
    op: ">=",
    threshold: 1,
    status: stars >= 1 && stars <= 3 ? "PASS" : "FAIL",
    detail: `${difficulty.label}: ${difficulty.depth} answers per playable letter`
  });

  return {
    gates: result,
    passed: result.every((gate) => gate.status === "PASS"),
    difficulty,
    playableLetters: playable.length,
    freeSkips: freeSkips.size,
    totalAccepted,
    overlap: worst,
    negatives: { sample: sample.length, rejected, rate: rejectionRate },
    candidate
  };
}

/**
 * Propose categories: ideas first, then per-letter data, then the gates. A pass
 * becomes a pending `new-category` proposal with status "needs-review".
 */
export async function createCategories({ client, store, game, prompts, config, count = 3, draftDir = null, log = null }) {
  const role = "creator";
  const summary = { role, ideas: 0, generated: 0, passed: 0, rejected: 0, requests: 0, failed: 0, proposals: [], drafts: [] };
  if (!(config.roles?.creator?.models || []).length) {
    summary.skipped = "creator has no model in config/llm.json";
    return summary;
  }
  const gates = loadCreatorGates(config.creator || {});
  const dir = draftDir || config.draftDir || "out/drafts";

  const ideasResult = await client.call(role, {
    messages: ideaMessages({ count, existing: prompts }),
    schema: "ideas",
    meta: { step: "ideas" }
  });
  summary.requests += 1;
  if (!ideasResult?.ok) {
    summary.failed += 1;
    summary.error = ideasResult?.error || "no result";
    return summary;
  }
  const ideas = (ideasResult.data?.ideas || []).slice(0, count);
  summary.ideas = ideas.length;

  for (const idea of ideas) {
    const generated = await client.call(role, {
      messages: categoryMessages({ idea, existing: prompts }),
      schema: "category",
      meta: { step: "category", idea: idea.id }
    });
    summary.requests += 1;
    if (!generated?.ok) {
      summary.failed += 1;
      log?.("creator.failed", { id: idea.id, error: generated?.error ?? "no result" });
      continue;
    }
    summary.generated += 1;
    const category = { ...generated.data, id: generated.data?.id || idea.id };
    const evaluation = evaluateCategory({ category, game, prompts, gates, blockedTerms: config.creator?.blockedTerms || [] });
    const draft = {
      id: category.id,
      title: category.title,
      subtitle: category.subtitle,
      idea,
      category,
      gates: evaluation.gates,
      difficulty: evaluation.difficulty,
      metrics: { playableLetters: evaluation.playableLetters, freeSkips: evaluation.freeSkips, totalAccepted: evaluation.totalAccepted, overlap: evaluation.overlap, negatives: evaluation.negatives },
      gateSource: gates.source,
      status: evaluation.passed ? "needs-review" : "rejected"
    };
    writeJson(`${dir}/${category.id}.json`, draft);
    summary.drafts.push({ id: category.id, path: `${dir}/${category.id}.json`, status: draft.status });

    if (!evaluation.passed) {
      summary.rejected += 1;
      log?.("creator.rejected", {
        id: category.id,
        failing: evaluation.gates.filter((gate) => gate.status !== "PASS").map((gate) => gate.id)
      });
      continue;
    }

    store.insertProposal({
      kind: "new-category",
      category_id: category.id,
      letter: null,
      term: category.id,
      action: "review",
      status: "pending",
      provenance: {
        category: category.title,
        display: category.title,
        subtitle: category.subtitle,
        idea,
        proposal: draft,
        status: "needs-review",
        difficulty: evaluation.difficulty,
        gates: evaluation.gates,
        gateSource: gates.source,
        freeSkipLetters: category.freeSkipLetters || [],
        letters: evaluation.playableLetters
      }
    });
    summary.passed += 1;
    summary.proposals.push(category.id);
    log?.("creator.proposed", { id: category.id, stars: evaluation.difficulty.stars });
  }
  return summary;
}
