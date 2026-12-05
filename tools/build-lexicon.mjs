#!/usr/bin/env node
/*
 * Build the AtoZ recognition lexicon: items -> category assignments -> shards.
 *
 *   node tools/build-lexicon.mjs                 # full build (WordNet + ConceptNet + curated)
 *   node tools/build-lexicon.mjs --no-conceptnet # WordNet + curated only (fast)
 *   node tools/build-lexicon.mjs --out=out/lexicon
 *
 * Deterministic: the version is a hash of the inputs, every shard is hashed, and
 * running twice on the same inputs writes byte-identical shards.
 */
import { createHash } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { createGunzip, gzipSync } from "node:zlib";
import { join } from "node:path";
import { ROOT, loadGame, parseArgs } from "./prompts.mjs";
import { loadWordNet, subtree } from "./lexicon/wordnet.mjs";
import { keysFor } from "./lexicon/normalize.mjs";

const { flags, value } = parseArgs();
const OUT_ROOT = join(ROOT, value("out") || join("out", "lexicon"));
const USE_CONCEPTNET = !flags.has("--no-conceptnet");
const CN_PATH = join(ROOT, value("conceptnet") || join("data", "conceptnet", "conceptnet-assertions-5.7.0.csv.gz"));
const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("");
const MAX_GZIP_SHARD = 300 * 1024;

const ontology = JSON.parse(readFileSync(join(ROOT, "lexicon", "categories.yaml"), "utf8"));
const game = loadGame();
const prompts = game.prompts;

/* ----------------------------------------------------------- categories --- */
const categories = new Map();
for (const cat of ontology.categories) categories.set(cat.id, { ...cat, rules: [...(cat.rules || [])] });
for (const prompt of prompts) {
  const existing = categories.get(prompt.id);
  if (!existing) {
    categories.set(prompt.id, {
      id: prompt.id,
      title: prompt.title,
      subtitle: prompt.subtitle,
      family: "type",
      parents: [],
      status: "existing",
      rules: [{ type: "curated", prompt: prompt.id }],
      freeSkipLetters: prompt.freeSkipLetters || [],
    });
    continue;
  }
  existing.freeSkipLetters = prompt.freeSkipLetters || [];
  if (!existing.rules.some((rule) => rule.type === "curated" && rule.prompt === prompt.id)) {
    existing.rules.push({ type: "curated", prompt: prompt.id });
  }
}
const INCLUDE_DRAFT = flags.has("--include-draft");
const playable = [...categories.values()].filter((cat) =>
  cat.status === "pilot" || cat.status === "existing" || (INCLUDE_DRAFT && cat.status === "needs-review")
);
const playableIds = new Set(playable.map((cat) => cat.id));

/* ---------------------------------------------------------------- items --- */
const items = new Map(); // canonical key -> { label, weight, cats: Map<id, Set<provenance>> }
const addItem = (label, categoryId, weight, provenance) => {
  if (!playableIds.has(categoryId)) return;
  const keys = keysFor(label);
  if (!keys.length) return;
  const key = keys[0];
  let item = items.get(key);
  if (!item) {
    item = { key, label: String(label).trim(), weight: 0, cats: new Map() };
    items.set(key, item);
  }
  if (weight > item.weight) item.weight = weight;
  if (!item.cats.has(categoryId)) item.cats.set(categoryId, new Set());
  item.cats.get(categoryId).add(provenance);
};

