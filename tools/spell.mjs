#!/usr/bin/env node
/*
 * DEV TOOL — spell-check the curated answer lists against a real word list.
 *
 *   node tools/spell.mjs            # problems only, exits 1 if any
 *   node tools/spell.mjs --missing  # just the unknown tokens, one per line
 *
 * The dictionary is dwyl/english-words (see tools/data/README.md): 370k words of
 * ordinary English, nothing modern, no proper nouns. A token passes when it is
 * in the dictionary, in the reviewed allowlist, a name capitalised in the source
 * answer ("Azerbaijan", "MRI"), or a number ("451" in "Fahrenheit 451").
 *
 * A word the dictionary lacks goes in the allowlist, never a stem rule. Each
 * line there was checked against the entry that uses it; a misspelling belongs
 * in atoz.html, not in the allowlist (the header states the review rule).
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadPrompts } from "./prompts.mjs";

const DATA_DIR = join(dirname(fileURLToPath(import.meta.url)), "data");

export function loadDictionary() {
  const dictFile = join(DATA_DIR, "words_alpha.txt");
  if (!existsSync(dictFile)) throw new Error(`${dictFile} is missing — see tools/data/README.md for the download`);
  const read = (file) => (existsSync(file) ? readFileSync(file, "utf8") : "");
  const list = (text) => text.split(/\r?\n/).map((line) => line.replace(/#.*$/, "").trim().toLowerCase()).filter(Boolean);
  return {
    words: new Set(list(read(dictFile))),
    allow: new Set(list(read(join(DATA_DIR, "allowlist.txt"))))
  };
}

// "Azerbaijan", "Burkina Faso", "MRI": a capitalised word in the source is a
// name or an acronym, and the dictionary deliberately has neither.
function namesIn(answer) {
  return new Set((String(answer).match(/\b[A-Z][A-Za-z'-]*/g) || []).map((word) => word.toLowerCase()));
}

export function spellingProblems(prompts, dict) {
  const problems = [];
  for (const prompt of prompts) {
    for (const [letter, data] of Object.entries(prompt.letters || {})) {
      for (const answer of [...(data.accepted || []), ...(data.rare || [])]) {
        const names = namesIn(answer);
        const tokens = String(answer).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(" ").filter((t) => t.length > 1);
        for (const token of tokens) {
          if (/^\d+$/.test(token)) continue;
          if (dict.words.has(token) || dict.allow.has(token) || names.has(token)) continue;
          problems.push({ promptId: prompt.id, letter, answer, token });
        }
      }
    }
  }
  return problems;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const dict = loadDictionary();
  const problems = spellingProblems(loadPrompts(), dict);

  if (process.argv.includes("--missing")) {
    console.log([...new Set(problems.map((problem) => problem.token))].sort().join("\n"));
    process.exit(problems.length ? 1 : 0);
  }

  for (const problem of problems) {
    console.log(`${problem.promptId}/${problem.letter} "${problem.answer}" — unknown word "${problem.token}"`);
  }
  console.log(
    `${dict.words.size} dictionary words, ${dict.allow.size} allowlisted; ${problems.length} unknown word${problems.length === 1 ? "" : "s"}.`
  );
  process.exit(problems.length ? 1 : 0);
}
