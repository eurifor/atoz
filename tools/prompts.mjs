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
      "globalThis.__v = wordVariants; globalThis.__val = validateAnswer;",
    sandbox
  );
  return {
    prompts: sandbox.__P,
    isAccepted: sandbox.__ok,
    normalize: sandbox.__n,
    wordVariants: sandbox.__v,
    validateAnswer: sandbox.__val,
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
