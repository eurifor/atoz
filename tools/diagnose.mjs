#!/usr/bin/env node
/*
 * STEP 0 — diagnose the rejections before building a lexicon.
 *
 *   node tools/diagnose.mjs                       # fixture disputes + variant audit
 *   node tools/diagnose.mjs my-disputes.json
 *   node tools/diagnose.mjs --json > diagnosis.json
 *
 * Two measurements:
 *   1. Disputes split into (a) wording variant the matcher should already know,
 *      (b) valid item missing from the category, (c) actually wrong.
 *   2. A systematic audit: for every accepted answer in all 31 categories,
 *      generate the variant shapes players actually type and ask the shipped
 *      matcher to accept them. Anything rejected is a class (a) gap.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT, loadGame, parseArgs } from "./prompts.mjs";
import { loadWordNet, isKindOf } from "./lexicon/wordnet.mjs";

const { flags, rest } = parseArgs();
const asJson = flags.has("--json");
const game = loadGame();
const { prompts, isAccepted, normalize, wordVariants } = game;
const byId = new Map(prompts.map((p) => [p.id, p]));

/* ---------------------------------------------------------------- variants */
const VARIANT_RULES = [
  // A plural answer is tested by stripping, a singular one by adding; never
  // "albatrosss", which no player types.
  ["plural", (a) => (a.endsWith("s") && a.length > 3 && !a.endsWith("ss") ? a.slice(0, -1) : a.endsWith("s") ? null : `${a}s`)],
  ["article-the", (a) => `the ${a}`],
  ["article-a", (a) => `${a.startsWith("a") || a.startsWith("e") || a.startsWith("i") || a.startsWith("o") || a.startsWith("u") ? "an" : "a"} ${a}`],
  ["ampersand", (a) => (/ and /.test(a) ? a.replace(/ and /g, " & ") : null)],
  ["hyphen", (a) => (a.includes(" ") ? a.replace(/ /g, "-") : null)],
  ["no-space", (a) => (a.includes(" ") && !a.includes("'") ? a.replace(/[- ]/g, "") : null)],
  ["abbrev", (a) => {
    const lower = a.toLowerCase();
    return lower.startsWith("saint ") ? `st ${a.slice(6)}` : lower.startsWith("mount ") ? `mt ${a.slice(6)}` : lower.startsWith("fort ") ? `ft ${a.slice(5)}` : null;
  }],
  ["possessive", (a) => `${a}'s`],
  ["upper", (a) => a.toUpperCase()],
  ["padded", (a) => `  ${a}  `],
  // A parenthetical disambiguator is stripped from the DATA ("Mercury (planet)" ->
  // mercury) by the lexicon normalizer; a player is never expected to type one.
];

const audit = new Map(VARIANT_RULES.map(([name]) => [name, { tested: 0, accepted: 0, failures: [] }]));
for (const prompt of prompts) {
  for (const [letter, data] of Object.entries(prompt.letters || {})) {
    if (!data || !Array.isArray(data.accepted)) continue;
    for (const answer of data.accepted) {
      for (const [name, generate] of VARIANT_RULES) {
        const variant = generate(answer);
        if (!variant) continue;
        const row = audit.get(name);
        row.tested += 1;
        if (isAccepted(data, normalize(variant))) row.accepted += 1;
        else if (row.failures.length < 4) row.failures.push(`${prompt.id}/${letter} "${variant}" (from "${answer}")`);
      }
    }
  }
}

/* --------------------------------------------------------------- disputes */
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
  countries: ["country"],
};

const looseKey = (value) => {
  let key = normalize(value).replace(/^(the|a|an) /, "").replace(/^(st) /, "saint ").replace(/^(mt) /, "mount ");
  return key.replace(/ /g, "");
};

const disputesPath = rest[0] || join(ROOT, "tools", "fixtures", "disputes.sample.json");
let disputes = [];
try {
  const raw = JSON.parse(readFileSync(disputesPath, "utf8"));
  disputes = Array.isArray(raw) ? raw : Array.isArray(raw.disputes) ? raw.disputes : [];
} catch (err) {
  console.error(`Cannot read ${disputesPath}: ${err.message}`);
  process.exit(2);
}

const wn = loadWordNet();
const classified = disputes.map((row) => {
  const prompt = byId.get(row && row.promptId);
  const letter = String((row && row.letter) || "").toUpperCase();
  const answer = String((row && row.answer) || "");
  const base = { promptId: row && row.promptId, letter, answer };
  if (!prompt || !prompt.letters || !prompt.letters[letter]) {
    return { ...base, klass: "c", why: "no such category/letter in the game" };
  }
  const data = prompt.letters[letter];
  if (isAccepted(data, normalize(answer))) {
    return { ...base, klass: "a", why: "already accepted as typed (dispute is stale or was mis-recorded)" };
  }
  const target = looseKey(answer);
  const near = data.accepted.find((accepted) => looseKey(accepted) === target);
  if (near) return { ...base, klass: "a", why: `wording variant of accepted "${near}"` };
  const roots = ROOTS[prompt.id] || [];
  for (const root of roots) {
    if (isKindOf(wn, answer, root)) {
      return { ...base, klass: "b", why: `WordNet: a kind of ${root}, absent from ${prompt.id}/${letter}` };
    }
  }
  if (roots.length) return { ...base, klass: "c", why: `not a kind of ${roots[0]} in WordNet` };
  return { ...base, klass: "b?", why: "no WordNet root for this category; needs an external check" };
});

const split = classified.reduce((acc, row) => ((acc[row.klass] = (acc[row.klass] || 0) + 1), acc), {});
const report = {
  disputesFile: disputesPath,
  split,
  disputes: classified,
  variants: Object.fromEntries([...audit].map(([name, row]) => [name, { tested: row.tested, accepted: row.accepted, pct: row.tested ? +(100 * row.accepted / row.tested).toFixed(2) : null, failures: row.failures }])),
};

if (asJson) {
  console.log(JSON.stringify(report, null, 2));
  process.exit(0);
}

console.log(`\nSTEP 0 — diagnosis (${disputesPath.replace(ROOT, ".")})\n`);
console.log(`disputes: ${classified.length} · split ${Object.entries(split).map(([k, v]) => `${k}=${v}`).join(" ")}`);
for (const row of classified) console.log(`  (${row.klass}) ${row.promptId}/${row.letter} "${row.answer}" — ${row.why}`);
console.log("\nwording variants of every curated answer (class a, all 31 categories)\n");
const rows = [...audit].sort((a, b) => a[1].accepted / a[1].tested - b[1].accepted / b[1].tested);
for (const [name, row] of rows) {
  const pct = row.tested ? (100 * row.accepted / row.tested).toFixed(1) : "–";
  console.log(`${name.padEnd(11)} ${String(row.accepted).padStart(5)}/${String(row.tested).padEnd(5)} ${pct.padStart(5)}%  ${row.failures.length ? row.failures[0] : ""}`);
}
const worst = rows.filter(([, row]) => row.tested && row.accepted / row.tested < 0.999);
console.log(`\n${worst.length} variant shape(s) the shipped matcher fails; ${rows.length - worst.length} already accepted.`);
