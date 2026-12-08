#!/usr/bin/env node
/*
 * PHASE 0 — trace obvious misses through the shipped matcher.
 *
 *   node tools/obvious-misses.mjs                      # tests/obvious-misses.txt
 *   node tools/obvious-misses.mjs my-misses.txt
 *   node tools/obvious-misses.mjs --json
 *
 * One entry per line: category | letter | answer
 * Blank lines and lines starting with "#" are ignored.
 *
 * For every entry this prints the trace the diagnosis needs: the normalized
 * form, whether the first letter matched, which list or rule was consulted and
 * why the answer was rejected. Then it classifies the entry:
 *
 *   a  matching/normalization bug — the answer is the same thing as an accepted
 *      answer written differently, so the matcher should already know it
 *   b  answer missing from the category data — a real member the list lacks
 *   c  not actually valid — wrong letter, wrong category, or not a word
 *   b? needs a human: a real-looking word the tool cannot place (no WordNet
 *      root for the category, a name the dictionary lacks), so it does not guess
 *   ok the shipped matcher already accepts it (a stale entry, not a miss)
 *   ?  the line cannot be judged: unknown category or letter
 *
 * The classification is evidence, not authority. (a) is the only class this
 * tool lets you change in core: it is proved by a loose key, not by opinion.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT, loadGame, parseArgs } from "./prompts.mjs";
import { loadWordNet, isKindOf, synsetIds } from "./lexicon/wordnet.mjs";
import { loadDictionary } from "./spell.mjs";

const { flags, rest } = parseArgs();
const asJson = flags.has("--json");
const filePath = rest[0] || join(ROOT, "tests", "obvious-misses.txt");

let text;
try {
  text = readFileSync(filePath, "utf8");
} catch (err) {
  console.error(`Cannot read ${filePath.replace(ROOT, ".")}: ${err.code || err.message}`);
  console.error("One entry per line: category | letter | answer");
  process.exit(2);
}

const game = loadGame();
const { prompts, validateAnswer, normalize, wordVariants, isAccepted, startsWithLetter, autocorrectAnswer, nearMiss } = game;
const byId = new Map(prompts.map((p) => [p.id, p]));
const wn = loadWordNet();
const dict = loadDictionary();

/* WordNet roots per category, read from the lexicon's own category file so the
 * tool and the build agree; the small map below covers categories that file
 * does not reach. A category with no root is honest about it instead of guessed. */
const ROOTS = {
  animals: ["animal"],
  plants: ["plant"],
  instruments: ["musical instrument", "instrument"],
  kitchen: ["kitchen utensil", "utensil", "appliance", "container"],
  jobs: ["occupation", "job"],
  foods: ["food"],
  drinks: ["beverage", "drink"],
  birds: ["bird"],
  sealife: ["aquatic vertebrate", "fish", "mollusk"],
  insects: ["insect"],
  countries: ["country"]
};
const rootsFor = (() => {
  const fromFile = {};
  try {
    const yaml = JSON.parse(readFileSync(join(ROOT, "lexicon", "categories.yaml"), "utf8"));
    for (const category of yaml.categories || []) {
      const roots = (category.rules || []).filter((rule) => rule.type === "wordnet" && rule.root).map((rule) => String(rule.root).toLowerCase());
      if (roots.length) fromFile[category.id] = [...new Set(roots)];
    }
  } catch {
    /* the file is optional: the map above still answers for the pilot set */
  }
  return (id) => (fromFile[id] ? { roots: fromFile[id], source: "categories.yaml" } : { roots: ROOTS[id] || [], source: "built-in" });
})();

/* Looser than the matcher on purpose: everything a player expects the game to
 * treat as the same answer (article, and/&, hyphen, one-vs-two words, St/Saint,
 * possessive, plural) with the matcher's own normaliser underneath. A key that
 * matches an accepted answer here, while validateAnswer rejected it, is proof of
 * a class (a) gap. */
const looseKey = (value) => {
  let key = normalize(value)
    .replace(/^(the|a|an) /, "")
    .replace(/ and /g, " ")
    .replace(/^(st) /, "saint ")
    .replace(/^(ste) /, "sainte ")
    .replace(/^(mt) /, "mount ")
    .replace(/^(ft) /, "fort ")
    .replace(/[\s-]/g, "");
  if (key.length > 3 && key.endsWith("s") && !key.endsWith("ss")) key = key.slice(0, -1);
  return key;
};

