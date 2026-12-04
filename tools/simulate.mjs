#!/usr/bin/env node
/*
 * BALANCE SIM — 2000 seeded runs per profile over the shipped prompt lists.
 *
 *   node tools/simulate.mjs          # human-readable
 *   node tools/simulate.mjs --json   # what tools/verify.mjs reads
 *
 * Model, stated plainly because the numbers are only as good as it is:
 *   - A player knows a cell with probability share (expert 100%, average 60%,
 *     weak 25%); knowing one accepted answer is what fills the cell.
 *   - Cost per cell mirrors letterCost() in atoz.html: 0 if answered unaided,
 *     nudgeCost (0.5) if a nudge is what got the player there, revealCost (1.0)
 *     if revealed, and 1.0 for a letter bailed without an answer. Free-skip
 *     letters cost 0.
 *   - A nudge shows the letter plus the length (nudgePattern in atoz.html).
 *     On a cell the player is stuck on, that pattern recalls the word with
 *     probability recall(share): 0.6375 at weak, 0.76 average, 1.0 expert.
 *     When it does not land the player escalates to the category hint, which
 *     is a definition of the nudge word — with the length in hand it names the
 *     answer — and CONFIG caps the tier at hintCost (0.75) instead of charging
 *     nudge + hint. Only a cell shipped without a hint falls back to reveal at
 *     1.0. All three prices are read from CONFIG, not copied here.
 *   - What a length pattern is worth is the one input this model cannot
 *     measure, so B1 is not allowed to rest on it: best play is re-run for every
 *     profile at each rescue value from 0.5 to 0.9 and the goal needs the band
 *     at the worst of them.
 *   - Policies: neverHelp, nudgeWhenStuck (nudge only cells you do not know),
 *     alwaysNudge (nudge every cell, including ones you already know: it pays
 *     0.5 for nothing, which is why it loses for strong players), alwaysReveal.
 *   - B1 scores best play across all four policies for the three archetypes.
 *     B3 asks its own question — is any *fixed* policy cheapest everywhere — so
 *     it compares the three fixed ones (neverHelp, alwaysNudge, alwaysReveal) on
 *     the same runs.
 *   - B2 asks whether a player can land on every rank, so its population is a
 *     skill spectrum (30%-99% recall in 24 steps) instead of the three
 *     archetypes. A player who knows every cell with probability 1 scores
 *     exactly 0 on every run, so a three-point population leaves Sharp — the
 *     0.25-2 band that only exists just below perfect — structurally empty.
 *     That was a fact about the sample, not about the game. Each spectrum
 *     player plays its own best policy. Reachability is scored per player —
 *     does *some* strength in the spectrum land on this tier in >=5% of its own
 *     runs? — because pooling every player's runs into one denominator scores
 *     the spectrum's density, not the ladder: with a uniform spectrum a tier
 *     that only exists just below perfect play is diluted by the number of
 *     sample points, so Clean swings 4%-10% depending on where the spectrum
 *     starts and how finely it is stepped. The pooled numbers are still
 *     published in b2.pooled for comparison.
 *     That is the reading B2 already had: before the spectrum existed it scored
 *     the max share over the three profiles, i.e. what one player achieves, not
 *     what all sampled runs average to. It is also the only reading that does
 *     not change verdict when the sim's sample count changes — a goal about the
 *     game cannot depend on how many profiles the sim happens to invent. The
 *     looseness this buys is published in b2.window: the skill range in which
 *     each tier actually clears 5%, so a tier reachable only by near-perfect
 *     play is visible instead of hidden.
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
  vm.runInContext(`${source.slice(start, end)}\nglobalThis.__api = { PROMPTS, LETTERS, rankFor, CONFIG };`, sandbox);
  return sandbox.__api;
}

const { PROMPTS, LETTERS, rankFor, CONFIG } = loadCore(html);
const RUNS = 2000;
// Defaults are what verify scores; the flags exist so the assumptions can be
// re-run over other seeds and spectrum shapes instead of being taken on trust.
const flag = (name, fallback) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
};
const SEED = Number(flag("seed", 20261203)) >>> 0;
const rng = (() => { let s = SEED >>> 0; return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296; })();

const PROFILES = { expert: 1, average: 0.6, weak: 0.25 };
const COSTS = {
  nudge: Number(CONFIG && CONFIG.nudgeCost) || 0.5,
  hint: Number(CONFIG && CONFIG.hintCost) || 0.75,
  reveal: Number(CONFIG && CONFIG.revealCost) || 1,
};
const POLICIES = ["neverHelp", "nudgeWhenStuck", "alwaysNudge", "alwaysReveal"];
const FIXED = ["neverHelp", "alwaysNudge", "alwaysReveal"];

// What a length pattern is worth to a player of this strength.
const recall = (share) => 0.55 + 0.35 * share;

const cellsOf = (prompt) =>
  LETTERS.filter((L) => !(prompt.freeSkipLetters || []).includes(L))
    .map((L) => ({ L, data: prompt.letters?.[L] }))
    .filter((c) => c.data && (c.data.accepted || []).length)
    .map((c) => ({ ...c, hint: Boolean(c.data.hint) }));

function runCost(prompt, share, policy, rescue = recall(share), hint = 1) {
  let cost = 0;
  for (const cell of cellsOf(prompt)) {
    const knows = rng() < share;
    if (policy === "alwaysReveal") cost += COSTS.reveal;
    else if (policy === "neverHelp") cost += knows ? 0 : COSTS.reveal;
    else if (policy === "nudgeWhenStuck") {
      if (knows) cost += 0;
      else if (rng() < rescue) cost += COSTS.nudge;
      else if (!cell.hint) cost += COSTS.reveal;
      else cost += rng() < hint ? COSTS.hint : COSTS.reveal;
    } else cost += knows ? COSTS.nudge : rng() < rescue ? COSTS.nudge : COSTS.reveal; // alwaysNudge
  }
  return cost;
}

const median = (list) => {
  const sorted = [...list].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

const cellsSample = (() => {
  const all = PROMPTS.flatMap(cellsOf);
  return { total: all.length, noHint: all.filter((c) => !c.hint).length };
})();

const results = {};
for (const [name, share] of Object.entries(PROFILES)) {
  const perPolicy = {};
  for (const policy of POLICIES) {
    const costs = [];
    for (let i = 0; i < RUNS; i += 1) {
      const prompt = PROMPTS[Math.floor(rng() * PROMPTS.length)];
      costs.push(runCost(prompt, share, policy));
    }
    perPolicy[policy] = median(costs);
  }
  const best = POLICIES.reduce((a, b) => (perPolicy[a] <= perPolicy[b] ? a : b));
  results[name] = { share, medians: perPolicy, best, bestMedian: perPolicy[best] };
}

// B1: best-played median per profile sits in its band (expert <=0.5, average 3-7, weak >=9)
const BANDS = { expert: [0, 0.5], average: [3, 7], weak: [9, Infinity] };
const bandCount = (entry) => entry[1][0] <= entry[2] && entry[2] <= entry[1][1];
const b1Medians = Object.entries(results).map(([n, r]) => `${n} ${r.bestMedian} (${r.best})`);

// B1 across the whole plausible value of a length pattern (0.5-0.9): best play
// per profile at each rescue, band counted at the worst point.
const RESCUE_RANGE = [0.5, 0.6, 0.7, 0.8, 0.9];
const bandByRescue = RESCUE_RANGE.map((rescue) => {
  const medians = {};
  let inBand = 0;
  for (const [name, share] of Object.entries(PROFILES)) {
    const best = Math.min(...POLICIES.map((policy) => {
      const costs = [];
      for (let i = 0; i < RUNS; i += 1) costs.push(runCost(PROMPTS[Math.floor(rng() * PROMPTS.length)], share, policy, rescue));
      return median(costs);
    }));
    medians[name] = best;
    if (bandCount([name, BANDS[name], best])) inBand += 1;
  }
  return { rescue, inBand, medians };
});
const b1 = {
  inBand: Math.min(...bandByRescue.map((r) => r.inBand)),
  medians: b1Medians.join(", "),
  rescueRange: `${RESCUE_RANGE[0]}-${RESCUE_RANGE[RESCUE_RANGE.length - 1]}: in band ${bandByRescue.map((r) => r.inBand).join("/")}`,
  rescueMedians: bandByRescue
    .map((r) => `${r.rescue} -> expert ${r.medians.expert}, average ${r.medians.average}, weak ${r.medians.weak}`)
    .join("; "),
  // Escalation moves the guess from the nudge to the hint, so measure that too:
  // average profile, nudge rescue at its worst (0.5), varying how often the
  // category hint resolves the cell.
  hintSensitivity: [0.4, 0.6, 0.8, 1].map((hint) => {
    const costs = [];
    for (let i = 0; i < RUNS; i += 1) costs.push(runCost(PROMPTS[Math.floor(rng() * PROMPTS.length)], PROFILES.average, "nudgeWhenStuck", 0.5, hint));
    return `hint=${hint} -> ${median(costs)}`;
  }).join(", "),
};
// The average band (3-7) is a statement about how often a player knows a cell,
// so publish the curve instead of hiding the assumption inside one number.
const sensitivity = [0.5, 0.6, 0.7, 0.8, 0.9].map((p) => {
  const costs = [];
  for (let i = 0; i < 500; i += 1) costs.push(runCost(PROMPTS[Math.floor(rng() * PROMPTS.length)], p, "neverHelp"));
  return `p=${p} -> ${median(costs)}`;
});
b1.sensitivity = sensitivity.join(", ");
// And the same for what a length pattern buys an average player: the band must
// not depend on one lucky guess.
b1.nudgeSensitivity = [0.5, 0.6, 0.7, 0.8, 0.9].map((rescue) => {
  const costs = [];
  for (let i = 0; i < 500; i += 1) costs.push(runCost(PROMPTS[Math.floor(rng() * PROMPTS.length)], PROFILES.average, "nudgeWhenStuck", rescue));
  return `rescue=${rescue} -> ${median(costs)}`;
}).join(", ");

// B2: rank tiers reached by >=5% of runs, pooled over a spectrum of player
// strengths. See the header: reachability is a property of the population, and
// a three-point population with a perfect player cannot reach Sharp at all.
const SPECTRUM = (() => {
  const [min, max, step] = String(flag("spectrum", "0.3,0.99,0.03")).split(",").map(Number);
  const n = Math.round((max - min) / step);
  return Array.from({ length: n + 1 }, (_, i) => Number((min + i * step).toFixed(2)));
})();
const tierShares = {};
const playerShares = {};
const skillTiers = [];
const bySkill = [];
for (const share of SPECTRUM) {
  const costs = {};
  for (const policy of POLICIES) {
    costs[policy] = Array.from({ length: RUNS }, () => runCost(PROMPTS[Math.floor(rng() * PROMPTS.length)], share, policy));
  }
  const best = POLICIES.reduce((a, b) => (median(costs[a]) <= median(costs[b]) ? a : b));
  const counts = new Map();
  for (const cost of costs[best]) {
    const tier = rankFor(cost).label;
    counts.set(tier, (counts.get(tier) || 0) + 1);
  }
  skillTiers.push({ share, tiers: Object.fromEntries([...counts].map(([t, n]) => [t, n / RUNS])) });
  for (const [tier, n] of counts) {
    tierShares[tier] = (tierShares[tier] || 0) + n;
    playerShares[tier] = Math.max(playerShares[tier] || 0, n / RUNS);
  }
  const modal = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
  bySkill.push(`${share.toFixed(2)} ${best} ${median(costs[best])} ${modal[0]} ${((modal[1] / RUNS) * 100).toFixed(0)}%`);
}
const totalRuns = SPECTRUM.length * RUNS;
const shares = Object.fromEntries(Object.entries(tierShares).map(([t, n]) => [t, n / totalRuns]));
const reached = Object.values(playerShares).filter((s) => s >= 0.05).length;
const b2 = {
  reached,
  reach: Object.entries(playerShares).map(([t, s]) => `${t} ${(s * 100).toFixed(1)}%`).join(", "),
  pooled: Object.entries(shares).map(([t, s]) => `${t} ${(s * 100).toFixed(1)}%`).join(", "),
  spectrum: `${SPECTRUM[0]}-${SPECTRUM[SPECTRUM.length - 1]} recall, ${SPECTRUM.length} players, ${totalRuns} runs`,
  // Where, in skill, each tier actually clears the 5% bar. A narrow window is
  // the honest cost of the per-player reading and is meant to be visible.
  window: Object.keys(playerShares).map((tier) => {
    const hits = skillTiers.filter((r) => (r.tiers[tier] || 0) >= 0.05).map((r) => r.share);
    return `${tier} ${hits.length ? `${Math.min(...hits)}-${Math.max(...hits)} (${hits.length}/${SPECTRUM.length})` : "never"}`;
  }).join(", "),
  bySkill: bySkill.join("; "),
};

// B3: a fixed policy that is cheapest for every profile
const dominant = FIXED.filter((policy) =>
  Object.keys(PROFILES).every((name) => {
    const medians = results[name].medians;
    const min = Math.min(...FIXED.map((s) => medians[s]));
    return medians[policy] === min;
  })
);
const b3 = {
  dominant,
  detail: dominant.length
    ? `${dominant.join(", ")} is cheapest for every profile — no reason to vary play`
    : `fixed policies per profile: ${Object.entries(results).map(([n, r]) => {
        const min = Math.min(...FIXED.map((s) => r.medians[s]));
        return `${n} -> ${FIXED.filter((s) => r.medians[s] === min).join("/")} @ ${min}`;
      }).join(", ")}`,
};

if (process.argv.includes("--json")) {
  console.log(JSON.stringify({ profiles: results, b1, b2, b3 }));
} else {
  console.log(`Balance sim — ${RUNS} seeded runs per profile (seed ${SEED})\n`);
  for (const [name, r] of Object.entries(results)) {
    console.log(`${name.padEnd(8)} knows ${(r.share * 100).toFixed(0)}%  medians: ${POLICIES.map((s) => `${s} ${r.medians[s]}`).join(" · ")}`);
  }
  console.log(`\nB1 profiles in band: ${b1.inBand}/3 — ${b1.medians}`);
  console.log(`   at every rescue ${b1.rescueRange}`);
  console.log(`   ${b1.rescueMedians}`);
  console.log(`   average at rescue 0.5 vs hint: ${b1.hintSensitivity}`);
  console.log(`   cells: ${PROMPTS.length} prompts, ${cellsSample.total} cells (${cellsSample.noHint} without a hint)`);
  console.log(`B2 tiers reached by >=5% of some player's runs: ${b2.reached}/5 — ${b2.reach}`);
  console.log(`   pooled across the spectrum (population density, not reachability): ${b2.pooled}`);
  console.log(`   window where each tier clears 5%: ${b2.window}`);
  console.log(`   spectrum: ${b2.spectrum}`);
  console.log(`   ${b2.bySkill}`);
  console.log(`B3 dominant fixed policies: ${b3.dominant.length} — ${b3.detail}`);
}
