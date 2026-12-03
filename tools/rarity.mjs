#!/usr/bin/env node
/*
 * DEV TOOL — propose `rare` (deep cut) entries and free-skip letters.
 *
 *   node tools/rarity.mjs --dry-run --limit=2
 *   TYPESAFE_API_KEY=... node tools/rarity.mjs --threshold=0.65 --out=rarity.json
 *
 * For each accepted answer it asks Jev for an obscurity score (0 common → 1
 * obscure). Answers above --threshold are proposed as `rare`. Letters whose
 * "common" answers (score below 0.5) number fewer than --max-answers are
 * proposed as free skips. Proposals only: atoz.html is never edited here.
 */
import { writeFileSync } from "node:fs";
import { obscurity } from "./jev.mjs";
import { loadPrompts, parseArgs } from "./prompts.mjs";

const { dryRun, value, flags } = parseArgs();
const threshold = Number(value("threshold") ?? 0.65);
const maxAnswers = Number(value("max-answers") ?? 2);
const limit = Number(value("limit") ?? 4);
const prompts = loadPrompts();
const rare = {};
const freeSkips = {};
let scored = 0;

for (const prompt of prompts) {
  const existing = new Set(prompt.freeSkipLetters || []);
  for (const [letter, data] of Object.entries(prompt.letters || {})) {
    const accepted = data.accepted || [];
    if (!accepted.length) continue;
    let common = 0;
    for (const answer of accepted) {
      const result = await obscurity({ answer, category: prompt.title }, { dryRun });
      scored += 1;
      if (result.score < 0.5) common += 1;
      if (result.score >= threshold) {
        rare[prompt.id] = rare[prompt.id] || {};
        const words = rare[prompt.id][letter] || [];
        words.push(answer);
        rare[prompt.id][letter] = words;
      }
    }
    if (!existing.has(letter) && common < maxAnswers) {
      freeSkips[prompt.id] = freeSkips[prompt.id] || [];
      freeSkips[prompt.id].push(letter);
    }
  }
}

const summary = Object.entries(rare)
  .slice(0, limit)
  .map(([id, rows]) => `${id}: ${Object.entries(rows).map(([letter, words]) => `${letter}(${words.length})`).join(" ")}`);

console.log(`${dryRun ? "[dry-run] " : ""}Scored ${scored} answers across ${prompts.length} categories (threshold ${threshold}).`);
console.log(`\nRare candidates — ${Object.keys(rare).length} categories${summary.length ? `, first ${summary.length}:` : ":"}`);
for (const line of summary) console.log(` ${line}`);
console.log(`\nFree-skip candidates — ${Object.keys(freeSkips).length} categories with fewer than ${maxAnswers} common answers on a letter.`);

const proposals = { rare, freeSkips };
if (flags.has("--json")) console.log(JSON.stringify(proposals, null, 2));

const out = value("out");
if (out) {
  writeFileSync(out, `${JSON.stringify(proposals, null, 2)}\n`);
  console.log(`\nWritten to ${out}.`);
}
