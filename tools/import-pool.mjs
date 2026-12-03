#!/usr/bin/env node
/*
 * POOL IMPORT — derive a category's answers from a real lexicon instead of
 * remembering them.
 *
 *   node tools/import-pool.mjs --category=animals --root=animal.n.01 [--apply] [--prune]
 *
 * Source: WordNet 3.0 (Princeton, WordNet licence) through the wordnet-db
 * package. Every noun under the root, transitively, contributes its single-word
 * lemmas; a word survives if the game's own dictionary can spell it and it is
 * not a collective, abstract or product-class term.
 *
 * --apply  merge the surviving words into atoz.html's accepted lists.
 * --prune  remove accepted words the curated lists reject, so an earlier run
 *          that merged a myth or a product class can be corrected in place.
 *          It only ever touches STOP and PRECISION words: a hand-curated answer
 *          that happens to be missing from the dictionary stays put.
 *
 * Both write the same way: one array literal per letter is located with a
 * scanner and spliced, so the { accepted: [...] } and entry([...], "clue")
 * shapes in the file need no special cases, and a free-skip letter (no answers,
 * no clues) is never touched.
 */
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PAGE = join(ROOT, "atoz.html");

const arg = (name, fallback = null) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
};
const CATEGORY = arg("category", "animals");
const ROOT_SYNSET = arg("root", "animal.n.01");
const APPLY = process.argv.includes("--apply");
const PRUNE = process.argv.includes("--prune");

/* ---- what is not an answer ----------------------------------------------- */

// Collective, abstract and role terms: true hyponyms of the root that nobody
// types when asked to name a specimen.
const STOP = new Set(`animal animals creature creatures beast beasts critter critters pet pets livestock stock game
  brood offspring young adult male female mutant hybrid crossbreed mongrel stray pest pests predator prey
  herbivore carnivore omnivore invertebrate vertebrate biped quadruped domestic wild captive feral varmint
  vermin scavenger fauna fetus foetus embryo feeder quarry pacer pacemaker queen`.split(/\s+/));

// Curated rejections: myths, materials and food/product classes that WordNet
// files under the root but which are not specimens of it.
const PRECISION = new Set(`yggdrasil flora vegetation plant plants vegetable vegetables produce greenery crop crops
  timber lumber firewood wood hay straw fodder forage silage mulch compost thatch`.split(/\s+/));

const dict = new Set(
  readFileSync(join(ROOT, "tools", "data", "words_alpha.txt"), "utf8")
    .split(/\r?\n/)
    .map((w) => w.trim().toLowerCase())
    .filter(Boolean)
);
const normalize = (v) => String(v).toLowerCase().replace(/[^a-z0-9]/g, "");
const usable = (word) => /^[a-z]{3,}$/.test(word) && dict.has(word) && !STOP.has(word) && !PRECISION.has(word);

/* ---- WordNet ------------------------------------------------------------- */

function loadSynsets() {
  const synsets = new Map();
  const text = readFileSync(join(ROOT, "node_modules", "wordnet-db", "dict", "data.noun"), "utf8");
  for (const line of text.split(/\r?\n/)) {
    if (!line || line.startsWith("  ")) continue;
    const head = line.split("|")[0].trim();
    const tok = head.split(/\s+/);
    if (tok[2] !== "n") continue;
    const wCnt = parseInt(tok[3], 16);
    if (!Number.isFinite(wCnt) || wCnt < 1) continue;
    let i = 4;
    const lemmas = [];
    for (let k = 0; k < wCnt && i + 1 < tok.length; k += 1) {
      lemmas.push(tok[i]);
      i += 2;
    }
    const pCnt = parseInt(tok[i], 16) || 0;
    i += 1;
    const hypernyms = [];
    for (let k = 0; k < pCnt && i + 3 < tok.length; k += 1) {
      const symbol = tok[i];
      const target = tok[i + 1];
      i += 4;
      if (symbol === "@" || symbol === "@i") hypernyms.push(target);
    }
    synsets.set(tok[0], { lemmas, hypernyms });
  }
  return synsets;
}

function lemmasUnder(synsets, name) {
  const children = new Map();
  for (const [offset, syn] of synsets) {
    for (const parent of syn.hypernyms) {
      if (!children.has(parent)) children.set(parent, []);
      children.get(parent).push(offset);
    }
  }
  // The same lemma can name several synsets; descend from the busiest one.
  const root = [...synsets.entries()]
    .filter(([, s]) => s.lemmas.includes(name))
    .map(([offset]) => offset)
    .sort((a, b) => (children.get(b) || []).length - (children.get(a) || []).length)[0];
  if (!root) throw new Error(`WordNet has no synset for ${name}`);

  const lemmas = new Set();
  const seen = new Set([root]);
  const queue = [root];
  while (queue.length) {
    const offset = queue.shift();
    for (const lemma of synsets.get(offset).lemmas) lemmas.add(lemma);
    for (const child of children.get(offset) || []) {
      if (seen.has(child)) continue;
      seen.add(child);
      queue.push(child);
    }
  }
  return { lemmas, count: seen.size };
}

