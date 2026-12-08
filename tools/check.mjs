#!/usr/bin/env node
/*
 * DEV TOOL — the one command that verifies a content edit.
 *
 *   npm test                 # same as: node tools/check.mjs
 *   node tools/check.mjs --verbose
 *   node tools/check.mjs --file=copy.html   # check a copy before applying it
 *
 * Five sections, any failure exits 1:
 *   parse      atoz.html still compiles and its CORE block still loads
 *   self-tests the page's own suite: letters, reveals, hints present,
 *              duplicates, free skips and rare membership are all its job
 *   data       the two things the suite cannot see: a hint that spells out its
 *              own reveal, and an answer that also counts for another letter
 *              once the game's lenient matching is applied
 *   methods    data/loopholes.json and the copy embedded in atoz.html agree,
 *              and every unpatched method is shaped like something playable
 *   spelling   tools/spell.mjs, every curated word against a real word list
 *
 * It reads atoz.html (or --file) and nothing else; it never writes.
 */
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import vm from "node:vm";
import { ROOT, loadGameText, parseArgs } from "./prompts.mjs";
import { loadDictionary, spellingProblems } from "./spell.mjs";

const { flags, value } = parseArgs();
const LIMIT = flags.has("--verbose") ? Infinity : 10;
const targetArg = value("file");
const target = targetArg ? resolve(ROOT, targetArg) : join(ROOT, "atoz.html");

const sections = [];
const fail = (name, problems, summary) => sections.push({ name, ok: false, problems, summary });
const pass = (name, summary) => sections.push({ name, ok: true, problems: [], summary });

let html = "";
try {
  html = readFileSync(target, "utf8");
} catch (err) {
  console.error(`Cannot read ${target}: ${err.message}`);
  process.exit(2);
}
let prompts = [];
let isAccepted = () => false;
let normalize = (value) => String(value ?? "");
let loopholes = null;

/* 1. parse ---------------------------------------------------------------- */
try {
  const script = html.match(/<script>([\s\S]*)<\/script>/);
  if (!script) throw new Error("<script> block not found");
  new Function(script[1]); // throws on a syntax error anywhere in the page
  ({ prompts, isAccepted, normalize, loopholes } = loadGameText(html));
  pass("parse", `${prompts.length} prompts, script compiles`);
} catch (err) {
  fail("parse", [err.message], "atoz.html does not load");
}

/* 2. self-tests ----------------------------------------------------------- */
if (prompts.length) {
  try {
    const core = html.slice(html.indexOf("/* == CORE:START == */"), html.indexOf("/* == CORE:END == */"));
    if (!core) throw new Error("CORE markers not found");
    // The suite prints its failures through console; keep it quiet but whole.
    const silent = {};
    for (const method of ["log", "info", "warn", "error", "debug", "trace", "group", "groupCollapsed", "groupEnd", "table"]) silent[method] = () => {};
    const sandbox = { console: silent, setTimeout, clearTimeout };
    vm.createContext(sandbox);
    vm.runInContext(`${core}\nglobalThis.__run = runAllSelfTests;`, sandbox);
    const result = await sandbox.__run();
    if (!result || !result.total) throw new Error("runAllSelfTests returned nothing");
    const failed = [...(result.sync?.results || []), ...(result.async?.results || [])].filter((r) => !r.ok);
    if (failed.length) fail("self-tests", failed.map((r) => `${r.name}${r.detail ? ` — ${r.detail}` : ""}`), `${failed.length} of ${result.total} failed`);
    else pass("self-tests", result.label.replace(/^AtoZ /, "").replace(/ · AtoZ /, " · "));
  } catch (err) {
    fail("self-tests", [err.message], "the suite could not run");
  }
}

/* 3. prompt data ---------------------------------------------------------- */
if (prompts.length) {
  const problems = [];
  const spellsOut = (hint, reveal) =>
    reveal.length >= 3 && new RegExp(`(^|\\s)${reveal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\\s|$)`).test(hint);

  for (const prompt of prompts) {
    const letters = Object.entries(prompt.letters || {}).filter(([, data]) => (data.accepted || []).length);
    for (const [letter, data] of letters) {
      if (data.hint && data.reveal && spellsOut(normalize(data.hint), normalize(data.reveal))) {
        problems.push(`${prompt.id}/${letter} hint "${data.hint}" spells out the reveal "${data.reveal}"`);
      }
    }
    // Exact repeats are the self-tests' job; this catches the lenient ones,
    // where a plural, an article or "and" makes the same answer fit twice.
    for (let i = 0; i < letters.length; i += 1) {
      for (let j = i + 1; j < letters.length; j += 1) {
        for (const answer of letters[i][1].accepted) {
          if (isAccepted(letters[j][1], answer)) problems.push(`${prompt.id} "${answer}" also counts for ${letters[j][0]}`);
        }
      }
    }
  }

  if (problems.length) fail("data", problems, `${problems.length} data problem${problems.length === 1 ? "" : "s"}`);
  else pass("data", "no hint gives itself away, no answer fits two letters");
}

