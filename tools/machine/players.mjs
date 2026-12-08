/*
 * PLAYERS: one request returns all 26 letters of answers for one category.
 *
 * Nothing from the game's accepted lists is sent to the model. The model gets
 * the category, its subtitle, which letters are free skips, and a persona. What
 * comes back is validated by the game's own validateAnswer(), extracted from
 * atoz.html, so a model's opinion never decides whether an answer is valid.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ROOT, LETTERS, seedFrom } from "./util.mjs";

export function loadPersonas(path = resolve(ROOT, "config/personas.json")) {
  const doc = JSON.parse(readFileSync(path, "utf8"));
  if (!Array.isArray(doc.personas) || !doc.personas.length) throw new Error("config/personas.json: no personas");
  return doc.personas;
}

export function personaById(personas, id) {
  const persona = personas.find((p) => p.id === id);
  if (!persona) throw new Error(`unknown persona: ${id}`);
  return persona;
}

export const PLAYER_SYSTEM = `You are a player in AtoZ, a daily word game. The game gives one category; players fill the letters A-Z with answers that begin with that letter and belong to the category.

How to answer:
- Give the answer words only, in lowercase. No explanations, no clues, no numbering.
- One to three answers per letter. Fewer is better than wrong.
- Only real words or real names that belong to the category. Never invent a word to fill a letter.
- Leave a letter out entirely when nothing comes to mind.
- A letter listed as a free skip has no common answer: leave it out.

You are a specific player with your own vocabulary and habits, not an oracle:
{style}

Reply with strict JSON only, no prose and no code fences:
{"answers":{"A":["..."],"B":["..."]}}
Only include keys for letters you answer. Never add other keys.`;

/** Deterministic seed for one persona/category cell, stable across resume. */
export function unitSeed(runSeed, personaId, categoryId) {
  return (Number(runSeed) ^ seedFrom(`${personaId}:${categoryId}`)) >>> 0;
}

export function playerMessages({ prompt, persona, seed }) {
  const free = (prompt.freeSkipLetters || []).join(", ") || "none";
  const system = PLAYER_SYSTEM.replace("{style}", persona.style || "You answer plainly.");
  const user = [
    `Category: ${prompt.title}`,
    prompt.subtitle ? `About it: ${prompt.subtitle}` : null,
    `Free-skip letters: ${free}`,
    "",
    `[atoz job=answers persona=${persona.id} category=${prompt.id} seed=${seed}]`
  ]
    .filter(Boolean)
    .join("\n");
  return [
    { role: "system", content: system },
    { role: "user", content: user }
  ];
}

/**
 * Validate every answer with the live page's own function. Duplicates within a
 * letter are dropped (the game accepts the word once; repeating it is noise),
 * and every rejection keeps the game's reason: empty | start | unknown.
 */
export function judgeUnit({ game, prompt, data }) {
  const answers = [];
  const rejected = [];
  const seen = new Set();
  const stats = { returned: 0, duplicates: 0, outOfRange: 0 };
  const block = data && typeof data.answers === "object" && data.answers ? data.answers : {};

  for (const [key, list] of Object.entries(block)) {
    const letter = String(key).toUpperCase();
    if (!LETTERS.includes(letter)) {
      stats.outOfRange += 1;
      continue;
    }
    if (!Array.isArray(list)) continue;
    for (const value of list) {
      const raw = typeof value === "string" ? value.trim() : "";
      stats.returned += 1;
      const verdict = game.validateAnswer(prompt, letter, raw);
      if (!raw) {
        answers.push({ letter, raw, normalized: "", ok: false, reason: "empty" });
        rejected.push({ letter, raw, normalized: "", reason: "empty" });
        continue;
      }
      if (seen.has(`${letter}:${verdict.normalized}`)) {
        stats.duplicates += 1;
        continue;
      }
      seen.add(`${letter}:${verdict.normalized}`);
      answers.push({ letter, raw, normalized: verdict.normalized, ok: verdict.ok, reason: verdict.reason });
      if (!verdict.ok) rejected.push({ letter, raw, normalized: verdict.normalized, reason: verdict.reason });
    }
  }
  return { answers, rejected, stats };
}
