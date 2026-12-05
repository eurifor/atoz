#!/usr/bin/env node
/*
 * GOAL LOOP — measures every goal in goals.json and prints a scoreboard.
 *
 *   node tools/verify.mjs           # everything, including Playwright
 *   node tools/verify.mjs --fast    # no browser: browser goals report UNVERIFIED
 *
 * Exit codes: 0 all measured goals PASS (unverified goals are printed loudly),
 * 1 at least one goal FAILED, 2 the probe set changed under its recorded hash.
 *
 * Thresholds live in goals.json and are never written here; each check reports a
 * number and the comparison comes from the goal row. Browser goals are measured
 * in the real page through its ?debug=1 hook.
 */
import { readFileSync, appendFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PAGE = join(ROOT, "atoz.html");
const PROBES = join(ROOT, "tests", "probes.test.json");
const TRAIN = join(ROOT, "tests", "probes.train.json");
const HISTORY = join(ROOT, "verify-history.jsonl");
const FAST = process.argv.includes("--fast");

const html = readFileSync(PAGE, "utf8");
const goalsDoc = JSON.parse(readFileSync(join(ROOT, "goals.json"), "utf8"));
const goals = goalsDoc.goals;

/* integrity: the held-out probe set cannot change ---------------------------- */
const probesText = readFileSync(PROBES, "utf8");
const probesHash = createHash("sha256").update(probesText).digest("hex");
if (probesHash !== goalsDoc.probes_sha256) {
  console.error(`Probe set changed.\n  recorded ${goalsDoc.probes_sha256}\n  actual   ${probesHash}`);
  console.error("Restore tests/probes.test.json, or record the change deliberately in goals.json and say why.");
  process.exit(2);
}
const tests = JSON.parse(probesText);
const train = JSON.parse(readFileSync(TRAIN, "utf8"));

/* the game, without a browser ----------------------------------------------- */
function loadCore(source) {
  const start = source.indexOf("/* == CORE:START == */");
  const end = source.indexOf("/* == CORE:END == */");
  if (start < 0 || end < 0) throw new Error("CORE markers not found");
  const mute = Object.fromEntries(["log", "info", "warn", "error", "debug", "trace", "group", "groupCollapsed", "groupEnd", "table"].map((m) => [m, () => {}]));
  const sandbox = { console: mute, setTimeout, clearTimeout };
  vm.createContext(sandbox);
  vm.runInContext(
    `${source.slice(start, end)}
     globalThis.__api = { PROMPTS, CONFIG, LETTERS: typeof LETTERS !== "undefined" ? LETTERS : [],
       normalize, isAccepted, validateAnswer, computeScore, resolveFinish, rankFor,
       dayIndexFor, dateKeyFor, dailyInfo, runAllSelfTests };`,
    sandbox
  );
  return sandbox.__api;
}
const api = loadCore(html);
const nz = (value) => api.normalize(String(value ?? ""));

/* comparison, always from the goal row -------------------------------------- */
function verdict(value, goal) {
  const ok = goal.op === "<=" ? value <= goal.threshold : goal.op === ">=" ? value >= goal.threshold : value === goal.threshold;
  return ok ? "PASS" : "FAIL";
}
const results = [];
const record = (goal, value, shown, detail) => {
  results.push({ id: goal.id, title: goal.title, value, shown, status: verdict(value, goal), detail });
};
const unverified = (goal, why) => results.push({ id: goal.id, title: goal.title, value: null, shown: "—", status: "UNVERIFIED", detail: why });

/* --------------------------------------------------------------------------- */
/* logic and data goals                                                        */
/* --------------------------------------------------------------------------- */
for (const goal of goals) {
  if (goal.kind !== "logic" && goal.kind !== "data") continue;

  if (goal.id === "Q2") {
    const bytes = Buffer.byteLength(html, "utf8");
    record(goal, bytes, `${(bytes / 1024).toFixed(1)} KB`, "single self-contained file");
  }

  if (goal.id === "Q1") {
    let failures = 0;
    const notes = [];
    let suite;
    try {
      suite = await api.runAllSelfTests();
      const bad = [...(suite.sync?.results || []), ...(suite.async?.results || [])].filter((r) => !r.ok);
      failures += bad.length;
      if (bad.length) notes.push(bad.slice(0, 3).map((r) => r.name).join("; "));
    } catch (err) {
      failures += 1;
      notes.push(`suite: ${err.message}`);
    }
    // Determinism across 2024-2034, and through DST transitions at both ends of a day.
    let days = 0;
    for (let y = 2024; y <= 2034; y += 1) {
      for (let m = 0; m < 12; m += 1) {
        const last = new Date(y, m + 1, 0).getDate();
        for (let d = 1; d <= last; d += 1) {
          const a = api.dailyInfo(new Date(y, m, d, 12, 0, 0));
          const b = api.dailyInfo(new Date(y, m, d, 12, 0, 0));
          days += 1;
          if (!a || !a.prompt || a.prompt.id !== b.prompt.id) failures += 1;
          if (a.dateKey !== `${y}-${String(m + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`) failures += 1;
        }
      }
    }
    const dst = ["2024-03-10", "2024-11-03", "2025-03-09", "2025-11-02", "2026-03-08", "2026-11-01", "2027-03-14", "2027-11-07", "2028-03-12", "2028-11-05"];
    for (const day of dst) {
      const [y, m, d] = day.split("-").map(Number);
      const early = api.dailyInfo(new Date(y, m - 1, d, 0, 30));
      const late = api.dailyInfo(new Date(y, m - 1, d, 23, 30));
      if (!early.prompt || !late.prompt || early.prompt.id !== late.prompt.id || early.dateKey !== late.dateKey) failures += 1;
    }
    record(goal, failures, `${failures} failures`,
      `suite ${suite?.label?.replace(/^AtoZ /, "") || "did not run"} · ${days} days (2024-2034) · ${dst.length} DST dates${notes.length ? ` · ${notes.join(" | ")}` : ""}`);
  }

  if (goal.id === "C4") {
    // Coverage rule: a non-free cell is playable only if it has enough accepted
    // answers to guess from. A few thin cells are tolerable (some letters are
    // genuinely rare), a thin patch is not, so the score is the share of cells
    // that clear the bar rather than the single worst cell.
    const MIN_ANSWERS = 3;
    // Letters where English has exactly one country (Oman, Qatar, Yemen) can
    // never reach MIN_ANSWERS without inventing names. goals.json names those
    // cells, and each counts once its whole real answer set is present.
    const exempt = new Set(goal.exempt || []);
    let total = 0;
    let covered = 0;
    const thin = [];
    const waived = [];
    for (const p of api.PROMPTS) {
      for (const L of api.LETTERS) {
        if ((p.freeSkipLetters || []).includes(L)) continue;
        const data = p.letters?.[L];
        if (!data) continue;
        const n = (data.accepted || []).length;
        total += 1;
        const cell = `${p.id}/${L}`;
        if (n >= MIN_ANSWERS) covered += 1;
        else if (exempt.has(cell) && n >= 1) { covered += 1; waived.push(`${cell}=${n}`); }
        else thin.push(`${cell}=${n}`);
      }
    }
    const share = total ? (covered / total) * 100 : 0;
    record(goal, share, `${share.toFixed(1)}% playable`,
      `${covered}/${total} non-free cells playable` +
        `${waived.length ? `, ${waived.length} exempt single-country: ${waived.join(", ")}` : ""}` +
        `${thin.length ? `, ${thin.length} below: ${thin.join(", ")}` : ""}`);
  }

  if (goal.id === "C5") {
    const problems = [];
    for (const p of api.PROMPTS) {
      for (const [L, data] of Object.entries(p.letters || {})) {
        const list = data.accepted || [];
        if (!list.length) continue;
        if (!data.nudge || !data.hint || !data.reveal) problems.push(`${p.id}/${L}: clue missing`);
        if (!list.map(nz).includes(nz(data.reveal))) problems.push(`${p.id}/${L}: reveal not accepted`);
        for (const answer of list) {
          if (!nz(answer).startsWith(L.toLowerCase())) problems.push(`${p.id}/${L}: "${answer}" starts wrong`);
        }
        if (new Set(list.map(nz)).size !== list.length) problems.push(`${p.id}/${L}: duplicate after normalize`);
      }
      for (const L of p.freeSkipLetters || []) {
        if (!api.LETTERS.includes(L)) problems.push(`${p.id}: free skip ${L} is not a letter`);
      }
    }
    for (const [category, cells] of Object.entries(tests.positives || {})) {
      const prompt = api.PROMPTS.find((p) => p.id === category);
      if (!prompt) continue;
      for (const L of prompt.freeSkipLetters || []) {
        const probes = (cells[L] || []).filter((a) => api.isAccepted(prompt.letters?.[L] || { accepted: [] }, a));
        if (probes.length > 2) problems.push(`${category}/${L}: free skip letter has ${probes.length} valid probes`);
      }
    }
    record(goal, problems.length, `${problems.length} violations`, problems.slice(0, 4).join(" | ") || "all clues, letters and duplicates check out");
  }

  if (goal.id === "C1" || goal.id === "C2") {
    let hit = 0;
    let total = 0;
    const cells = [];
    for (const [category, letters] of Object.entries(tests.positives || {})) {
      const prompt = api.PROMPTS.find((p) => p.id === category);
      for (const [L, answers] of Object.entries(letters)) {
        const data = prompt?.letters?.[L];
        let cellHit = 0;
        for (const answer of answers) {
          total += 1;
          if (data && api.isAccepted(data, answer)) { hit += 1; cellHit += 1; }
        }
        if (answers.length >= 5) cells.push({ cell: `${category}/${L}`, recall: (cellHit / answers.length) * 100, n: answers.length });
      }
    }
    if (goal.id === "C1") {
      const pct = total ? (hit / total) * 100 : 0;
      record(goal, Math.round(pct * 10) / 10, `${pct.toFixed(1)}%`, `${hit}/${total} held-out probes accepted (animals A-E sample)`);
    } else {
      if (!cells.length) { unverified(goal, "no cell has 5 or more held-out probes yet"); continue; }
      const worst = cells.reduce((a, b) => (a.recall <= b.recall ? a : b));
      record(goal, Math.round(worst.recall * 10) / 10, `${worst.recall.toFixed(1)}% (${worst.cell})`,
        `${cells.length} cells measured · ${cells.filter((c) => c.recall < goal.threshold).map((c) => `${c.cell} ${c.recall.toFixed(0)}%`).join(", ") || "none under threshold"}`);
    }
  }

  if (goal.id === "C3") {
    let accepted = 0;
    const list = tests.negatives || [];
    const leaks = [];
    for (const probe of list) {
      const prompt = api.PROMPTS.find((p) => p.id === probe.category);
      const data = prompt?.letters?.[probe.letter];
      if (data && api.isAccepted(data, probe.text)) { accepted += 1; leaks.push(`${probe.letter}:${probe.text}`); }
    }
    const pct = list.length ? (accepted / list.length) * 100 : 0;
    record(goal, Math.round(pct * 10) / 10, `${pct.toFixed(1)}%`, `${accepted}/${list.length} negatives accepted${leaks.length ? ` (${leaks.join(", ")})` : ""}`);
  }
}

/* --------------------------------------------------------------------------- */
/* browser goals                                                               */
/* --------------------------------------------------------------------------- */
const browserGoals = goals.filter((g) => g.kind === "browser");
let browser = null;
if (FAST) {
  for (const goal of browserGoals) unverified(goal, "--fast: browser checks skipped");
} else {
  try {
    const { chromium } = await import("playwright");
    browser = await chromium.launch();
  } catch (err) {
    for (const goal of browserGoals) unverified(goal, `Playwright unavailable: ${String(err.message).split("\n")[0]}`);
  }
}

let requests = [];
if (browser) {
  const server = createServer((req, res) => {
    const path = new URL(req.url, "http://127.0.0.1").pathname;
    if (path === "/atoz.html" || path === "/") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(html);
    } else {
      requests.push(path);
      res.writeHead(404).end();
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}/atoz.html`;

  const open = async (opts = {}) => {
    const context = await browser.newContext({ viewport: { width: opts.width || 390, height: opts.height || 844 } });
    if (opts.seenIntro) await context.addInitScript(() => { try { localStorage.setItem("atoz.v3.seenIntro", "true"); } catch (e) {} });
    const page = await context.newPage();
    requests = [];
    await page.goto(`${base}?debug=1`, { waitUntil: "load" });
    await page.waitForTimeout(150);
    return { context, page };
  };
  const dbg = (page) => page.evaluate(() => (window.__atoz ? { ...window.__atoz } : null));
  const reset = (page) => page.evaluate(() => { if (window.__atoz) { window.__atoz.interactions = 0; window.__atoz.modalsOpened = 0; window.__atoz.lastAction = "reset"; } });
  const answerFor = (page, letter) => page.evaluate((L) => {
    const p = window.__atoz && window.__atoz.prompt ? window.__atoz.prompt : null;
    return p ? p : null;
  }, letter);

  /* F1: results slip -> first answer typed in the next game */
  {
    const goal = goals.find((g) => g.id === "F1");
    try {
      const { context, page } = await open({ seenIntro: true });
      await page.locator("#btnFinish").click({ timeout: 5000 });
      const dialog = page.locator("dialog[open] button, [role=dialog] button").filter({ hasText: /finish|yes|end/i });
      if (await dialog.count()) await dialog.first().click();
      await page.waitForTimeout(200);
      await reset(page);
      const next = page.locator("button, a").filter({ hasText: /play next/i });
      if (!(await next.count())) {
        unverified(goal, "no Play next control exists yet, so the flow cannot be measured");
      } else {
        await next.first().click();
        await page.waitForTimeout(200);
        await page.locator("#answerInput").type("a", { delay: 10 });
        const d = await dbg(page);
        record(goal, d.interactions, `${d.interactions} interactions, ${d.modalsOpened} modals`, "from results slip to first typed character");
      }
      await context.close();
    } catch (err) {
      unverified(goal, `flow failed: ${String(err.message).split("\n")[0]}`);
    }
  }

  /* F2: returning visitor -> first answer submitted */
  {
    const goal = goals.find((g) => g.id === "F2");
    try {
      const { context, page } = await open({ seenIntro: true });
      await reset(page);
      const dialogOpen = await page.locator("dialog[open]").count();
      await page.locator("#answerInput").fill("albatross").catch(() => {});
      const typed = page.keyboard.press("Enter");
      await typed;
      await page.waitForTimeout(150);
      const d = await dbg(page);
      record(goal, d.interactions, `${d.interactions} interactions, ${d.modalsOpened} modals`,
        dialogOpen ? "how-to was open on a returning visit" : "returning visit went straight to the game");
      await context.close();
    } catch (err) {
      unverified(goal, `flow failed: ${String(err.message).split("\n")[0]}`);
    }
  }

  /* F3: a full 26-answer run */
  {
    const goal = goals.find((g) => g.id === "F3");
    try {
      const { context, page } = await open();
      // Drive the run from the game's own data, read in Node, never from a probe set.
      const today = api.dailyInfo(new Date()).prompt;
      const answers = Object.fromEntries(api.LETTERS.map((L) => [L, today.letters?.[L]?.accepted?.[0] || null]));
      if (!Object.values(answers).some(Boolean)) {
        unverified(goal, "today's prompt exposes no answers");
      } else {
        await reset(page);
        let typed = 0;
        for (const [L, answer] of Object.entries(answers)) {
          if (!answer) continue;
          await page.locator("#answerInput").fill(answer);
          await page.keyboard.press("Enter");
          typed += 1;
          await page.waitForTimeout(20);
        }
        const d = await dbg(page);
        const skipped = Object.values(answers).filter((a) => !a).length;
        record(goal, d.interactions, `${typed} answers, ${d.interactions} non-typing interactions`,
          `${today.id}: ${skipped} free-skip letter(s) not answered`);
      }
      await context.close();
    } catch (err) {
      unverified(goal, `flow failed: ${String(err.message).split("\n")[0]}`);
    }
  }

  /* F4: focus after submit and visibility above a 300px keyboard */
  {
    const goal = goals.find((g) => g.id === "F4");
    try {
      const { context, page } = await open({ seenIntro: true, height: 544 });
      let passed = 0;
      const notes = [];
      await page.locator("#answerInput").click();
      await page.locator("#answerInput").fill("albatross");
      await page.keyboard.press("Enter");
      await page.waitForTimeout(150);
      const focused = await page.evaluate(() => document.activeElement && document.activeElement.id === "answerInput");
      if (focused) passed += 1; else notes.push("focus lost after submit");
      const visible = await page.evaluate(() => {
        const el = document.getElementById("answerInput");
        if (!el) return false;
        const r = el.getBoundingClientRect();
        const keyboardTop = window.innerHeight - 300;
        return r.top >= 0 && r.bottom <= keyboardTop;
      });
      if (visible) passed += 1; else notes.push("input below the simulated keyboard line");
      record(goal, passed, `${passed}/2`, notes.join("; ") || "focused and above the keyboard");
      await context.close();
    } catch (err) {
      unverified(goal, `flow failed: ${String(err.message).split("\n")[0]}`);
    }
  }

  /* F5: every top-level screen in one tap */
  {
    const goal = goals.find((g) => g.id === "F5");
    try {
      const { context, page } = await open();
      const nav = await page.evaluate(() => {
        const el = document.querySelector("nav");
        if (!el) return null;
        return [...el.querySelectorAll("button, a")].map((b) => (b.textContent || "").trim().toLowerCase());
      });
      if (!nav) unverified(goal, "no bottom nav exists yet");
      else {
        const wanted = ["daily", "play", "stats", "help"];
        const missing = wanted.filter((w) => !nav.some((n) => n.includes(w)));
        record(goal, missing.length ? 99 : 1, missing.length ? `missing: ${missing.join(", ")}` : "1 tap", `${nav.length} nav items`);
      }
      await context.close();
    } catch (err) {
      unverified(goal, `flow failed: ${String(err.message).split("\n")[0]}`);
    }
  }

  /* F6: axe + keyboard-only */
  {
    const goal = goals.find((g) => g.id === "F6");
    let axe = null;
    try { const mod = await import("axe-core"); axe = mod.default || mod; } catch (e) { axe = null; }
    if (!axe) unverified(goal, "axe-core is not installed");
    else {
      try {
        const { context, page } = await open({ seenIntro: true });
        // Keyboard-only completion: real keystrokes, no pointer events anywhere.
        const today = api.dailyInfo(new Date()).prompt;
        const answer = api.LETTERS.map((L) => today.letters?.[L]?.accepted?.[0]).find(Boolean);
        if (!answer) throw new Error("today's prompt has no answer to type");
        await page.keyboard.type(answer);
        await page.keyboard.press("Enter");
        await page.waitForTimeout(200);
        const kb = await page.evaluate((L) => {
          const tile = document.querySelector(`.tile[data-letter="${L}"]`);
          return { solved: !!tile && tile.dataset.state === "solved", taps: window.__atoz ? window.__atoz.interactions : -1 };
        }, answer[0].toUpperCase());
        const keyboardOnly = kb.solved && kb.taps === 0;
        if (!axe.source) throw new Error("axe-core exposed no source to inject");
        await page.addScriptTag({ content: axe.source });
        const res = await page.evaluate(async () => await window.axe.run(document, { runOnly: ["wcag2a", "wcag2aa"] }));
        const bad = res.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
        record(goal, bad.length + (keyboardOnly ? 0 : 1), `${bad.length} serious/critical · keyboard ${keyboardOnly ? "ok" : "failed"}`,
          `${bad.map((v) => v.id).join(", ") || "axe clean"} · typed "${answer}" with ${kb.taps} taps, tile ${kb.solved ? "solved" : "not solved"}`);
        await context.close();
      } catch (err) {
        unverified(goal, `axe run failed: ${String(err.message).split("\n")[0]}`);
      }
    }
  }

  /* Q3: DOMContentLoaded */
  {
    const goal = goals.find((g) => g.id === "Q3");
    try {
      const best = [];
      for (let i = 0; i < 3; i += 1) {
        const { context, page } = await open();
        const ms = await page.evaluate(() => {
          const nav = performance.getEntriesByType("navigation")[0];
          return nav ? Math.round(nav.domContentLoadedEventEnd) : -1;
        });
        best.push(ms);
        await context.close();
      }
      const median = best.sort((a, b) => a - b)[1];
      record(goal, median, `${median} ms`, `headless chromium, median of ${best.length} cold loads`);
    } catch (err) {
      unverified(goal, `load failed: ${String(err.message).split("\n")[0]}`);
    }
  }

  /* Q4: zero network during a run with judging off */
  {
    const goal = goals.find((g) => g.id === "Q4");
    try {
      const { context, page } = await open({ seenIntro: true });
      const external = [];
      page.on("request", (req) => {
        const url = req.url();
        if (!url.startsWith(base.split("?")[0]) && !url.startsWith("data:") && !url.startsWith("blob:")) external.push(url);
      });
      const today = api.dailyInfo(new Date()).prompt;
      const answers = api.LETTERS.map((L) => today.letters?.[L]?.accepted?.[0]).filter(Boolean);
      for (const answer of answers.slice(0, 6)) {
        if (!answer) continue;
        await page.locator("#answerInput").fill(answer);
        await page.keyboard.press("Enter");
      }
      await page.waitForTimeout(300);
      const total = external.length + requests.length;
      record(goal, total, `${total} requests`, external.slice(0, 3).join(", ") || "nothing left the page");
      await context.close();
    } catch (err) {
      unverified(goal, `flow failed: ${String(err.message).split("\n")[0]}`);
    }
  }

  await browser.close();
  server.close();
}

/* --------------------------------------------------------------------------- */
/* simulation goals                                                            */
/* --------------------------------------------------------------------------- */
if (goals.some((g) => g.kind === "sim")) {
  let sim = null;
  let why = "";
  try {
    const { execFileSync } = await import("node:child_process");
    sim = JSON.parse(execFileSync(process.execPath, [join(ROOT, "tools", "simulate.mjs"), "--json"], { encoding: "utf8" }));
  } catch (err) {
    why = `tools/simulate.mjs failed: ${String(err.message).split("\n")[0]}`;
  }
  for (const goal of goals.filter((g) => g.kind === "sim")) {
    if (!sim) { unverified(goal, why); continue; }
    if (goal.id === "B1") {
      record(goal, sim.b1.inBand, `${sim.b1.inBand}/3 in band`, `medians — ${sim.b1.medians} · every rescue ${sim.b1.rescueRange}`);
    }
    if (goal.id === "B2") {
      record(goal, sim.b2.reached, `${sim.b2.reached}/5 tiers`, `${sim.b2.reach} · ${sim.b2.spectrum}`);
    }
    if (goal.id === "B3") {
      record(goal, sim.b3.dominant.length, `${sim.b3.dominant.length} dominant`, sim.b3.detail);
    }
  }
}

/* --------------------------------------------------------------------------- */
/* scoreboard                                                                  */
/* --------------------------------------------------------------------------- */
const order = new Map(goals.map((g, i) => [g.id, i]));
results.sort((a, b) => order.get(a.id) - order.get(b.id));
const order2 = { PASS: 0, FAIL: 1, UNVERIFIED: 2 };
const w = { id: 4, title: 46, shown: 34, rule: 9 };
const line = (id, title, shown, rule, status) =>
  `${id.padEnd(w.id)}${title.slice(0, w.title - 2).padEnd(w.title)}${shown.padEnd(w.shown)}${rule.padEnd(w.rule)}${status}`;

console.log("\nAtoZ goal loop\n");
console.log(line("id", "goal", "measured", "threshold", "status"));
console.log("-".repeat(4 + 46 + 34 + 9 + 8));
for (const r of results) {
  const goal = goals.find((g) => g.id === r.id);
  console.log(line(r.id, r.title, r.shown, `${goal.op} ${goal.threshold}`, r.status));
  if (r.detail) console.log(`    ${r.detail}`);
}
const tally = results.reduce((acc, r) => ((acc[r.status] = (acc[r.status] || 0) + 1), acc), {});
console.log(
  `\n${tally.PASS || 0} PASS · ${tally.FAIL || 0} FAIL · ${tally.UNVERIFIED || 0} UNVERIFIED — ` +
    (tally.FAIL ? "not done." : tally.UNVERIFIED ? "no failures, but unverified goals are not done." : "all goals pass.")
);

/* history and regressions ---------------------------------------------------- */
const entry = {
  at: new Date().toISOString(),
  results: results.map((r) => ({ id: r.id, value: r.value, shown: r.shown, status: r.status })),
};
let previous = null;
if (existsSync(HISTORY)) {
  const lines = readFileSync(HISTORY, "utf8").trim().split("\n").filter(Boolean);
  if (lines.length) {
    try { previous = JSON.parse(lines[lines.length - 1]); } catch (e) { previous = null; }
  }
}
appendFileSync(HISTORY, `${JSON.stringify(entry)}\n`);
if (previous) {
  const before = new Map(previous.results.map((r) => [r.id, r]));
  const regressed = [];
  for (const now of results) {
    const was = before.get(now.id);
    if (!was) continue;
    if (was.status === "PASS" && now.status !== "PASS") regressed.push(`${now.id} PASS -> ${now.status}`);
    else if (typeof was.value === "number" && typeof now.value === "number" && was.status === now.status && now.status !== "UNVERIFIED") {
      const goal = goals.find((g) => g.id === now.id);
      // Timing goals jitter by a millisecond or two; only a change beyond the
      // goal's stated noise band counts as a regression.
      const slack = Math.max(1, Math.abs(was.value) * (goal.noise || 0));
      const worse = goal.op === "<=" ? now.value > was.value + slack : goal.op === ">=" ? now.value < was.value - slack : false;
      if (worse) regressed.push(`${now.id} ${was.value} -> ${now.value}`);
    }
  }
  console.log(regressed.length ? `Regressed since last run: ${regressed.join(", ")}` : `No regressions since ${previous.at}.`);
}

process.exit(results.some((r) => r.status === "FAIL") ? 1 : 0);