/* 4. unpatched methods ---------------------------------------------------- */
// The registry ships twice on purpose: data/loopholes.json is the versioned
// source of truth, and atoz.html embeds a copy so the game stays one file. This
// section refuses a drift and checks the shape a method needs to be playable.
if (loopholes) {
  try {
    const problems = [];
    let file = null;
    try {
      file = JSON.parse(readFileSync(join(ROOT, "data", "loopholes.json"), "utf8"));
    } catch (err) {
      problems.push(`data/loopholes.json: ${err.message}`);
    }
    if (file && JSON.stringify(file) !== JSON.stringify(loopholes)) {
      problems.push("data/loopholes.json has drifted from the copy embedded in atoz.html");
    }
    const types = new Set(["namePattern", "prefixShell", "suffixShell", "article", "honorific", "fuzzy", "umbrella", "latin", "brandGeneric"]);
    const ids = new Set();
    const families = loopholes.families || {};
    for (const method of loopholes.methods || []) {
      const at = `method ${method.id || "?"}`;
      if (!method.id || ids.has(method.id)) problems.push(`${at}: missing or duplicate id`);
      ids.add(method.id);
      if (!method.displayName || !method.codexHint) problems.push(`${at}: player copy missing`);
      if (!types.has(method.type)) problems.push(`${at}: unknown type ${method.type}`);
      if (!method.params || typeof method.params !== "object") problems.push(`${at}: params missing`);
      if (!(Number(method.costDelta) >= 0)) problems.push(`${at}: costDelta`);
      if (!(Number(method.maxPerRun) >= 0)) problems.push(`${at}: maxPerRun`);
      if (!["enabled", "disabled"].includes(method.status)) problems.push(`${at}: status`);
      if (method.letters !== "*" && !(Array.isArray(method.letters) && method.letters.every((l) => /^[A-Z]$/.test(l)))) {
        problems.push(`${at}: letters must be "*" or A-Z`);
      }
      for (const family of method.families || []) {
        if (!Array.isArray(families[family])) problems.push(`${at}: unknown family ${family}`);
        else for (const id of families[family]) if (!prompts.some((p) => p.id === id)) problems.push(`${at}: family ${family} names missing prompt ${id}`);
      }
    }
    if (!loopholes.version) problems.push("registry version missing");
    const enabled = (loopholes.methods || []).filter((m) => m.status === "enabled").length;
    if (problems.length) fail("methods", problems, `${problems.length} registry problem${problems.length === 1 ? "" : "s"}`);
    else pass("methods", `${(loopholes.methods || []).length} unpatched methods (${enabled} enabled), registry ${loopholes.version} matches the data file`);
  } catch (err) {
    fail("methods", [err.message], "the registry could not be checked");
  }
}

/* 5. spelling ------------------------------------------------------------- */
if (prompts.length) {
  try {
    const dict = loadDictionary();
    const problems = spellingProblems(prompts, dict);
    const entries = prompts.reduce(
      (sum, p) => sum + Object.values(p.letters || {}).reduce((n, d) => n + (d.accepted || []).length + (d.rare || []).length, 0),
      0
    );
    if (problems.length) {
      fail("spelling", problems.map((p) => `${p.promptId}/${p.letter} "${p.answer}" — unknown word "${p.token}"`), `${problems.length} unknown word${problems.length === 1 ? "" : "s"} in ${entries} entries`);
    } else {
      pass("spelling", `${entries} entries, every word known (${dict.words.size.toLocaleString("en-US")} dictionary words + ${dict.allow.size} allowlisted)`);
    }
  } catch (err) {
    fail("spelling", [err.message], "spelling check could not run");
  }
}

/* report ------------------------------------------------------------------ */
const width = Math.max(...sections.map((s) => s.name.length));
console.log("AtoZ quality gate\n");
for (const section of sections) {
  console.log(`  ${section.name.padEnd(width)}  ${section.ok ? "ok  " : "FAIL"}  ${section.summary}`);
  for (const problem of section.problems.slice(0, LIMIT)) console.log(`      ${problem}`);
  if (section.problems.length > LIMIT) console.log(`      …and ${section.problems.length - LIMIT} more (--verbose)`);
}

const failed = sections.filter((s) => !s.ok);
console.log(
  failed.length
    ? `\n${failed.length} of ${sections.length} sections failed: ${failed.map((s) => s.name).join(", ")}.`
    : `\nAll ${sections.length} sections passed. atoz.html is fit to ship.`
);
process.exit(failed.length ? 1 : 0);
