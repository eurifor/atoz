#!/usr/bin/env node
/*
 * DEV TOOL — never shipped to players, never loaded by atoz.html.
 *
 * Checks the optional per-letter `rare` lists (the deep-cut answers) without
 * a browser: every rare entry must be one of that letter's accepted answers,
 * start with the letter, and appear once. Phase 4's rarity.mjs will *propose*
 * entries with Jev; this file is the gate those proposals have to pass.
 *
 *   node tools/rare.mjs          # human report, exits 1 on problems
 *   node tools/rare.mjs --json   # dump the current rare map
 *   node tools/rare.mjs --file=copy.html  # check a copy (tools/check.mjs uses this)
 *   node tools/rare.mjs --dry-run  # accepted for parity with the Phase 4 tools
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { parseArgs } from "./prompts.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const file = resolve(here, "..", parseArgs().value("file") || "atoz.html");
const html = readFileSync(file, "utf8");
const start = html.indexOf("/* == CORE:START == */");
const end = html.indexOf("/* == CORE:END == */");
if (start < 0 || end < 0) {
  console.error("atoz.html: CORE markers not found");
  process.exit(1);
}

const sandbox = { console: { log() {}, info() {}, error() {} } };
vm.runInNewContext(html.slice(start, end) + "\nglobalThis.__PROMPTS = PROMPTS;", sandbox);
const prompts = sandbox.__PROMPTS;

const normalise = (value) =>
  String(value ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const problems = [];
const map = {};
let letters = 0;
let answers = 0;

for (const prompt of prompts) {
  const rows = {};
  for (const [letter, data] of Object.entries(prompt.letters || {})) {
    const rare = Array.isArray(data && data.rare) ? data.rare : [];
    if (!rare.length) continue;
    letters += 1;
    const accepted = new Set((data.accepted || []).map(normalise));
    const seen = new Set();
    for (const answer of rare) {
      if (typeof answer !== "string" || !answer.trim()) {
        problems.push(`${prompt.id}/${letter}: empty rare entry`);
        continue;
      }
      const key = normalise(answer);
      if (seen.has(key)) problems.push(`${prompt.id}/${letter}: duplicate rare "${answer}"`);
      seen.add(key);
      if (!accepted.has(key)) problems.push(`${prompt.id}/${letter}: rare "${answer}" is not an accepted answer`);
      if (key[0] !== letter.toLowerCase()) problems.push(`${prompt.id}/${letter}: rare "${answer}" starts with the wrong letter`);
      answers += 1;
    }
    rows[letter] = rare;
  }
  if (Object.keys(rows).length) map[prompt.id] = rows;
}

if (process.argv.includes("--json")) {
  process.stdout.write(`${JSON.stringify(map, null, 2)}\n`);
  process.exit(problems.length ? 1 : 0);
}

for (const [id, rows] of Object.entries(map)) {
  const line = Object.entries(rows).map(([letter, rare]) => `${letter}(${rare.length})`).join(" ");
  console.log(`${id.padEnd(14)} ${line}`);
}
console.log(`\n${answers} rare answers across ${letters} letters in ${Object.keys(map).length} categories.`);

if (problems.length) {
  console.error(`\n${problems.length} problem(s):`);
  for (const problem of problems) console.error(` - ${problem}`);
  process.exit(1);
}
console.log("All rare entries are accepted answers that start with their letter.");
