/*
 * DEV TOOL — loads the PROMPTS data out of atoz.html without a browser.
 * Shared by audit.mjs, triage-disputes.mjs, rarity.mjs and rare.mjs.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export function loadGameText(html) {
  const start = html.indexOf("/* == CORE:START == */");
  const end = html.indexOf("/* == CORE:END == */");
  if (start < 0 || end < 0) throw new Error("atoz.html: CORE markers not found");
  const sandbox = { console: { log() {}, info() {}, error() {} } };
  vm.runInNewContext(
    `${html.slice(start, end)}\nglobalThis.__P = PROMPTS; globalThis.__ok = isAccepted; globalThis.__n = normalize;\n` +
      "globalThis.__v = wordVariants; globalThis.__val = validateAnswer; globalThis.__cfg = CONFIG;\n" +
      "globalThis.__auto = autocorrectAnswer; globalThis.__lh = LOOPHOLES;\n" +
      "globalThis.__start = startsWithLetter; globalThis.__near = nearMiss;\n" +
      "globalThis.__try = tryLoophole; globalThis.__ctx = loopholeCtx; globalThis.__note = noteLoopholeUse;\n" +
      "globalThis.__emoji = resultEmoji; globalThis.__count = countLoopholes; globalThis.__share = buildShareText;\n" +
      "globalThis.__thread = byThread; globalThis.__hist = buildHistoryEntry; globalThis.__mig = migrateCodex;\n" +
      "globalThis.__disc = discoverMethod; globalThis.__found = codexFoundCount; globalThis.__empty = codexEmpty;",
    sandbox
  );
  return {
    prompts: sandbox.__P,
    isAccepted: sandbox.__ok,
    normalize: sandbox.__n,
    wordVariants: sandbox.__v,
    validateAnswer: sandbox.__val,
    autocorrectAnswer: sandbox.__auto,
    startsWithLetter: sandbox.__start,
    nearMiss: sandbox.__near,
    config: sandbox.__cfg,
    loopholes: sandbox.__lh,
    tryLoophole: sandbox.__try,
    loopholeCtx: sandbox.__ctx,
    noteLoopholeUse: sandbox.__note,
    resultEmoji: sandbox.__emoji,
    countLoopholes: sandbox.__count,
    buildShareText: sandbox.__share,
    byThread: sandbox.__thread,
    buildHistoryEntry: sandbox.__hist,
    migrateCodex: sandbox.__mig,
    discoverMethod: sandbox.__disc,
    codexFoundCount: sandbox.__found,
    codexEmpty: sandbox.__empty,
  };
}

export function loadGame(filePath = resolve(ROOT, "atoz.html")) {
  return loadGameText(readFileSync(filePath, "utf8"));
}

export function loadPrompts(filePath) {
  return loadGame(filePath).prompts;
}

export function parseArgs(argv = process.argv.slice(2)) {
  const flags = new Set(argv.filter((a) => a.startsWith("--")));
  const rest = argv.filter((a) => !a.startsWith("--"));
  const value = (name) => {
    const hit = argv.find((a) => a.startsWith(`--${name}=`));
    return hit ? hit.slice(name.length + 3) : null;
  };
  return { flags, rest, value, dryRun: flags.has("--dry-run") };
}
