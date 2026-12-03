#!/usr/bin/env node
/*
 * AI-JUDGED ENTRIES — ask Jev whether candidate answers belong to a category,
 * then (optionally) write the confident ones into atoz.html.
 *
 *   node tools/judge-entries.mjs tools/fixtures/candidates.sample.json --dry-run
 *   TYPESAFE_API_KEY=... node tools/judge-entries.mjs candidates.json
 *   TYPESAFE_API_KEY=... node tools/judge-entries.mjs candidates.json --apply
 *   node tools/judge-entries.mjs candidates.json --dry-run --apply --file=/tmp/atoz.html
 *
 * Input, any of these shapes:
 *   [ { "promptId": "foods", "letter": "G", "answer": "gouda" } ]
 *   { "entries": [ ...rows... ] }
 *   { "foods": { "G": ["gouda", "ghee"] } }      // triage/alias export
 *
 * A word is accepted only when Jev says "valid" at or above minConfidence, it
 * starts with the letter, and it is not already accepted (lenient match).
 * --apply inserts accepted words into the prompt's accepted list, then verifies
 * the file parses and every new word is really accepted. Nothing is written if
 * verification fails.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { judge } from "./jev.mjs";
import { ROOT, loadGame, loadGameText, parseArgs } from "./prompts.mjs";

const MIN_CONFIDENCE = 0.8;
const MAX_WORD = 40;
const { dryRun, flags, rest, value } = parseArgs();
const inputPath = rest[0];
const filePath = resolve(ROOT, value("file") || "atoz.html");

if (!inputPath) {
  console.error("usage: node tools/judge-entries.mjs <candidates.json> [--dry-run] [--apply] [--file=atoz.html] [--out=accepted.json]");
  process.exit(2);
}

const clean = (word) =>
  String(word ?? "")
    .replace(/["\\]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_WORD);

function rowsFrom(raw) {
  const rows = [];
  const push = (promptId, letter, answer) => rows.push({ promptId, letter: String(letter || "").toUpperCase(), answer: clean(answer) });
  if (Array.isArray(raw)) {
    for (const row of raw) if (row) push(row.promptId, row.letter, row.answer);
  } else if (raw && typeof raw === "object") {
    for (const [promptId, letters] of Object.entries(raw)) {
      if (!letters || typeof letters !== "object") continue;
      for (const [letter, words] of Object.entries(letters)) {
        for (const answer of Array.isArray(words) ? words : []) push(promptId, letter, answer);
      }
    }
  }
  return rows;
}

// Insert one word as the last item of `L: entry([...])` or `L: { accepted: [...] }`.
function insertEntry(source, promptId, letter, word) {
  const start = source.indexOf(`  {\n    id: "${promptId}"`);
  if (start < 0) return null;
  const next = source.indexOf('\n  {\n    id: "', start + 10);
  const end = next < 0 ? source.length : next + 1;
  const block = source.slice(start, end);
  const pattern = new RegExp(`(\\n      ${letter}: (?:entry\\(|\\{ accepted: )\\[)([\\s\\S]*?)(\\])`);
  const match = block.match(pattern);
  if (!match) return null;
  const items = match[2].trim();
  const body = items.length ? `${items}, ${JSON.stringify(word)}` : JSON.stringify(word);
  const patched = block.replace(pattern, (_all, open, _items, close) => open + body + close);
  return source.slice(0, start) + patched + source.slice(end);
}

let raw;
try {
  raw = JSON.parse(readFileSync(resolve(ROOT, inputPath), "utf8"));
} catch (err) {
  console.error(`Could not read ${inputPath}: ${err.message}`);
  process.exit(2);
}

const { prompts, isAccepted } = loadGame(filePath);
const original = readFileSync(filePath, "utf8");
const byId = new Map(prompts.map((prompt) => [prompt.id, prompt]));

const seen = new Set();
const rows = rowsFrom(raw).filter((row) => {
  const key = `${row.promptId}|${row.letter}|${row.answer.toLowerCase()}`;
  if (seen.has(key)) return false;
  seen.add(key);
  return true;
});

if (!rows.length) {
  console.log("No candidate rows in that file.");
  process.exit(0);
}

const results = [];
for (const row of rows) {
  const prompt = byId.get(row.promptId);
  const letterOk = /^[A-Z]$/.test(row.letter);
  if (!prompt || !letterOk || row.answer.length < 2) {
    results.push({ ...row, status: "skipped", detail: !prompt ? "unknown prompt" : !letterOk ? "bad letter" : "word too short" });
    continue;
  }
  if (row.answer[0].toLowerCase() !== row.letter.toLowerCase()) {
    results.push({ ...row, status: "rejected", verdict: "wrong letter", confidence: 0 });
    continue;
  }
  if (isAccepted(prompt.letters[row.letter], row.answer)) {
    results.push({ ...row, status: "present" });
    continue;
  }
  let verdict;
  try {
    verdict = await judge({ category: prompt.title, letter: row.letter, answer: row.answer }, { dryRun });
  } catch (err) {
    results.push({ ...row, status: "error", detail: err.message });
    continue;
  }
  const ok = verdict.verdict === "valid" && Number(verdict.confidence) >= MIN_CONFIDENCE;
  results.push({ ...row, status: ok ? "accepted" : "rejected", verdict: verdict.verdict, confidence: verdict.confidence });
}

for (const row of results) {
  const note = row.status === "accepted" || row.status === "rejected" ? `${row.verdict} ${row.confidence}` : row.detail || "";
  console.log(`${row.status.padEnd(9)} ${row.promptId}/${row.letter} "${row.answer}"${note ? ` — ${note}` : ""}`);
}

const accepted = results.filter((row) => row.status === "accepted");
const present = results.filter((row) => row.status === "present").length;
const rejected = results.filter((row) => row.status === "rejected").length;
console.log(`\n${dryRun ? "[dry-run] " : ""}${accepted.length} accepted · ${present} already listed · ${rejected} rejected · ${results.length - accepted.length - present - rejected} skipped`);

const grouped = {};
for (const row of accepted) {
  grouped[row.promptId] = grouped[row.promptId] || {};
  const words = grouped[row.promptId][row.letter] || [];
  words.push(row.answer);
  grouped[row.promptId][row.letter] = words;
}

const outPath = value("out");
if (outPath) {
  writeFileSync(resolve(ROOT, outPath), `${JSON.stringify(grouped, null, 2)}\n`);
  console.log(`Proposals written to ${outPath}.`);
}
if (!flags.has("--apply")) {
  console.log("\nNothing written. Re-run with --apply to add these words to the prompt data.");
  process.exit(0);
}
if (!accepted.length) {
  console.log("Nothing to apply.");
  process.exit(0);
}

let next = original;
const applied = [];
for (const row of accepted) {
  const patched = insertEntry(next, row.promptId, row.letter, row.answer);
  if (!patched) {
    console.error(`apply: could not find an accepted list for ${row.promptId}/${row.letter}`);
    process.exit(1);
  }
  next = patched;
  applied.push(row);
}

// Verify before writing: the script must parse, and every word must be accepted.
try {
  const script = next.match(/<script>([\s\S]*)<\/script>/);
  if (!script) throw new Error("script block not found");
  new Function(script[1]);
  const check = loadGameText(next);
  for (const row of applied) {
    const prompt = check.prompts.find((p) => p.id === row.promptId);
    if (!prompt) throw new Error(`prompt ${row.promptId} vanished`);
    if (!check.isAccepted(prompt.letters[row.letter], row.answer)) throw new Error(`${row.promptId}/${row.letter} "${row.answer}" is not accepted after the edit`);
  }
  if (check.prompts.length !== prompts.length) throw new Error("prompt count changed");
} catch (err) {
  console.error(`apply aborted, nothing written: ${err.message}`);
  process.exit(1);
}

writeFileSync(filePath, next);
console.log(`\nAdded ${applied.length} word${applied.length === 1 ? "" : "s"} to ${filePath}.`);
console.log("Next: node tools/rare.mjs && node tools/audit.mjs --dry-run, then open the page and try the new words.");
