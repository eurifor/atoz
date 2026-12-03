#!/usr/bin/env node
/*
 * POOL IMPORT — derive a category's answers from a real lexicon instead of
 * remembering them.
 *
 *   node tools/import-pool.mjs --category=animals --root=animal.n.01 [--apply]
 *
 * Source: WordNet 3.0 (Princeton, WordNet licence) through the wordnet-db
 * package. We take every noun that is a hyponym of the root, transitively, keep
 * the single-word lemmas that the game's own dictionary can spell, drop the
 * abstract and collective terms a player would not type as "an animal", and
 * write the result to data/pools/<category>.json.
 *
 * --apply merges the new words into atoz.html's accepted lists for letters that
 * already have clues. Free-skip letters are left alone: their cells have no
 * clues, and filling one would break that product rule silently.
 */
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const arg = (name, fallback = null) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
};
const CATEGORY = arg("category", "animals");
const ROOT_SYNSET = arg("root", "animal.n.01");
const APPLY = process.argv.includes("--apply");

// Collective, abstract and class terms: true hyponyms of "animal" that no one
// types when asked to name an animal.
const STOP = new Set(
  ("animal animals creature creatures beast beasts critter critters pet pets livestock stock game brood offspring young adult male female " +
    "mutant hybrid crossbreed mongrel stray pest pests predator prey herbivore carnivore omnivore invertebrate vertebrate biped quadruped " +
    "domestic wild captive feral varmint vermin scavenger fauna fetus foetus embryo feeder quarry pacer pacemaker queen").split(" ")
);

const dict = new Set(readFileSync(join(ROOT, "tools", "data", "words_alpha.txt"), "utf8").split(/\r?\n/).map((w) => w.trim().toLowerCase()).filter(Boolean));
const html = readFileSync(join(ROOT, "atoz.html"), "utf8");

/* ---- WordNet ------------------------------------------------------------- */
const dataPath = join(ROOT, "node_modules", "wordnet-db", "dict", "data.noun");
const synsets = new Map();
for (const line of readFileSync(dataPath, "utf8").split(/\r?\n/)) {
  if (!line || line.startsWith("  ")) continue;
  const head = line.split("|")[0].trim();
  if (!head) continue;
  const tok = head.split(/\s+/);
  if (tok[2] !== "n") continue;
  const offset = tok[0];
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
  synsets.set(offset, { lemmas, hypernyms });
}

const children = new Map();
for (const [offset, syn] of synsets) {
  for (const parent of syn.hypernyms) {
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(offset);
  }
}

// Find the root synset by lemma, preferring the one with the most descendants.
const candidates = [...synsets.entries()].filter(([, s]) => s.lemmas.includes(ROOT_SYNSET.split(".")[0]));
if (!candidates.length) throw new Error(`WordNet has no synset for ${ROOT_SYNSET}`);
const rootOffset = candidates
  .map(([offset]) => offset)
  .sort((a, b) => (children.get(b) || []).length - (children.get(a) || []).length)[0];

const seen = new Set([rootOffset]);
const queue = [rootOffset];
const lemmas = new Set();
while (queue.length) {
  const offset = queue.shift();
  for (const lemma of synsets.get(offset)?.lemmas || []) lemmas.add(lemma);
  for (const child of children.get(offset) || []) {
    if (seen.has(child)) continue;
    seen.add(child);
    queue.push(child);
  }
}

const words = [...lemmas]
  .map((lemma) => lemma.toLowerCase())
  .filter((w) => !w.includes("_") && /^[a-z]{3,}$/.test(w) && !STOP.has(w) && dict.has(w));
const unique = [...new Set(words)];

/* ---- merge into the page ------------------------------------------------- */
const pool = {};
for (const word of unique) {
  const L = word[0].toUpperCase();
  if (L === "X") continue; // animals' free-skip letter: left empty on purpose
  (pool[L] ||= []).push(word);
}
for (const L of Object.keys(pool)) pool[L].sort();

mkdirSync(join(ROOT, "data", "pools"), { recursive: true });
const poolPath = join(ROOT, "data", "pools", `${CATEGORY}.json`);
writeFileSync(poolPath, `${JSON.stringify({
  category: CATEGORY,
  source: "WordNet 3.0 (Princeton), via wordnet-db",
  root: ROOT_SYNSET,
  words: pool,
}, null, 2)}\n`);

const normalize = (v) => String(v).toLowerCase().replace(/[^a-z0-9]/g, "");
let added = 0;
if (APPLY) {
  const start = html.indexOf(`id: "${CATEGORY}"`);
  if (start < 0) throw new Error(`prompt ${CATEGORY} not found`);
  const lettersAt = html.indexOf("letters: {", start);
  const end = html.indexOf("freeSkipLetters", lettersAt);
  if (lettersAt < 0 || end < 0) throw new Error("letters block not found");
  const block = html.slice(lettersAt, end);
  const quote = (list) => JSON.stringify(list).replace(/","/g, '", "');
  // A cell with no accepted answers is a free-skip letter: it has no clues, and
  // filling it would silently break that rule. Leave it alone.
  const mergedList = (current, L, have) => {
    if (!current.length) return null;
    const next = (pool[L] || []).filter((w) => !have.has(normalize(w)));
    return next.length ? [...current, ...next] : null;
  };
  // Two shapes live in the file: { accepted: [...] } and entry([...], "clue").
  const patched = block
    .replace(/^(\s*)([A-Z]): \{ accepted: \[(.*?)\],/gm, (line, indent, L, list) => {
      const current = JSON.parse(`[${list}]`);
      const merged = mergedList(current, L, new Set(current.map(normalize)));
      if (!merged) return line;
      added += merged.length - current.length;
      return `${indent}${L}: { accepted: ${quote(merged)},`;
    })
    .replace(/^(\s*)([A-Z]): entry\(\[(.*?)\], ("(?:[^"\\]|\\.)*")\)/gm, (line, indent, L, list, clue) => {
      const current = JSON.parse(`[${list}]`);
      const merged = mergedList(current, L, new Set(current.map(normalize)));
      if (!merged) return line;
      added += merged.length - current.length;
      return `${indent}${L}: entry(${quote(merged)}, ${clue})`;
    });
  writeFileSync(join(ROOT, "atoz.html"), html.slice(0, lettersAt) + patched + html.slice(end));
}

const counts = Object.entries(pool).map(([L, list]) => `${L}${list.length}`).join(" ");
console.log(`${CATEGORY}: ${synsets.size} synsets scanned, ${seen.size} under ${ROOT_SYNSET}, ${unique.length} usable words`);
console.log(`per letter: ${counts}`);
console.log(`pool written to data/pools/${CATEGORY}.json`);
if (APPLY) console.log(`merged ${added} new answers into atoz.html`);
else console.log("dry run: pass --apply to merge");
