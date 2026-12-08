/*
 * TERM FINDERS (Phase 4): ask one model for members a category is missing.
 *
 * A finder is a discovery aid, never an authority. Its candidates are inserted as
 * ordinary `list` disputes, so the SAME verifier (family quorum) and the SAME
 * release gates judge them. Nothing here can accept a term, and nothing it finds
 * skips review.
 *
 * The request names the letters in the batch and what the game already accepts
 * for them, so the model is asked for genuinely missing members rather than a
 * restatement of the list. That is game data only: a category, letters, words.
 */
import { LETTERS } from "./util.mjs";

export const TERM_SYSTEM = `You are helping complete a category in AtoZ, a daily word game. A category has a list of accepted answers for the letters A-Z; a player fills each letter with a word that starts with it and belongs to the category.

You are given some letters, and for each one the answers the game already accepts. Propose members that are MISSING from that list.

Rules:
- Never repeat, re-spell or pluralise an answer that is already accepted. A plural of a listed word is not a new member.
- The word must start with that letter and must clearly belong to the category. When a category is narrow, a near-miss is worse than nothing.
- Real words only. Prefer the answer a fair player would give, not an obscure technical term.
- At most {perLetter} per letter. Leave a letter out entirely when you have nothing that fits.

Reply with strict JSON only, no prose and no code fences:
{"terms":{"A":["..."],"B":["..."]}}
Only include letters you have answers for, and never add other keys.`;

export function termFinderMessages({ prompt, letters, already, perLetter = 4 }) {
  const lines = [
    `Category: ${prompt.title}`,
    prompt.subtitle ? `About it: ${prompt.subtitle}` : null,
    `Free-skip letters (no answer expected): ${(prompt.freeSkipLetters || []).join(", ") || "none"}`,
    ""
  ].filter((line) => line !== null);
  for (const letter of letters) {
    const accepted = (already[letter] || []).slice(0, 25);
    lines.push(
      accepted.length
        ? `Letter ${letter} — already accepted: ${accepted.join(", ")}`
        : `Letter ${letter} — already accepted: nothing`
    );
  }
  lines.push("", `[atoz job=terms role=termFinder category=${prompt.id} letters=${letters.join(",")}]`);
  return [
    { role: "system", content: TERM_SYSTEM.replace("{perLetter}", String(perLetter)) },
    { role: "user", content: lines.join("\n") }
  ];
}

/** Accepted words per letter, as the game normalises them, for the "already" list. */
export function acceptedByLetter(prompt) {
  const out = {};
  for (const letter of LETTERS) {
    const cell = prompt.letters?.[letter];
    out[letter] = Array.isArray(cell?.accepted) ? cell.accepted : [];
  }
  return out;
}

export function letterBatches(letters = LETTERS, size = 8) {
  const out = [];
  for (let index = 0; index < letters.length; index += size) out.push(letters.slice(index, index + size));
  return out;
}

/**
 * Ask the termFinder role for missing members, then queue every plausible one as
 * a dispute. Returns counts; the caller decides whether to run the verifiers.
 */
export async function findTerms({
  client,
  store,
  game,
  prompts,
  config,
  categories = null,
  letters = LETTERS,
  lettersPerBatch = null,
  perLetter = 4,
  log = null
}) {
  const role = "termFinder";
  const models = config.roles?.termFinder?.models || [];
  const size = Math.max(1, Number(lettersPerBatch) || Number(config.termsLettersPerBatch) || 8);
  const summary = {
    role,
    categories: 0,
    freeSkipsSkipped: 0,
    batches: 0,
    requests: 0,
    failed: 0,
    returned: 0,
    candidates: 0,
    duplicates: 0,
    alreadyAccepted: 0,
    wrongLetter: 0,
    invalid: 0
  };
  if (!models.length) {
    summary.skipped = "termFinder has no model in config/llm.json";
    return summary;
  }

  const chosen = categories && categories.length ? prompts.filter((prompt) => categories.includes(prompt.id)) : prompts;

  for (const prompt of chosen) {
    summary.categories += 1;
    const already = acceptedByLetter(prompt);
    // A free-skip letter has no answer by design: asking a model for one is how a
    // category ends up with an answer on a letter the game never asks about.
    const skip = new Set((prompt.freeSkipLetters || []).map((letter) => String(letter).toUpperCase()));
    const wanted = letters.filter((letter) => !skip.has(letter));
    summary.freeSkipsSkipped += letters.length - wanted.length;
    for (const batch of letterBatches(wanted, size)) {
      summary.batches += 1;
      const result = await client.call(role, {
        messages: termFinderMessages({ prompt, letters: batch, already, perLetter }),
        schema: "terms",
        meta: { category: prompt.id, letters: batch.join("") }
      });
      summary.requests += 1;
      if (!result?.ok) {
        summary.failed += 1;
        log?.("terms.failed", { category: prompt.id, letters: batch.join(""), error: result?.error ?? "no result" });
        continue;
      }
      const block = result.data?.terms && typeof result.data.terms === "object" ? result.data.terms : {};
      for (const [key, list] of Object.entries(block)) {
        const letter = String(key).toUpperCase();
        if (!batch.includes(letter) || !Array.isArray(list)) {
          summary.invalid += 1;
          continue;
        }
        let kept = 0;
        for (const value of list) {
          const raw = typeof value === "string" ? value.trim() : "";
          if (!raw) continue;
          summary.returned += 1;
          if (kept >= perLetter) break;
          const verdict = game.validateAnswer(prompt, letter, raw);
          if (verdict.ok) {
            summary.alreadyAccepted += 1;
            continue;
          }
          if (verdict.reason === "start") {
            summary.wrongLetter += 1;
            continue;
          }
          if (!verdict.normalized) {
            summary.invalid += 1;
            continue;
          }
          const inserted = store.addCandidate({
            category_id: prompt.id,
            letter,
            normalized: verdict.normalized,
            display: raw,
            source: role
          });
          if (inserted) summary.candidates += 1;
          else summary.duplicates += 1;
          kept += 1;
        }
      }
    }
  }
  return summary;
}