/* ---- the page ------------------------------------------------------------ */

// The array that a letter line holds, whatever wraps it. Scans brackets and
// quotes, so a clue containing a bracket or quote cannot end it early.
function arraySpan(line) {
  const start = line.indexOf("[");
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < line.length; i += 1) {
    const ch = line[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "[") depth += 1;
    else if (ch === "]") {
      depth -= 1;
      if (depth === 0) return { start, end: i + 1 };
    }
  }
  return null;
}

const formatList = (list) => JSON.stringify(list).replace(/","/g, '", "');

function promptBlock(html) {
  const start = html.indexOf(`id: "${CATEGORY}"`);
  if (start < 0) throw new Error(`prompt ${CATEGORY} not found`);
  const lettersAt = html.indexOf("letters: {", start);
  if (lettersAt < 0) throw new Error("letters block not found");
  const end = html.indexOf("freeSkipLetters", lettersAt);
  const free = (html.slice(start, lettersAt).match(/freeSkipLetters:\s*\[(.*?)\]/) || [])[1] || "";
  return {
    lettersAt,
    end: end < 0 ? html.length : end,
    freeLetters: new Set(free.split(/[^A-Z]+/).filter(Boolean)),
  };
}

// One pass over the prompt's letter lines: append what is missing (--apply) and
// drop what the rules reject (--prune), keeping any word a nudge or reveal uses.
function rewriteLetters(block, pool) {
  let added = 0;
  const dropped = [];
  const lines = block.split("\n").map((line) => {
    const letter = /^\s*([A-Z]): /.exec(line)?.[1];
    const span = letter && arraySpan(line);
    if (!letter || !span) return line;
    const current = JSON.parse(line.slice(span.start, span.end));
    if (!Array.isArray(current) || !current.length) return line; // free-skip cell
    if (current.some((word) => typeof word !== "string")) return line;

    const protectedWords = new Set();
    for (const m of line.matchAll(/\b(?:nudge|reveal|hint):\s*"([^"]*)"/g)) protectedWords.add(normalize(m[1]));

    let next = current;
    if (PRUNE) {
      next = next.filter((word) => {
        const low = word.toLowerCase();
        if (protectedWords.has(normalize(low))) return true;
        if (!STOP.has(low) && !PRECISION.has(low)) return true;
        dropped.push(`${letter}:${word}`);
        return false;
      });
    }
    if (APPLY) {
      const have = new Set(next.map(normalize));
      const extra = (pool[letter] || []).filter((word) => !have.has(normalize(word)));
      if (extra.length) {
        added += extra.length;
        next = [...next, ...extra];
      }
    }
    if (next.length === current.length) return line;
    return line.slice(0, span.start) + formatList(next) + line.slice(span.end);
  });
  return { text: lines.join("\n"), added, dropped };
}

/* ---- run ----------------------------------------------------------------- */

const synsets = loadSynsets();
const { lemmas, count } = lemmasUnder(synsets, ROOT_SYNSET.split(".")[0]);
const words = [...new Set([...lemmas].map((w) => w.toLowerCase()))].filter(usable);

const pool = {};
for (const word of words) {
  const L = word[0].toUpperCase();
  (pool[L] ||= []).push(word);
}
for (const L of Object.keys(pool)) pool[L].sort();

mkdirSync(join(ROOT, "data", "pools"), { recursive: true });
writeFileSync(
  join(ROOT, "data", "pools", `${CATEGORY}.json`),
  `${JSON.stringify({ category: CATEGORY, source: "WordNet 3.0 (Princeton), via wordnet-db", root: ROOT_SYNSET, words: pool }, null, 2)}\n`
);

const perLetter = Object.entries(pool).map(([L, list]) => `${L}${list.length}`).join(" ");
console.log(`${CATEGORY}: ${synsets.size} synsets scanned, ${count} under ${ROOT_SYNSET}, ${words.length} usable words`);
console.log(`per letter: ${perLetter}`);
console.log(`pool written to data/pools/${CATEGORY}.json`);

if (APPLY || PRUNE) {
  const html = readFileSync(PAGE, "utf8");
  const { lettersAt, end, freeLetters } = promptBlock(html);
  for (const L of freeLetters) delete pool[L];
  const { text, added, dropped } = rewriteLetters(html.slice(lettersAt, end), pool);
  writeFileSync(PAGE, html.slice(0, lettersAt) + text + html.slice(end));
  if (APPLY) console.log(`merged ${added} new answers into atoz.html`);
  if (PRUNE) console.log(`pruned ${dropped.length}${dropped.length ? `: ${dropped.join(", ")}` : ""}`);
} else {
  console.log("dry run: pass --apply to merge, --prune to drop rejected words");
}
