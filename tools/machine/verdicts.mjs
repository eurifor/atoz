/*
 * Judge quorum.
 *
 * A verdict only counts when the model that actually answered — the served
 * model id from the response, not the id we asked for — maps to a known model
 * family. A routing alias ("auto", "quality") hides its backend, so its verdict
 * is recorded but does not count. One family contributes at most one vote, so
 * two judges that land on the same family cannot form a quorum by themselves.
 *
 * With two known families the rule is: propose valid only when both say valid
 * at or above the confidence threshold. Anything else is UNVERIFIED and goes to
 * a human; an unfilled third slot can never be reported as PASS.
 */

const NON_JUDGE = /whisper|orpheus|prompt-guard|safeguard|allam/;

/** Served model id → family, or null when the family cannot be established. */
export function familyFor(servedModel) {
  const id = String(servedModel || "").toLowerCase().trim();
  if (!id || NON_JUDGE.test(id)) return null;
  if (id.includes("gpt-oss")) return "gpt-oss";
  if (id.includes("qwen")) return "qwen";
  if (id.includes("llama")) return "llama";
  if (id.includes("mixtral") || id.includes("mistral")) return "mistral";
  if (id.includes("gemma")) return "gemma";
  if (id.includes("deepseek")) return "deepseek";
  if (/(?:^|[/-])phi-/.test(id)) return "phi";
  return null;
}

export const DEFAULT_THRESHOLD = 0.8;

/**
 * @param verdicts [{ judge, servedModel, verdict: "valid"|"invalid"|"unsure", confidence }]
 * @returns status "pass" | "reject" | "unverified", plus one labelled slot per judge.
 */
export function judgeQuorum(verdicts, { threshold = DEFAULT_THRESHOLD, required = 2 } = {}) {
  const slots = [];
  const best = new Map();

  for (const verdict of verdicts) {
    const family = familyFor(verdict.servedModel);
    const row = {
      judge: verdict.judge,
      servedModel: verdict.servedModel ?? null,
      family,
      verdict: ["valid", "invalid"].includes(verdict.verdict) ? verdict.verdict : "unsure",
      confidence: Number.isFinite(Number(verdict.confidence)) ? Number(verdict.confidence) : 0,
      counts: false
    };
    slots.push(row);
    if (!family) continue;
    const previous = best.get(family);
    if (!previous || row.confidence > previous.confidence) best.set(family, row);
  }

  const counted = [...best.values()];
  for (const row of counted) row.counts = true;
  const known = counted.length;

  let status;
  let reason;
  if (known < required) {
    status = "unverified";
    reason = `only ${known} known famil${known === 1 ? "y" : "ies"} answered; ${required} required`;
  } else if (counted.some((row) => row.verdict === "invalid" && row.confidence >= threshold)) {
    status = "reject";
    reason = "a counted judge confidently says invalid";
  } else if (counted.every((row) => row.verdict === "valid" && row.confidence >= threshold)) {
    status = "pass";
    reason = `${known} known families agree valid at or above ${threshold}`;
  } else {
    status = "unverified";
    reason = "a counted judge is unsure or below the confidence threshold";
  }

  return { status, reason, threshold, required, quorum: known, families: counted.map((row) => row.family), slots };
}
