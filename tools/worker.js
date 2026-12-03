/*
 * Minimal judging proxy for AtoZ — Cloudflare Worker (module syntax).
 *
 * The browser never holds the TypeSafe key. Deploy this, set the two values,
 * then point the game at it:
 *
 *   wrangler secret put TYPESAFE_API_KEY        # the Bearer token
 *   wrangler deploy
 *   # then in atoz.html: CONFIG.jev.proxyUrl = "https://<worker>.<account>.workers.dev"
 *   #                    CONFIG.jev.enabled  = true
 *
 * Request  (from the game):  POST JSON { category, letter, answer }
 * Response (to the game):    { verdict: "valid" | "invalid" | "unsure", confidence: 0..1 }
 *
 * Upstream format verified against TypeSafe's docs (Oct 2026):
 *   POST https://api.typesafe.ai/v1/systemone
 *   Authorization: Bearer <key>
 *   { model, state, questions: { verdict: { type: "choice", instructions, criteria } } }
 *
 * Note: the rate limiter below lives in one isolate's memory. It blunts casual
 * abuse, not a distributed attack — add Cloudflare Rate Limiting rules if this
 * is public and the key is funded.
 */

const JEV_URL = "https://api.typesafe.ai/v1/systemone";
const MODEL = "jev-latest";
const MAX_BODY_BYTES = 512;
const MAX_CATEGORY = 40;
const MAX_ANSWER = 40;
const WINDOW_MS = 60_000;
const MAX_PER_WINDOW = 30;
const hits = new Map();

const clean = (value, max) =>
  String(value ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);

function json(status, body, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...headers }
  });
}

function allow(key) {
  const now = Date.now();
  const row = hits.get(key) || { start: now, count: 0 };
  if (now - row.start > WINDOW_MS) {
    row.start = now;
    row.count = 0;
  }
  row.count += 1;
  hits.set(key, row);
  if (hits.size > 5000) hits.clear(); // crude bound on memory
  return row.count <= MAX_PER_WINDOW;
}

export default {
  async fetch(request, env) {
    const origin = env.ALLOW_ORIGIN || "*";
    const cors = {
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      Vary: "Origin"
    };

    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    if (request.method !== "POST") return json(405, { error: "POST only" }, cors);

    if (!env.TYPESAFE_API_KEY) return json(500, { error: "proxy is not configured" }, cors);
    if (!allow(request.headers.get("CF-Connecting-IP") || "unknown")) return json(429, { error: "slow down" }, cors);

    const raw = await request.text();
    if (raw.length > MAX_BODY_BYTES) return json(413, { error: "body too large" }, cors);

    let body;
    try {
      body = JSON.parse(raw);
    } catch {
      return json(400, { error: "invalid json" }, cors);
    }

    const category = clean(body.category, MAX_CATEGORY);
    const answer = clean(body.answer, MAX_ANSWER);
    const letter = clean(body.letter, 1).toUpperCase();
    if (category.length < 3 || answer.length < 2 || !/^[A-Z]$/.test(letter)) {
      return json(400, { error: "invalid input" }, cors);
    }

    let upstream;
    try {
      upstream = await fetch(JEV_URL, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${env.TYPESAFE_API_KEY}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          model: MODEL,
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
        }),
        signal: AbortSignal.timeout(1200)
      });
    } catch {
      return json(504, { verdict: "unsure", confidence: 0 }, cors);
    }

    if (!upstream.ok) {
      return json(502, { verdict: "unsure", confidence: 0, status: upstream.status }, cors);
    }

    const data = await upstream.json();
    const answerRow = data && data.answers && data.answers.verdict;
    const choice = answerRow && answerRow.choice;
    const confidence = Number(answerRow && answerRow.confidence);
    const verdict = choice === "valid" || choice === "invalid" ? choice : "unsure";
    return json(
      200,
      { verdict, confidence: Number.isFinite(confidence) ? Math.min(1, Math.max(0, confidence)) : 0 },
      cors
    );
  }
};
