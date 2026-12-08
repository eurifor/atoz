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
import { DatabaseSync } from "node:sqlite";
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
// A name is one to three words with no function words: "fire extinguisher" is a
// thing, "plates and silverware" and "dinner cooking in oven" are sentences.
const FUNCTION_WORDS = new Set(["a", "an", "the", "of", "and", "or", "in", "on", "at", "to", "for", "with", "from", "by", "my", "your", "his", "her", "its", "our", "their", "is", "are", "be", "as"]);
const isSentence = (label) => {
  const words = String(label || "").trim().split(/\s+/);
  if (words.length > 3) return true;
  if (!words.every((word) => /^[A-Za-z][A-Za-z'’.\-]*$/.test(word))) return true;
  return words.some((word) => FUNCTION_WORDS.has(word.toLowerCase()));
};
const usable = (label) => {
  const text = String(label || "").trim();
  if (!USABLE.test(text.toLowerCase())) return false;
  if (text.split(/\s+/).length > 4) return false;
  return keysFor(text).length > 0;
};

/* curated answers: weight 1.0, one source of truth today */
const curatedAnswers = new Map();
for (const prompt of prompts) {
  const answers = [];
  for (const [, data] of Object.entries(prompt.letters || {})) {
    for (const answer of data.accepted || []) {
      if (!usable(answer)) continue;
      answers.push(answer);
      addItem(answer, prompt.id, 1, `curated:${prompt.id}`);
    }
  }
  curatedAnswers.set(prompt.id, answers);
}

// A `curated` rule names another list to borrow from, so a category can inherit a
// sibling's answers. It used to be written into categories.yaml and never read,
// which made the config describe a source the build did not use.
for (const cat of playable) {
  for (const rule of cat.rules) {
    if (rule.type !== "curated" || rule.prompt === cat.id) continue;
    for (const answer of curatedAnswers.get(rule.prompt) || []) {
      addItem(answer, cat.id, Number(rule.weight) || 1, `curated:${rule.prompt}`);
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
      // Depth 0 is the root's own synset, and for a category root that synset is
      // the hypernym itself: countries got country, nation, land, state;
      // jobs got occupation, business, line of work. A category name is not a
      // member of itself, and the audit counted every one of those as wrong.
      if (depth === 0 || !usable(lemma)) continue;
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
    // ConceptNet asserts phrases ("plates and silverware", "dinner cooking in
    // oven") and co-occurrence sentences. A member is a named thing, so
    // sentences are skipped; a person who does the thing is not the thing:
    // CapableOf:fly returned "pilot", which belongs to jobs, not flying-things.
    if (isSentence(label)) continue;
    if (items.get(keysFor(label)[0])?.cats.has("jobs")) continue;
    for (const { categoryId, rule } of targets) {
      cnStats.matched += 1;
      addItem(label, categoryId, Math.min(1, 0.2 + edgeWeight / 10), `conceptnet:${rule.relation}:${rule.node}`);
    }
  }
  cnStats.sha256 = hash.digest("hex");
}

/* Wikipedia category rules: real article titles with real category membership.
 * Members are page-namespace articles; redirects into them become aliases, so a
 * word people actually type reaches the same item. */
const WIKI_DB = join(ROOT, value("wiki") || join("out", "wikipedia", "wiki.sqlite"));
// Only touch the Wikipedia index when a rule actually asks for it, so a build
// without wiki rules stays byte-identical to the pre-Wikipedia build.
const HAS_WIKI_RULES = playable.some((cat) => cat.rules.some((rule) => rule.type === "wiki"));
const USE_WIKI = HAS_WIKI_RULES && !flags.has("--no-wiki") && existsSync(WIKI_DB);
const wikiStats = { categories: 0, members: 0, aliases: 0, snapshot: "no-wikipedia" };
if (USE_WIKI) {
  const wiki = new DatabaseSync(WIKI_DB, { readOnly: true });
  // cat_members is the bounded table written by `ingest-wikipedia.mjs --select`:
  // categorylinks stores category ids, so membership has to be resolved first.
  const membersOf = wiki.prepare("SELECT title FROM cat_members WHERE category = ? AND type = 'page'");
  const subcatsOf = wiki.prepare("SELECT title FROM cat_members WHERE category = ? AND type = 'subcat'");
  const aliasesOf = wiki.prepare(
    "SELECT p.title AS title FROM redirect r JOIN page p ON p.id = r.from_id WHERE r.ns = 0 AND r.title = ?"
  );
  // Wikipedia categories mix "instances of X" with "topics about X": Plant_physiology
  // and Works_about_plants sit beside Ferns. Topic subcategories contribute concepts
  // (Meristem, Corymb), not members, so their whole subtree is skipped.
  // Matched per word, not against the whole name: a substring test made `law`
  // skip "Claws" and `pest` skip "Tempest".
  // A word start is not enough either, which wiki-topics.json showed: `armor`
  // skipped Root_vegetables for "Armoracia", `law` skipped Gardening_tools for
  // "Lawn_mowers", `scien` skipped Tools for "Scientific_instruments". Each stem
  // now names the endings that keep it a topic word, so "sciences" is topical
  // while "scientific instruments" is a category of instruments.
  const TOPIC_STEMS = [
    ["botan", "y|ist|ists|ical"], ["zoolog", "y|ist|ists|ical"], ["biolog", "y|ist|ists|ical"],
    ["anatom", "y|ist|ists|ical"], ["morpholog", "y|ist|ists|ical"], ["physiolog", "y|ist|ists|ical"],
    ["ecolog", "y|ist|ists|ical"], ["evolution", "ary"], ["genetic", "s|al"], ["taxonom", "y|ist|ists|ic|ical"],
    ["reproduc", "tion|tive"], ["pathogen", "s|ic"], ["disease", "s|d"], ["pest", "s"], ["stub", "s"],
    ["redirect", "s"], ["research", "er|ers|ed|ing"], ["scien", "ce|ces"], ["terminolog", "y|ies|ical"],
    ["organiz", "ation|ations|ational"], ["organis", "ation|ations|ational"], ["compan", "y|ies"],
    ["brand", "s|ed|ing"], ["manufactur", "er|ers|ing|ed"], ["peopl", "e|es"], ["writer", "s"],
    ["scientist", "s"], ["chemistr", "y|ies"], ["conservation", ""], ["intelligen", "ce|t"],
    ["communicat", "ion|ions|ive"], ["mytholog", "y|ies|ical"], ["heraldry", ""], ["award", "s|ed"],
    ["museum", "s"], ["educat", "ion|ional|ions"], ["law", "s|ful"], ["politic", "s|al|ian|ians"],
    ["economic", "s|al"], ["weapon", "s|ry|ries"], ["armour", "s|ed"], ["armor", "s|ed"],
    ["polearm", "s"], ["torture", ""], ["militar", "y|ies"], ["tableware", ""], ["teaware", ""],
    ["furnitur", "e|es"], ["cabinet", "s"], ["upholster", "y|er|ers|ing"], ["implement", "s|ation|ations"],
    ["container", "s"], ["technique", "s"], ["programming", ""], ["mathematic", "s|al|ian|ians"],
    ["mechanism", "s"], ["interaction", "s"], ["advertis", "ing|ement|ements|ed"], ["checklist", "s"],
    ["librar", "y|ies|ian|ians"],
  ].map(([stem, tail]) => [new RegExp(`^${stem}(?:${tail})?$`), stem]);
  const TOPIC_PHRASE = /(list of|lists of|set index|works about|history of|culture of)/;
  const wordsOf = (name) => name.toLowerCase().replace(/[^a-z]+/g, " ").trim().split(/ +/);
  // Returns the pattern that makes a subcategory topical, or null. The stems are
  // broad (container, implement, brand), so a skip is recorded with its cause and
  // written to wiki-topics.json instead of vanishing.
  const topical = (name) => {
    const phrase = TOPIC_PHRASE.exec(name.replace(/_/g, " ").toLowerCase());
    if (phrase) return `phrase: ${phrase[1]}`;
    for (const word of wordsOf(name)) {
      const stem = TOPIC_STEMS.find(([re]) => re.test(word));
      if (stem) return `word: ${stem[1]}`;
    }
    return null;
  };
  const skippedTopics = new Map();
  // A redirect is kept only when it respells the same words (Ice cream -> Ice-cream).
  // Wikipedia also redirects misspellings (Pumkin) and brand names, which are not
  // names of a member and made up the bulk of the wrong assignments in the audit.
  const words = (title) => title.toLowerCase().replace(/[^a-z0-9]/g, "");
  const tree = (root, depth) => {
    const seen = new Set([root]);
    const out = [root];
    let frontier = [root];
    for (let level = 0; level < depth; level += 1) {
      const next = [];
      for (const cat of frontier) {
        for (const row of subcatsOf.all(cat)) {
          if (seen.has(row.title)) continue;
          const reason = topical(row.title);
          if (reason) {
            const key = `${row.title}\u0000${reason}`;
            if (!skippedTopics.has(key)) skippedTopics.set(key, { subcategory: row.title, parent: cat, reason });
            continue;
          }
          seen.add(row.title);
          out.push(row.title);
          next.push(row.title);
        }
      }
      frontier = next;
    }
    return out;
  };
  // Every category this build walks, so the bounded index can be rebuilt from the
  // tree the builder actually uses. That list used to be a throwaway command-line
  // file, which made out/wikipedia/wiki.sqlite impossible to reproduce once the
  // file was gone — and it is why Armoracia and Lawn_mowers sat in the index as
  // subcategories with no members.
  const entered = new Set();
  for (const cat of playable) {
    for (const rule of cat.rules) {
      if (rule.type !== "wiki") continue;
      const roots = tree(rule.category, Number(rule.depth) || 0);
      for (const name of roots) entered.add(name);
      wikiStats.categories += roots.length;
      for (const name of roots) {
        for (const row of membersOf.all(name)) {
          if (!usable(row.title)) continue;
          addItem(row.title, cat.id, Number(rule.weight) || 0.35, `wiki:${rule.category}`);
          wikiStats.members += 1;
          for (const alias of aliasesOf.all(row.title)) {
            if (!usable(alias.title) || words(alias.title) !== words(row.title)) continue;
            addItem(alias.title, cat.id, Number(rule.weight) || 0.35, `wiki-alias:${rule.category}`);
            wikiStats.aliases += 1;
          }
        }
      }
    }
  }
  const membersDigest = createHash("sha256");
  for (const row of wiki.prepare("SELECT category, title, type FROM cat_members ORDER BY category, title, type").iterate()) {
    membersDigest.update(`${row.category}\u0000${row.title}\u0000${row.type}\n`);
  }
  // The dumps' checksums do not describe what --select kept, so the derived
  // membership is hashed too: different cat_members must give a different version.
  wikiStats.membersHash = membersDigest.digest("hex").slice(0, 12);
  wikiStats.skippedTopics = [...skippedTopics.values()].sort((a, b) => a.subcategory.localeCompare(b.subcategory));
  wikiStats.enteredCategories = entered.size;
  writeFileSync(join(ROOT, "out", "wikipedia", "select-tree.txt"), `${[...entered].sort().join("\n")}\n`);
  wiki.close();
  const sumPath = join(ROOT, "data", "wikipedia", "SHA256SUMS");
  wikiStats.snapshot = existsSync(sumPath)
    ? createHash("sha256").update(readFileSync(sumPath)).digest("hex").slice(0, 16)
    : `db-${statSync(WIKI_DB).size}`;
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
// The Wikipedia snapshot joins the hash only when a wiki rule is in play, so a
// build that uses no wiki rules keeps the version it had before the route existed.
const inputHashDoc = createHash("sha256")
  .update(readFileSync(join(ROOT, "lexicon", "categories.yaml")))
  .update(JSON.stringify(prompts.map((p) => p.id + ":" + Object.values(p.letters || {}).flatMap((d) => d.accepted || []).join("|"))))
  .update(cnStats.sha256 || "no-conceptnet")
  // The builder's own source is an input: a filter or dedup change that alters the
  // output must never keep the previous version id.
  .update(createHash("sha256").update(readFileSync(new URL(import.meta.url))).digest("hex"));
if (USE_WIKI) inputHashDoc.update(wikiStats.snapshot).update(wikiStats.membersHash || "no-members");
const inputHash = inputHashDoc.digest("hex").slice(0, 12);
const version = `v1-${inputHash}`;
const outDir = join(OUT_ROOT, version);
mkdirSync(outDir, { recursive: true });
if (USE_WIKI) {
  writeFileSync(join(outDir, "wiki-topics.json"), `${JSON.stringify({ version, skipped: wikiStats.skippedTopics }, null, 2)}\n`);
}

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
    ...(USE_WIKI
      ? [{
          name: "Wikipedia dumps",
          version: "enwiki latest (page, redirect, categorylinks, page_props)",
          license: "CC BY-SA 4.0 / GFDL",
          sha256: wikiStats.snapshot,
          categories: wikiStats.categories,
          members: wikiStats.members,
          aliases: wikiStats.aliases,
        }]
      : []),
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
if (USE_WIKI) {
  const skipped = wikiStats.skippedTopics;
  const byReason = skipped.reduce((acc, row) => ((acc[row.reason] = (acc[row.reason] || 0) + 1), acc), {});
  const top = Object.entries(byReason).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([reason, n]) => `${reason} ${n}`).join(" · ");
  console.log(`  wiki tree: ${wikiStats.enteredCategories.toLocaleString()} categories walked · list out/wikipedia/select-tree.txt`);
  console.log(`  wiki topics skipped: ${skipped.length} subcategories${top ? ` · ${top}` : ""}`);
  if (skipped.length) console.log(`    e.g. ${skipped.slice(0, 6).map((row) => `${row.subcategory} (${row.reason})`).join(", ")}${skipped.length > 6 ? ", …" : ""} · full list out/lexicon/${version}/wiki-topics.json`);
}
