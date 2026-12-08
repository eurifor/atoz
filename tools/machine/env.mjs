/*
 * Optional `.env` loading, so the endpoint and key live in one gitignored file
 * instead of a long-lived export in the shell.
 *
 * Precedence is the one Node's own --env-file uses: a variable already set in
 * the real environment wins over the file, so a one-off override still works.
 * Nothing here reads, prints or returns a value — callers keep asking the
 * environment, exactly as before. `.env` is in .gitignore; never commit it.
 */
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { ROOT } from "./util.mjs";

/** @returns {{ loaded: boolean, path: string }} loaded is false when the file is absent or unreadable. */
export function loadDotEnv(path = resolve(ROOT, ".env")) {
  if (!existsSync(path)) return { loaded: false, path };
  try {
    // Node 24: parses KEY=VALUE lines, ignores comments, never overrides the env.
    process.loadEnvFile(path);
    return { loaded: true, path };
  } catch {
    // A malformed .env must not stop a run that already has its variables set.
    return { loaded: false, path };
  }
}
