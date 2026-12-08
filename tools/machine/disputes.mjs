/*
 * DISPUTES: every rejected answer, normalised and deduplicated, and routed.
 *
 * Wording variants (article, plural, abbreviation, spelling, typo) are not new
 * terms: they belong to the game's matching rules, so they are routed to
 * "matching" with the accepted term they nearly are. Anything else is a genuine
 * candidate for the category list ("list"), and junk is routed to "reject".
 */
const CLIPPED = new Map();
for (const group of [
  ["math", "maths", "mathematics"],
  ["chem", "chemistry"],
  ["bio", "biology"],
  ["econ", "economics"],
  ["stat", "statistics"],
  ["calc", "calculus"],
  ["trig", "trigonometry"],
  ["geo", "geography"],
  ["poli", "politics"],
  ["pe", "physical education"]
]) {
  for (const word of group) CLIPPED.set(word, group);
}

export function editDistance(a, b) {
  const s = String(a || "");
  const t = String(b || "");
  if (s === t) return 0;
  if (!s.length) return t.length;
  if (!t.length) return s.length;
  let prev = Array.from({ length: t.length + 1 }, (_, i) => i);
  for (let i = 1; i <= s.length; i += 1) {
    const row = [i];
    for (let j = 1; j <= t.length; j += 1) {
      const step = s[i - 1] === t[j - 1] ? 0 : 1;
      row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + step);
    }
    prev = row;
  }
  return prev[t.length];
}

/** The page's autocorrect leash, reused so "is this a typo" matches the game. */
export function leash(length) {
  if (length <= 3) return 1;
  if (length <= 6) return 2;
  if (length <= 11) return 3;
  return 4;
}

const singularForms = (word) => {
  const out = new Set();
  if (word.endsWith("ies") && word.length > 3) out.add(`${word.slice(0, -3)}y`);
  if (word.endsWith("ves") && word.length > 3) {
    out.add(`${word.slice(0, -3)}f`);
    out.add(`${word.slice(0, -3)}fe`);
  }
  if (word.endsWith("es") && word.length > 2) out.add(word.slice(0, -2));
  if (word.endsWith("s") && !word.endsWith("ss") && word.length > 2) out.add(word.slice(0, -1));
  return [...out];
};

const stripArticle = (word) => word.replace(/^(the|a|an) /, "");

/**
 * @returns {{route: "matching"|"list"|"reject", variant: string, suggestion: string|null}}
 */
export function classify({ game, prompt, letter, raw, reason }) {
  const data = prompt.letters?.[letter];
  const accepted = Array.isArray(data?.accepted) ? data.accepted : [];
  const acceptedNorm = accepted.map((word) => game.normalize(word));
  const normalized = game.normalize(raw);
  const match = (candidates, variant) => {
    for (const candidate of candidates) {
      const index = acceptedNorm.indexOf(candidate);
      if (index >= 0) return { route: "matching", variant, suggestion: accepted[index] };
    }
    return null;
  };

  if (reason === "start") return { route: "reject", variant: "wrong-letter", suggestion: null };
  if (!normalized) return { route: "reject", variant: "empty", suggestion: null };
  if (!acceptedNorm.length) return { route: "list", variant: "candidate", suggestion: null };

  const article = match([stripArticle(normalized)], "article");
  if (article) return article;

  const plural = match(singularForms(normalized), "plural");
  if (plural) return plural;

  const clip = CLIPPED.get(normalized);
  if (clip) {
    const hit = match(clip.map((word) => game.normalize(word)), "abbreviation");
    if (hit) return hit;
  }

  const limit = leash(normalized.length);
  let best = null;
  acceptedNorm.forEach((candidate, index) => {
    if (!candidate || candidate[0] !== normalized[0]) return;
    const distance = editDistance(normalized, candidate);
    if (distance > 0 && distance <= limit && (!best || distance < best.distance)) {
      best = { distance, suggestion: accepted[index] };
    }
  });
  if (best) return { route: "matching", variant: "spelling", suggestion: best.suggestion };

  return { route: "list", variant: "candidate", suggestion: null };
}

/** One row ready for the disputes table. */
export function disputeRow({ game, prompt, letter, raw, reason, personaId, runId }) {
  const classified = classify({ game, prompt, letter, raw, reason });
  const normalized = game.normalize(raw);
  const why = classified.suggestion
    ? `${classified.variant} of "${classified.suggestion}"`
    : reason || classified.variant;
  return {
    category_id: prompt.id,
    letter,
    normalized,
    display: String(raw).trim(),
    reason: why,
    route: classified.route,
    variant: classified.variant,
    suggestion: classified.suggestion,
    personas: personaId ? [personaId] : [],
    run_ids: runId ? [runId] : []
  };
}

export function routeCounts(rows) {
  const out = { matching: 0, list: 0, reject: 0 };
  for (const row of rows) out[row.route] = (out[row.route] || 0) + 1;
  return out;
}
