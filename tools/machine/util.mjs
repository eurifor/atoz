/*
 * Small shared helpers for the AtoZ content machine: paths, a seeded RNG, a
 * deterministic log sink and table printing. No dependencies.
 */
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("");

export const resolvePath = (path) => (path ? resolve(ROOT, path) : ROOT);

export function ensureDir(path) {
  mkdirSync(path, { recursive: true });
  return path;
}

export function readJson(path) {
  return JSON.parse(readFileSync(resolvePath(path), "utf8"));
}

export function writeJson(path, value) {
  const full = resolvePath(path);
  ensureDir(dirname(full));
  writeFileSync(full, `${JSON.stringify(value, null, 2)}\n`);
  return full;
}

export function appendJsonl(path, value) {
  const full = resolvePath(path);
  ensureDir(dirname(full));
  appendFileSync(full, `${JSON.stringify(value)}\n`);
  return full;
}

export const nowIso = () => new Date().toISOString();
export const utcDay = (date = new Date()) => date.toISOString().slice(0, 10);

export function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

export const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/** Deterministic 32-bit PRNG so a seed reproduces a run exactly. */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function seedFrom(text) {
  return parseInt(sha256(String(text)).slice(0, 8), 16);
}

export function pick(list, rand) {
  if (!list.length) return null;
  return list[Math.floor(rand() * list.length) % list.length];
}

export function shuffle(list, rand) {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** Round to 3 decimals without trailing float noise in reports. */
export const round = (value, places = 3) => {
  const factor = 10 ** places;
  return Math.round(Number(value) * factor) / factor;
};

/**
 * Deterministic JSONL log. No timestamps, no run ids: two seeded dry runs must
 * produce byte-identical logs, which is how reproducibility is proven.
 */
export function createLog(path) {
  const full = resolvePath(path);
  ensureDir(dirname(full));
  writeFileSync(full, "");
  let seq = 0;
  return {
    path: full,
    event(name, fields = {}) {
      seq += 1;
      const record = { seq, event: name, ...fields };
      appendFileSync(full, `${JSON.stringify(record)}\n`);
      return record;
    },
    get count() {
      return seq;
    }
  };
}

/**
 * Let stdout/stderr finish writing before the process exits. On a Windows
 * console these writes go through a libuv async handle; exiting while one is
 * still closing aborts the process (nodejs/node#56645). Call this once, after
 * every console write and before the script returns.
 */
export async function flushOutput() {
  await Promise.all(
    [process.stdout, process.stderr].map(
      (stream) =>
        new Promise((done) => {
          if (!stream || stream.destroyed) return done();
          try {
            stream.write("", () => done());
          } catch {
            done();
          }
        })
    )
  );
  // One macrotask so any handle the write awakened has finished closing.
  await new Promise((done) => setImmediate(done));
  await new Promise((done) => setTimeout(done, 0));
}

export function formatTable(rows, { indent = "" } = {}) {
  if (!rows.length) return `${indent}(nothing to show)`;
  const headers = Object.keys(rows[0]);
  const widths = headers.map((h) =>
    Math.max(String(h).length, ...rows.map((r) => String(r[h] ?? "").length))
  );
  const line = (cells) => `${indent}${cells.map((c, i) => String(c ?? "").padEnd(widths[i])).join("  ")}`;
  return [line(headers), indent + widths.map((w) => "-".repeat(w)).join("  "), ...rows.map((r) => line(headers.map((h) => r[h])))].join("\n");
}

export function fileExists(path) {
  return existsSync(resolvePath(path));
}

export const joinRoot = (...parts) => join(ROOT, ...parts);
