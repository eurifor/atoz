/*
 * Shared Jev client for the AtoZ dev tools.
 *
 * Format verified against TypeSafe's docs (October 2026):
 *   POST https://api.typesafe.ai/v1/systemone
 *   Authorization: Bearer <API_KEY>
 *   { model, state, questions: { <id>: { type: "choice", instructions, criteria } } }
 *   → { model, answers: { <id>: { type, choice, confidence, probabilities } }, usage }
 * Docs: https://docs.typesafe.ai/api/systemone and /primitives/choice
 *
 * Everything here runs on the command line only. The browser talks to our own
 * proxy (tools/worker.js) and never sees the key.
 */
export const ENDPOINT = "https://api.typesafe.ai/v1/systemone";
export const MODEL = "jev-latest";

function clamp01(value) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0;
}

export function buildJudgeRequest({ category, letter, answer, model = MODEL }) {
  return {
    model,
    state: `Answer: "${answer}". Starting letter: ${letter}. Category: ${category}.`,
    questions: {
      verdict: {
        type: "choice",
        instructions: "Does the answer belong to the category and start with the stated letter?",
        criteria: {
          valid: "A real answer that belongs to the category and starts with the letter.",
          invalid: "Not in the category, not a real answer, or it starts with another letter."
        }
      }
    }
  };
}

export function buildObscurityRequest({ answer, category, model = MODEL }) {
  return {
    model,
    state: `Answer: "${answer}". Category: ${category}.`,
    questions: {
      obscurity: {
        type: "score",
        instructions: "How obscure is this answer to a general English speaker?",
        criteria: ["common", "uncommon", "obscure"]
      }
    }
  };
}

export function parseJudgeResponse(json) {
  const answer = json && json.answers && json.answers.verdict;
  if (!answer || answer.type !== "choice") return { verdict: "unsure", confidence: 0 };
  const confidence = clamp01(answer.confidence);
  if (answer.choice === "valid" || answer.choice === "invalid") return { verdict: answer.choice, confidence };
  return { verdict: "unsure", confidence };
}

export function parseObscurityResponse(json) {
  const answer = json && json.answers && json.answers.obscurity;
  if (!answer || answer.type !== "score") return { score: 0, confidence: 0 };
  // criteria are 0..2; normalise to 0..1 for easy thresholds.
  return { score: clamp01(Number(answer.score) / 2), confidence: clamp01(answer.confidence) };
}

async function post(requestBody, { apiKey, fetchImpl }) {
  if (!apiKey) throw new Error("TYPESAFE_API_KEY is not set — use --dry-run to test without a key");
  const response = await fetchImpl(ENDPOINT, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify(requestBody)
  });
  if (!response.ok) {
    throw new Error(`TypeSafe returned ${response.status}: ${(await response.text()).slice(0, 200)}`);
  }
  return response.json();
}

export async function judge(payload, { dryRun = false, apiKey = process.env.TYPESAFE_API_KEY, fetchImpl = globalThis.fetch, model = MODEL } = {}) {
  if (dryRun) return mockJudge(payload);
  return parseJudgeResponse(await post(buildJudgeRequest({ ...payload, model }), { apiKey, fetchImpl }));
}

export async function obscurity(payload, { dryRun = false, apiKey = process.env.TYPESAFE_API_KEY, fetchImpl = globalThis.fetch, model = MODEL } = {}) {
  if (dryRun) return mockObscurity(payload);
  return parseObscurityResponse(await post(buildObscurityRequest({ ...payload, model }), { apiKey, fetchImpl }));
}

/* Deterministic stand-ins so every tool runs with no key and no network. */

export function mockJudge({ category, letter, answer }) {
  const word = String(answer || "").trim().toLowerCase();
  const ok = word.length > 0 && word[0] === String(letter || "").toLowerCase();
  const seed = [...`${category}|${letter}|${word}`].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 997, 7);
  const confidence = ok ? 0.82 + (seed % 17) / 100 : 0.85 + (seed % 10) / 100;
  return { verdict: ok ? "valid" : "invalid", confidence: Math.round(confidence * 100) / 100, mock: true };
}

export function mockObscurity({ answer }) {
  const word = String(answer || "").toLowerCase();
  const seed = [...word].reduce((n, c) => (n * 17 + c.charCodeAt(0)) % 997, 3);
  const lengthBoost = Math.min(0.4, Math.max(0, (word.length - 6) * 0.08));
  const score = Math.min(1, 0.15 + lengthBoost + (seed % 45) / 100);
  return { score: Math.round(score * 100) / 100, confidence: 0.9, mock: true };
}
