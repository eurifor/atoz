/*
 * The machine must judge answers exactly as the live page does. This drives
 * 200 sampled cases through window.__atozCore in real Chromium (?debug=1) and
 * compares ok/reason with the CORE block the machine loads from atoz.html.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { test } from "node:test";
import { loadGame } from "../../tools/prompts.mjs";
import { ROOT } from "../../tools/machine/util.mjs";

const html = readFileSync(resolve(ROOT, "atoz.html"), "utf8");
const game = loadGame();

function sampleCases() {
  const positives = [];
  for (const prompt of game.prompts) {
    for (const letter of "ABCDEFGHIJKLMNOPQRSTUVWXYZ") {
      const word = prompt.letters?.[letter]?.accepted?.[0];
      if (word) positives.push({ category: prompt.id, letter, text: word });
    }
  }
  const negatives = JSON.parse(readFileSync(resolve(ROOT, "tests/probes.test.json"), "utf8")).negatives || [];
  const rejections = negatives.map((probe) => ({ category: probe.category, letter: probe.letter, text: probe.text }));
  const mutations = positives
    .filter((probe) => probe.text.length >= 5 && !probe.text.includes(" "))
    .map((probe) => ({ ...probe, text: `${probe.text.slice(0, 2)}${probe.text[3]}${probe.text[2]}${probe.text.slice(4)}` }));

  const stride = (list, count) => {
    if (!list.length) return [];
    const step = Math.max(1, Math.floor(list.length / count));
    const out = [];
    for (let i = 0; i < list.length && out.length < count; i += step) out.push(list[i]);
    return out;
  };
  const cases = [...stride(positives, 120), ...stride(mutations, 40), ...stride(rejections, 40)];
  // The negatives file is short; pad from the positive/mutation pools so the
  // sample is always exactly 200 cases.
  const pool = [...mutations, ...positives];
  for (let i = 0; cases.length < 200 && i < pool.length * 2; i += 1) cases.push(pool[i % pool.length]);
  return cases.slice(0, 200);
}

test("200 sampled cases agree with the live page's validateAnswer", { timeout: 120000 }, async () => {
  const cases = sampleCases();
  assert.equal(cases.length, 200);

  const server = createServer((req, res) => {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(html);
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address();

  const { chromium } = await import("playwright");
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${port}/atoz.html?debug=1`, { waitUntil: "load" });
    await page.waitForFunction(() => !!window.__atozCore);
    const browserVerdicts = await page.evaluate((items) => {
      const core = window.__atozCore;
      return items.map((item) => {
        const prompt = core.PROMPTS.find((p) => p.id === item.category);
        const result = core.validateAnswer(prompt, item.letter, item.text);
        return { ok: result.ok, reason: result.reason };
      });
    }, cases);

    const mismatches = [];
    cases.forEach((item, index) => {
      const prompt = game.prompts.find((p) => p.id === item.category);
      const machine = game.validateAnswer(prompt, item.letter, item.text);
      const browser = browserVerdicts[index];
      if (machine.ok !== browser.ok || machine.reason !== browser.reason) {
        mismatches.push({ case: item, machine, browser });
      }
    });
    assert.deepEqual(mismatches, [], `${mismatches.length} disagreements with the live page`);
  } finally {
    await browser.close();
    await new Promise((done) => server.close(done));
  }
});
