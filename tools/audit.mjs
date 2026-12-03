#!/usr/bin/env node
/*
 * DEV TOOL — audit every accepted answer against Jev.
 *
 *   node tools/audit.mjs --dry-run          # mock judge, no key, no network
 *   TYPESAFE_API_KEY=... node tools/audit.mjs
 *   node tools/audit.mjs --dry-run --json=audit.json
 *
 * Asks one choice question per accepted answer: does this really belong to the
 * category and start with that letter? Anything not confidently "valid" is
 * reported for a human to look at. Never edits atoz.html.
 */
import { writeFileSync } from "node:fs";
import { judge } from "./jev.mjs";
import { loadPrompts, parseArgs } from "./prompts.mjs";

const { dryRun, flags, value } = parseArgs();
const minConfidence = 0.8;
const prompts = loadPrompts();
const problems = [];
let checked = 0;

for (const prompt of prompts) {
  for (const [letter, data] of Object.entries(prompt.letters || {})) {
    for (const answer of data.accepted || []) {
      checked += 1;
      const result = await judge({ category: prompt.title, letter, answer }, { dryRun });
      const weak = result.verdict !== "valid" || Number(result.confidence) < minConfidence;
      if (weak) problems.push({ promptId: prompt.id, letter, answer, verdict: result.verdict, confidence: result.confidence });
      if (flags.has("--verbose")) console.log(`${prompt.id}/${letter} ${answer}: ${result.verdict} ${result.confidence}`);
    }
  }
}

console.log(`${dryRun ? "[dry-run] " : ""}Checked ${checked} accepted answers across ${prompts.length} categories.`);
console.log(`${problems.length} need a look (verdict not "valid" or confidence below ${minConfidence}).`);
for (const p of problems.slice(0, 25)) {
  console.log(` - ${p.promptId}/${p.letter} "${p.answer}": ${p.verdict} ${p.confidence}`);
}
if (problems.length > 25) console.log(` …and ${problems.length - 25} more.`);

const out = value("json");
if (out) {
  writeFileSync(out, `${JSON.stringify(problems, null, 2)}\n`);
  console.log(`Report written to ${out}.`);
}
