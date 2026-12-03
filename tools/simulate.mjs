#!/usr/bin/env node
/*
 * BALANCE SIM — 2000 seeded runs per profile over the shipped prompt lists.
 *
 *   node tools/simulate.mjs          # human-readable
 *   node tools/simulate.mjs --json   # what tools/verify.mjs reads
 *
 * Model, stated plainly because the numbers are only as good as it is:
 *   - A player knows a prefix of each cell's accepted list, because the lists
 *     are ordered commonest-first. Expert 100%, average 60%, weak 25%.
 *   - Cost per non-free letter: 0 unaided, 0.5 if nudged then answered, 1.0 if
 *     revealed or left unsolved. Free-skip letters cost 0.
 *   - Strategies are the three fixed ones B3 names: never help, always nudge,
 *     always reveal. "Always nudge" charges 0.5 even on a letter the player
 *     would have had anyway; that is what the strategy says, not a bug here.
 *   - Runs pick a prompt uniformly with a seeded LCG, so a seed reproduces.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const html = readFileSync(join(ROOT, "atoz.html"), "utf8");

function loadCore(source) {
  const start = source.indexOf("/* == CORE:START == */");
  const end = source.indexOf("/* == CORE:END == */");
  const mute = Object.fromEntries(["log", "info", "warn", "error", "group", "groupCollapsed", "groupEnd"].map((m) => [m, () => {}]));
  const sandbox = { console: mute, setTimeout, clearTimeout };
  vm.createContext(sandbox);
  vm.runInContext(`${source.slice(start, end)}\nglobalThis.__api = { PROMPTS, LETTERS, rankFor };`, sandbox);
  return sandbox.__api;
}

const { PROMPTS, LETTERS, rankFor } = loadCore(html);
const RUNS = 2000;
const SEED = 20261203;
const rng = (() => { let s = SEED >>> 0; return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296; })();

const PROFILES = { expert: 1, average: 0.6, weak: 0.25 };
const STRATEGIES = ["neverHelp", "alwaysNudge", "alwaysReveal"];

const cellsOf = (prompt) =>
  LETTERS.filter((L) => !(prompt.freeSkipLetters || []).includes(L))
    .map((L) => ({ L, data: prompt.letters?.[L] }))
    .filter((c) => c.data && (c.data.accepted || []).length);

// A player either has an answer for a letter or does not; the profile is the
// chance per cell. Knowing one answer is what fills a letter, so a prefix model
// collapses every cell to "known" and measures nothing.
function runCost(prompt, share, strategy) {
  let cost = 0;
  for (const { data } of cellsOf(prompt)) {
    if ((data.accepted || []).length === 0) continue;
    const knows = rng() < share;
    if (strategy === "alwaysReveal") cost += 1;
    else if (strategy === "alwaysNudge") cost += knows ? 0.5 : 1;
    else cost += knows ? 0 : 1;
  }
  return cost;
}

const median = (list) => {
  const sorted = [...list].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

const results = {};
for (const [name, share] of Object.entries(PROFILES)) {
  const perStrategy = {};
  for (const strategy of STRATEGIES) {
    const costs = [];
    for (let i = 0; i < RUNS; i += 1) {
      const prompt = PROMPTS[Math.floor(rng() * PROMPTS.length)];
      costs.push(runCost(prompt, share, strategy));
    }
    perStrategy[strategy] = median(costs);
  }
  const best = STRATEGIES.reduce((a, b) => (perStrategy[a] <= perStrategy[b] ? a : b));
  results[name] = { share, medians: perStrategy, best, bestMedian: perStrategy[best] };
}

// B1: best-played median per profile sits in its band (expert <=0.5, average 3-7, weak >=9)
const BANDS = { expert: [0, 0.5], average: [3, 7], weak: [9, Infinity] };
const inBand = Object.entries(BANDS).filter(([name, [lo, hi]]) => results[name].bestMedian >= lo && results[name].bestMedian <= hi);
const b1 = {
  inBand: inBand.length,
  medians: Object.entries(results).map(([n, r]) => `${n} ${r.bestMedian} (${r.best})`).join(", "),
};
// The average band (3-7) is a statement about how often a player knows a cell,
// so publish the curve instead of hiding the assumption inside one number.
const sensitivity = [0.5, 0.6, 0.7, 0.8, 0.9].map((p) => {
  const costs = [];
  for (let i = 0; i < 500; i += 1) costs.push(runCost(PROMPTS[Math.floor(rng() * PROMPTS.length)], p, "neverHelp"));
  return `p=${p} -> ${median(costs)}`;
});
b1.sensitivity = sensitivity.join(", ");

// B2: rank tiers reached by >=5% of runs from at least one profile
const tierShares = {};
for (const name of Object.keys(PROFILES)) {
  const { best, share } = results[name];
  const counts = new Map();
  for (let i = 0; i < RUNS; i += 1) {
    const prompt = PROMPTS[Math.floor(rng() * PROMPTS.length)];
    const tier = rankFor(runCost(prompt, share, best)).label;
    counts.set(tier, (counts.get(tier) || 0) + 1);
  }
  for (const [tier, n] of counts) tierShares[tier] = Math.max(tierShares[tier] || 0, n / RUNS);
}
const reached = Object.values(tierShares).filter((s) => s >= 0.05).length;
const b2 = {
  reached,
  share: Object.entries(tierShares).map(([t, s]) => `${t} ${(s * 100).toFixed(1)}%`).join(", "),
};

// B3: a fixed strategy that is cheapest for every profile
const dominant = STRATEGIES.filter((strategy) =>
  Object.keys(PROFILES).every((name) => {
    const medians = results[name].medians;
    const min = Math.min(...STRATEGIES.map((s) => medians[s]));
    return medians[strategy] === min;
  })
);
const b3 = {
  dominant,
  detail: dominant.length
    ? `${dominant.join(", ")} is cheapest for every profile — no reason to vary play`
    : `per profile: ${Object.entries(results).map(([n, r]) => `${n} -> ${r.best}`).join(", ")}`,
};

if (process.argv.includes("--json")) {
  console.log(JSON.stringify({ profiles: results, b1, b2, b3 }));
} else {
  console.log(`Balance sim — ${RUNS} seeded runs per profile (seed ${SEED})\n`);
  for (const [name, r] of Object.entries(results)) {
    console.log(`${name.padEnd(8)} knows ${(r.share * 100).toFixed(0)}%  medians: ${STRATEGIES.map((s) => `${s} ${r.medians[s]}`).join(" · ")}`);
  }
  console.log(`\nB1 profiles in band: ${b1.inBand}/3 — ${b1.medians}`);
  console.log(`B2 tiers reached by >=5%: ${b2.reached}/5 — ${b2.share}`);
  console.log(`B3 dominant strategies: ${b3.dominant.length} — ${b3.detail}`);
}
