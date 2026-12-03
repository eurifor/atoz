#!/usr/bin/env node
/*
 * DEV TOOL — turn an exported disputes JSON into proposed aliases.
 *
 *   node tools/triage-disputes.mjs tools/fixtures/disputes.sample.json --dry-run
 *   TYPESAFE_API_KEY=... node tools/triage-disputes.mjs disputes.json --out=aliases.json
 *
 * Reads either a bare array of dispute rows or `{ "disputes": [...] }` (the shape
 * the game stores). Writes nothing to atoz.html — the output is a proposal for a
 * human to paste into the PROMPTS data.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { judge } from "./jev.mjs";
import { loadPrompts, parseArgs } from "./prompts.mjs";

const { dryRun, rest, value } = parseArgs();
const file = rest[0];
if (!file) {
  console.error("usage: node tools/triage-disputes.mjs <disputes.json> [--dry-run] [--out=aliases.json]");
  process.exit(2);
}

let raw;
try {
  raw = JSON.parse(readFileSync(file, "utf8"));
} catch (err) {
  console.error(`Could not read ${file}: ${err.message}`);
  process.exit(2);
}
const list = Array.isArray(raw) ? raw : Array.isArray(raw.disputes) ? raw.disputes : [];
if (!list.length) {
  console.log("No disputes in that file.");
  process.exit(0);
}

const prompts = loadPrompts();
const byId = new Map(prompts.map((prompt) => [prompt.id, prompt]));
const proposals = {};
let accepted = 0;
let skipped = 0;

for (const dispute of list) {
  const prompt = byId.get(dispute && dispute.promptId);
  if (!prompt || !dispute.letter || !dispute.answer) {
    skipped += 1;
    continue;
  }
  const result = await judge({ category: prompt.title, letter: dispute.letter, answer: dispute.answer }, { dryRun });
  const ok = result.verdict === "valid" && Number(result.confidence) >= 0.8;
  if (ok) {
    accepted += 1;
    proposals[dispute.promptId] = proposals[dispute.promptId] || {};
    const words = proposals[dispute.promptId][dispute.letter] || [];
    if (!words.includes(dispute.answer)) words.push(dispute.answer);
    proposals[dispute.promptId][dispute.letter] = words.sort();
  }
  console.log(`${ok ? "✓" : "✗"} ${dispute.promptId}/${dispute.letter} "${dispute.answer}" — ${result.verdict} ${result.confidence}`);
}

console.log(`\n${accepted}/${list.length} disputed words look like real answers${skipped ? ` (${skipped} rows skipped)` : ""}.`);
console.log(dryRun ? "[dry-run] proposals:" : "proposals:");
console.log(JSON.stringify(proposals, null, 2));

const out = value("out");
if (out) {
  writeFileSync(out, `${JSON.stringify(proposals, null, 2)}\n`);
  console.log(`Written to ${out}.`);
}
