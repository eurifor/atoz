/*
 * WordNet 3.0 reader for the lexicon pipeline.
 *
 * Reads the Princeton data files shipped by wordnet-db and exposes the noun
 * hypernym DAG: synsets by id, synsets by lemma, ancestor walks up and subtree
 * walks down. No dependency, no writes, offsets prefixed by part of speech
 * because WordNet offsets are only unique within a file.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "../prompts.mjs";

const POS_FILES = { n: "data.noun", v: "data.verb", a: "data.adj", r: "data.adv" };
const MAX_DEPTH = 14;
let cache = null;

export function loadWordNet() {
  if (cache) return cache;
  const dir = join(ROOT, "node_modules", "wordnet-db", "dict");
  const synsets = new Map();
  const byLemma = new Map();
  const children = new Map();
  for (const [pos, file] of Object.entries(POS_FILES)) {
    const text = readFileSync(join(dir, file), "utf8");
    for (const line of text.split("\n")) {
      if (!line || line.startsWith("  ")) continue;
      const bar = line.indexOf("|");
      const toks = line.slice(0, bar < 0 ? undefined : bar).trim().split(/\s+/);
      const wordCount = Number(toks[3]);
      if (!Number.isFinite(wordCount)) continue;
      const lemmas = [];
      for (let i = 0; i < wordCount; i += 1) {
        const word = toks[4 + i * 2];
        if (word) lemmas.push(word.replace(/_/g, " ").toLowerCase());
      }
      const ptrAt = 4 + wordCount * 2;
      const ptrCount = Number(toks[ptrAt]) || 0;
      const hypernyms = [];
      // A pointer is four tokens: symbol, target offset, target pos, source
      // ("@ 02106058 n 0000"). The offset is the second one; reading the third
      // gave every edge the target "nn", which emptied the noun tree.
      for (let i = 0; i < ptrCount; i += 1) {
        const symbol = toks[ptrAt + 1 + i * 4];
        const target = toks[ptrAt + 2 + i * 4];
        if ((symbol === "@" || symbol === "@i") && target && target !== "00000000") hypernyms.push(`${pos}${target}`);
      }
      const id = `${pos}${toks[0]}`;
      synsets.set(id, { id, pos, lemmas, hypernyms });
      for (const lemma of lemmas) {
        if (!byLemma.has(lemma)) byLemma.set(lemma, new Set());
        byLemma.get(lemma).add(id);
      }
      for (const up of hypernyms) {
        if (!children.has(up)) children.set(up, new Set());
        children.get(up).add(id);
      }
    }
  }
  cache = { synsets, byLemma, children };
  return cache;
}

export function synsetIds(wn, lemma) {
  return wn.byLemma.get(String(lemma).toLowerCase()) || new Set();
}

export function ancestors(wn, id, maxDepth = MAX_DEPTH) {
  const seen = new Set();
  let frontier = [id];
  for (let depth = 0; depth < maxDepth && frontier.length; depth += 1) {
    const next = [];
    for (const current of frontier) {
      for (const up of wn.synsets.get(current)?.hypernyms || []) {
        if (seen.has(up) || up === id) continue;
        seen.add(up);
        next.push(up);
      }
    }
    frontier = next;
  }
  return seen;
}

/* Is `word` a (transitive) hyponym of any synset whose lemma is `rootLemma`? */
export function isKindOf(wn, word, rootLemma, maxDepth = MAX_DEPTH) {
  const roots = synsetIds(wn, rootLemma);
  if (!roots.size) return false;
  for (const id of synsetIds(wn, word)) {
    if (roots.has(id)) return true;
    for (const up of ancestors(wn, id, maxDepth)) if (roots.has(up)) return true;
  }
  return false;
}

/* Every lemma in the subtree below a root lemma, with the depth it was found at. */
export function subtree(wn, rootLemma, maxDepth = MAX_DEPTH) {
  const roots = [...synsetIds(wn, rootLemma)];
  const out = new Map();
  const seen = new Set(roots);
  let frontier = roots.map((id) => ({ id, depth: 0 }));
  while (frontier.length) {
    const next = [];
    for (const { id, depth } of frontier) {
      const node = wn.synsets.get(id);
      if (!node) continue;
      for (const lemma of node.lemmas) {
        if (!out.has(lemma) || out.get(lemma) > depth) out.set(lemma, depth);
      }
      if (depth >= maxDepth) continue;
      for (const child of wn.children.get(id) || []) {
        if (seen.has(child)) continue;
        seen.add(child);
        next.push({ id: child, depth: depth + 1 });
      }
    }
    frontier = next;
  }
  return out;
}

/* Does a lemma exist at all, and in which parts of speech? */
export function posOf(wn, word) {
  return [...synsetIds(wn, word)].map((id) => wn.synsets.get(id).pos);
}