const USABLE = /^[a-z][a-z '\-]{1,38}$/;
const usable = (label) => {
  const text = String(label || "").trim();
  if (!USABLE.test(text.toLowerCase())) return false;
  if (text.split(/\s+/).length > 4) return false;
  return keysFor(text).length > 0;
};

/* curated answers: weight 1.0, one source of truth today */
for (const prompt of prompts) {
  for (const [, data] of Object.entries(prompt.letters || {})) {
    for (const answer of data.accepted || []) {
      if (usable(answer)) addItem(answer, prompt.id, 1, `curated:${prompt.id}`);
    }
  }
}

/* WordNet subtree rules */
const wn = loadWordNet();
for (const cat of playable) {
  for (const rule of cat.rules) {
    if (rule.type !== "wordnet") continue;
    const found = subtree(wn, rule.root, Number(rule.depth) || 8);
    for (const [lemma, depth] of found) {
      if (!usable(lemma)) continue;
      const weight = Math.max(0.05, 0.5 - depth * 0.03);
      addItem(lemma, cat.id, weight, `wordnet:${rule.root}@${depth}`);
    }
  }
}

/* ConceptNet assertion stream: relations are matched by (relation, node) */
const cnRules = new Map(); // `${relation}|${node}` -> category ids
for (const cat of playable) {
  for (const rule of cat.rules) {
    if (rule.type !== "conceptnet") continue;
    const key = `${rule.relation}|${rule.node}`;
    if (!cnRules.has(key)) cnRules.set(key, []);
    cnRules.get(key).push({ categoryId: cat.id, rule });
  }
}
const cnStats = { lines: 0, matched: 0, bytes: 0, sha256: null };
const termLabel = (uri) => {
  // /c/en/hot_dog and /c/en/hot_dog/n are the same term; a sense suffix is dropped.
  const match = /^\/c\/en\/([a-z0-9_']+)(?:\/[a-z])?$/.exec(uri);
  return match ? match[1].replace(/_/g, " ") : null;
};

if (USE_CONCEPTNET) {
  if (!existsSync(CN_PATH)) throw new Error(`ConceptNet dump missing: ${CN_PATH}`);
  cnStats.bytes = statSync(CN_PATH).size;
  // Streamed, never loaded whole: hash the compressed bytes as they pass, parse
  // the decompressed lines one at a time.
  const hash = createHash("sha256");
  const file = createReadStream(CN_PATH);
  file.on("data", (chunk) => hash.update(chunk));
  const lines = createInterface({ input: file.pipe(createGunzip()), crlfDelay: Infinity });
  for await (const line of lines) {
    if (!line) continue;
    cnStats.lines += 1;
    // The dump is tab-separated despite the .csv name: uri, relation, start,
    // end, JSON. The JSON field holds commas, so it is never split.
    const fields = line.split("\t");
    if (fields.length < 4) continue;
    const relation = fields[1].replace(/^\/r\//, "");
    const start = fields[2];
    const end = fields[3];
    const targets = cnRules.get(`${relation}|${end}`);
    if (!targets) continue;
    const label = termLabel(start);
    if (!label || !usable(label)) continue;
    const weightMatch = /"weight":\s*([0-9.]+)/.exec(fields[4] || "");
    const edgeWeight = weightMatch ? Number(weightMatch[1]) : 1;
    for (const { categoryId, rule } of targets) {
      cnStats.matched += 1;
      addItem(label, categoryId, Math.min(1, 0.2 + edgeWeight / 10), `conceptnet:${rule.relation}:${rule.node}`);
    }
  }
  cnStats.sha256 = hash.digest("hex");
}

/* ------------------------------------------------- ancestor propagation --- */
const parentsOf = (id) => categories.get(id)?.parents || [];
const withAncestors = (id) => {
  const out = new Set();
  const stack = [...parentsOf(id)];
  while (stack.length) {
    const next = stack.pop();
    if (out.has(next) || next === id) continue;
    out.add(next);
    stack.push(...parentsOf(next));
  }
  return out;
};
for (const item of items.values()) {
  for (const [catId] of [...item.cats]) {
    for (const parent of withAncestors(catId)) {
      if (!playableIds.has(parent)) continue;
      if (!item.cats.has(parent)) item.cats.set(parent, new Set());
      item.cats.get(parent).add(`ancestor:${catId}`);
    }
  }
}

/* ---------------------------------------------------------------- shards -- */
const inputHash = createHash("sha256")
  .update(readFileSync(join(ROOT, "lexicon", "categories.yaml")))
  .update(JSON.stringify(prompts.map((p) => p.id + ":" + Object.values(p.letters || {}).flatMap((d) => d.accepted || []).join("|"))))
  .update(cnStats.sha256 || "no-conceptnet")
  .digest("hex")
  .slice(0, 12);
const version = `v1-${inputHash}`;
const outDir = join(OUT_ROOT, version);
mkdirSync(outDir, { recursive: true });

const shards = [];
for (const cat of playable) {
  for (const letter of LETTERS) {
    const lower = letter.toLowerCase();
    const entries = new Map(); // key -> { label, weight }
    for (const item of items.values()) {
      if (!item.cats.has(cat.id)) continue;
      for (const key of keysFor(item.label)) {
        if (!key.startsWith(lower)) continue;
        const prev = entries.get(key);
        if (!prev || item.weight > prev.weight) entries.set(key, { label: item.label, weight: item.weight });
      }
    }
    if (!entries.size) continue;
    const keys = [...entries.keys()].sort();
    const suggestions = [...entries.entries()]
      .sort((a, b) => b[1].weight - a[1].weight || a[1].label.localeCompare(b[1].label))
      .slice(0, 8)
      .map(([, entry]) => entry.label);
    const dir = join(outDir, cat.id);
    mkdirSync(dir, { recursive: true });
    const body = JSON.stringify({ version, category: cat.id, letter, keys, suggestions });
    const gz = gzipSync(Buffer.from(body), { level: 9 });
    writeFileSync(join(dir, `${letter}.json`), body);
    shards.push({
      category: cat.id,
      letter,
      keys: keys.length,
      bytes: Buffer.byteLength(body),
      gzipBytes: gz.byteLength,
      sha256: createHash("sha256").update(body).digest("hex"),
      path: `${cat.id}/${letter}.json`,
    });
  }
}

/* -------------------------------------------------------------- manifest -- */
const membership = [...items.values()].map((item) => item.cats.size);
const distribution = membership.reduce((acc, n) => ((acc[n] = (acc[n] || 0) + 1), acc), {});
const assignments = [...items.values()].reduce((sum, item) => sum + item.cats.size, 0);
const manifest = {
  version,
  generatedAt: new Date().toISOString(),
  letters: LETTERS,
  sources: [
    { name: "WordNet", version: "3.0 (wordnet-db 3.1.14)", license: "WordNet 3.0 licence", sha256: null },
    { name: "ConceptNet assertions", version: "5.7.0 (2019)", license: "CC BY-SA 4.0", sha256: cnStats.sha256, bytes: cnStats.bytes, edges: cnStats.lines, matched: cnStats.matched },
    { name: "AtoZ curated lists", version: "atoz.html PROMPTS", license: "project data" },
  ],
  counts: {
    categories: playable.length,
    categoriesNeedsReview: [...categories.values()].filter((c) => c.status === "needs-review").length,
    items: items.size,
    assignments,
    shards: shards.length,
  },
  membership: Object.fromEntries(Object.entries(distribution).sort((a, b) => Number(a[0]) - Number(b[0]))),
  shards,
};
writeFileSync(join(outDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
writeFileSync(
  join(outDir, "items.json"),
  `${JSON.stringify({
    version,
    items: [...items.values()].map((item) => ({
      key: item.key,
      label: item.label,
      weight: +item.weight.toFixed(3),
      cats: [...item.cats.keys()].sort(),
      prov: Object.fromEntries([...item.cats].map(([cat, set]) => [cat, [...set].sort()])),
    })),
  })}\n`
);

const totalGz = shards.reduce((sum, s) => sum + s.gzipBytes, 0);
const biggest = shards.reduce((max, s) => (s.gzipBytes > max.gzipBytes ? s : max), { gzipBytes: 0 });
console.log(`lexicon ${version}`);
console.log(`  items ${items.size.toLocaleString()} · assignments ${assignments.toLocaleString()} · categories ${playable.length} playable (+${manifest.counts.categoriesNeedsReview} needs-review)`);
console.log(`  shards ${shards.length} · ${(totalGz / 1024 / 1024).toFixed(2)} MB gz total · biggest ${biggest.category}/${biggest.letter} ${(biggest.gzipBytes / 1024).toFixed(0)} KB gz (limit ${MAX_GZIP_SHARD / 1024} KB)`);
console.log(`  membership distribution: ${Object.entries(manifest.membership).map(([k, v]) => `${k}:${v}`).join(" ")}`);
console.log(`  conceptnet: ${cnStats.lines.toLocaleString()} edges read, ${cnStats.matched.toLocaleString()} assignments`);