/* Every token known, or the answer is not an ordinary English word. A capital in
 * the source is a name ("Zanzibar", "MRI"): the dictionary deliberately has
 * neither, so that reads as "a human decides", never as nonsense. */
const wordStatus = (answer) => {
  const tokens = normalize(answer).split(" ").filter((token) => token.length > 1);
  if (!tokens.length) return "unknown";
  const missing = tokens.filter((token) => !dict.words.has(token) && !dict.allow.has(token) && synsetIds(wn, token).size === 0);
  if (!missing.length) return "known";
  const capitalised = (String(answer).match(/\b[A-Z][A-Za-z'-]*/g) || []).length > 0;
  return capitalised ? "name" : "unknown";
};

const parseRows = (input) => {
  const rows = [];
  input.split(/\r?\n/).forEach((line, index) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) return;
    const cells = trimmed.split("|").map((cell) => cell.trim());
    if (cells.length !== 3) {
      rows.push({ line: index + 1, raw: trimmed, klass: "?", why: "not category | letter | answer" });
      return;
    }
    rows.push({ line: index + 1, promptId: cells[0], letter: cells[1].toUpperCase(), answer: cells[2] });
  });
  return rows;
};

const trace = (row) => {
  const { promptId, letter, answer } = row;
  const normalized = normalize(answer);
  const entry = {
    ...row,
    normalized,
    firstLetter: null,
    data: null,
    checked: null,
    reason: null,
    autocorrect: null,
    nearMiss: null,
    roots: null,
    klass: "?",
    why: ""
  };
  const prompt = byId.get(promptId);
  if (!prompt) {
    entry.reason = "unknown";
    entry.why = `no category "${promptId}" in the game`;
    return entry;
  }
  if (!prompt.letters || !prompt.letters[letter]) {
    entry.reason = "unknown";
    entry.why = `no letter ${letter} in ${promptId}`;
    return entry;
  }
  const data = prompt.letters[letter];
  const accepted = Array.isArray(data.accepted) ? data.accepted : [];
  const freeSkip = (prompt.freeSkipLetters || []).includes(letter);
  const { roots, source } = rootsFor(prompt.id);
  entry.data = { accepted: accepted.length, freeSkip };
  entry.roots = roots.length ? `${roots.join("/")} (${source})` : "none";
  entry.firstLetter = startsWithLetter(answer, letter);
  entry.checked = `curated ${promptId}/${letter} accepted[${accepted.length}]${freeSkip ? ", free skip" : ""}; no lexicon shard`;
  entry.autocorrect = autocorrectAnswer(prompt, letter, answer);
  entry.nearMiss = nearMiss(prompt, letter, answer);

  const verdict = validateAnswer(prompt, letter, answer);
  entry.reason = verdict.reason;

  if (verdict.ok) {
    entry.klass = "ok";
    entry.why = `shipped matcher already accepts it${verdict.via ? ` via ${verdict.via}` : ""}`;
    return entry;
  }
  if (verdict.reason === "empty") {
    entry.klass = "c";
    entry.why = "nothing left after normalisation";
    return entry;
  }
  if (!entry.firstLetter) {
    entry.klass = "c";
    entry.why = `does not begin with ${letter} ("${normalized}")`;
    return entry;
  }

  // Same thing, written the way a player writes it: proof of a matcher gap.
  const target = looseKey(answer);
  const sibling = accepted.find((word) => looseKey(word) === target);
  if (sibling) {
    entry.klass = "a";
    entry.why = `wording variant of accepted "${sibling}" (loose key "${target}")`;
    return entry;
  }

  // Listed, but under another letter of the same category: a data bug, not a
  // matching bug — the answer has the wrong shape for this cell.
  for (const [otherLetter, otherData] of Object.entries(prompt.letters)) {
    if (otherLetter === letter || !otherData || !Array.isArray(otherData.accepted)) continue;
    if (isAccepted(otherData, normalized)) {
      entry.klass = "b";
      entry.why = `listed under ${promptId}/${otherLetter}, not ${letter} — data, not matching`;
      return entry;
    }
  }

  // A list that holds proper nouns (countries, cities) is not in WordNet's noun
  // tree, so "not a kind of root" there is not evidence of anything.
  const nameBased = accepted.some((word) => /^[A-Z]/.test(word));

  const isMember = roots.some((root) => isKindOf(wn, normalized, root));
  // The umbrella word is the category, not one of its members: animal.n.01's own
  // lemmas are animal, beast, creature, fauna. WordNet says "kind of animal" for
  // all of them, and accepting one would answer the category with its own name.
  const isRootSelf = roots.some((root) => {
    const rootIds = synsetIds(wn, root);
    return [...synsetIds(wn, normalized)].some((id) => rootIds.has(id));
  });
  if (isMember && isRootSelf) {
    entry.klass = "c";
    entry.why = `the category's own umbrella word (a lemma of ${roots.join("/")}), not one of its members`;
    return entry;
  }
  if (isMember) {
    entry.klass = "b";
    entry.why = `WordNet: a kind of ${roots.join("/")}, absent from ${promptId}/${letter}`;
    return entry;
  }
  if (nameBased && roots.length) {
    entry.klass = "b?";
    entry.why = `real-looking word and ${promptId} holds proper nouns, so WordNet cannot rule it out — needs a human`;
    return entry;
  }

  const word = wordStatus(answer);
  if (word === "name") {
    entry.klass = "b?";
    entry.why = `the dictionary lacks part of it (a name or a coinage); no WordNet root places it — needs a human`;
    return entry;
  }
  if (word === "unknown") {
    entry.klass = "c";
    entry.why = `not a word: the dictionary and WordNet both lack "${normalized}"`;
    return entry;
  }
  if (!roots.length) {
    entry.klass = "b?";
    entry.why = `real word, but "${promptId}" has no WordNet root, so category membership cannot be measured — needs a human`;
    return entry;
  }

  entry.klass = "c";
  entry.why = `real word, not a kind of ${roots.join("/")}`;
  return entry;
};

const rows = parseRows(text).map((row) => (row.promptId ? trace(row) : row));
const counts = rows.reduce((acc, row) => ((acc[row.klass] = (acc[row.klass] || 0) + 1), acc), {});

if (asJson) {
  console.log(JSON.stringify({ file: filePath, entries: rows.length, counts, rows }, null, 2));
  process.exit(0);
}

console.log(`\nPHASE 0 — obvious misses (${filePath.replace(ROOT, ".")}, ${rows.length} entries)\n`);
for (const row of rows) {
  if (!row.promptId) {
    console.log(`line ${row.line}: "${row.raw}" — ${row.why}  (?)`);
    continue;
  }
  console.log(`(${row.klass}) ${row.promptId}/${row.letter} "${row.answer}"`);
  console.log(`        normalized: "${row.normalized}"`);
  console.log(`        first letter ${row.letter}: ${row.firstLetter === null ? "n/a" : row.firstLetter ? "match" : "no"}`);
  console.log(`        checked: ${row.checked || `nothing — ${row.why}`}`);
  console.log(`        roots: ${row.roots || "n/a"}`);
  console.log(`        rejected: ${row.reason || "n/a"}${row.autocorrect ? ` · autocorrect would give "${row.autocorrect}"` : ""}${row.nearMiss ? " · near-miss leash would fire" : ""}`);
  console.log(`        why: ${row.why}`);
}

const table = [
  ["(a) matching/normalization bug", counts.a || 0, "fix in core, with tests"],
  ["(b) answer missing from data", counts.b || 0, "report; a data question for you"],
  ["(c) not actually valid", counts.c || 0, "no change"],
  ["(b?) needs a human", counts["b?"] || 0, "real-looking word the tool cannot place"],
  ["(ok) already accepted", counts.ok || 0, "stale entry, not a miss"],
  ["(?) unjudgeable", counts["?"] || 0, "bad category/letter or bad line"]
];
console.log("");
for (const [label, n, note] of table) console.log(`${String(n).padStart(4)}  ${label.padEnd(34)} ${note}`);

const list = (klass, title) => {
  const hit = rows.filter((row) => row.klass === klass);
  console.log(`\n${title} (${hit.length}):`);
  if (!hit.length) console.log("  none");
  for (const row of hit) console.log(`  ${row.promptId}/${row.letter} "${row.answer}" — ${row.why}`);
};
list("a", "(a) to fix in the core matcher");
list("b", "(b) missing from the category data");
list("b?", "(b?) needs your call");
