/*
 * VERIFIERS: judge rejected answers in batches, with a family quorum.
 *
 * A rejected answer is a claim that a real word belongs to a category. Players
 * produce them, but no single model is allowed to settle one: each batch goes to
 * every configured judge role (judgeA/B/C), each returns a verdict, confidence
 * and reason per item, and `judgeQuorum` decides. Served model ids, not requested
 * ones, decide the family, so a routing alias cannot vote.
 *
 * Outcomes (nothing is auto-approved; every one becomes a pending proposal):
 *   pass       -> add-term/accept  "the list is probably missing this"
 *   reject     -> add-negative/add "confidently not a member; a future negative"
 *   unverified -> add-term/review  "a human should look" (the review queue)
 *
 * Judging is cached per (category, letter, normalized, served model) in the
 * verdicts table, so a resumed run never pays for the same opinion twice, and a
 * cell that already has a proposal is never judged again.
 */
import { judgeQuorum } from "./verdicts.mjs";
import { createEvidence } from "./evidence.mjs";

export const VERDICT_SYSTEM = `You are a careful editor for AtoZ, a daily word game. Each category has a list of accepted answers for the letters A-Z; a player typed a word that was rejected, and you decide whether the list is wrong or the player is.

Rules:
- "valid" means the word is a real, commonly recognised member of the category and a fair answer for that letter.
- "invalid" means it is not a member, is not a word, is the wrong part of speech, or belongs to a different letter.
- "unsure" when it is genuinely arguable, very obscure, or a borderline variant. Do not guess.
- Confidence is your own 0-1 certainty. Use it honestly: 0.9+ only when you would defend the call.
- The reason is one short sentence, at most 120 characters.

Reply with strict JSON only, no prose and no code fences:
{"verdicts":[{"id":"d1","verdict":"valid","confidence":0.9,"reason":"..."}]}
One entry for every id in the request, and no other ids.`;

/** The judge prompt for one batch: ids only, so a model never echoes the word back. */
export function verdictMessages({ prompt, items }) {
  const lines = [
    `Category: ${prompt.title}`,
    prompt.subtitle ? `About it: ${prompt.subtitle}` : null,
    "Each line is an id, the letter it must start with, and the word a player typed:",
    ""
  ].filter((line) => line !== null);
  for (const item of items) lines.push(`[${item.id}] ${item.letter} "${item.term}"`);
  lines.push("", `[atoz job=verdicts role=judge category=${prompt.id}]`);
  return [
    { role: "system", content: VERDICT_SYSTEM },
    { role: "user", content: lines.join("\n") }
  ];
}

/** Chunk a list into fixed-size batches, preserving order. */
export function chunk(list, size) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/** Judge roles in a stable order; judgeC may have no models and is then skipped. */
export function judgeRoles(config) {
  return Object.keys(config.roles)
    .filter((role) => role.startsWith("judge") && (config.roles[role].models || []).length)
    .sort();
}

const cleanVerdict = (entry) => {
  if (!entry || typeof entry !== "object") return null;
  const verdict = ["valid", "invalid", "unsure"].includes(entry.verdict) ? entry.verdict : "unsure";
  const confidence = Number(entry.confidence);
  return {
    verdict,
    confidence: Number.isFinite(confidence) ? Math.min(1, Math.max(0, confidence)) : 0,
    reason: typeof entry.reason === "string" ? entry.reason.slice(0, 200) : ""
  };
};

/**
 * Judge every pending list dispute, in batches, and write pending proposals.
 *
 * @param {object} args.client      an LlmClient (or an object with the same call())
 * @param {object} args.store       the SQLite store
 * @param {Array}  args.prompts     game prompts (category id → title/letters)
 * @param {object} args.config      config/llm.json, for judge roles and settings
 * @returns {Promise<object>} counts that a scoreboard can print
 */
export async function verifyDisputes({
  client,
  store,
  prompts,
  config = client.config,
  evidence = createEvidence(),
  limit = 500,
  category = null,
  batchSize = null,
  log = null
}) {
  const byId = new Map(prompts.map((prompt) => [prompt.id, prompt]));
  const size = Math.max(1, Number(batchSize) || Number(config.settings?.judgeBatchSize) || 30);
  const roles = judgeRoles(config);
  const threshold = Number(config.verification?.confidenceThreshold) || 0.8;
  const required = Number(config.verification?.minFamilies) || 2;
  const requireEvidence = config.verification?.requireEvidence === true;

  const disputes = store.pendingDisputes({ limit, category });
  const summary = {
    disputes: disputes.length,
    batches: 0,
    requests: 0,
    judges: Object.fromEntries(roles.map((role) => [role, { ok: 0, failed: 0, errors: [] }])),
    outcomes: { pass: 0, reject: 0, unverified: 0 },
    proposals: { created: 0, existing: 0, byAction: { accept: 0, add: 0, review: 0 } },
    evidence: { found: 0, missing: 0, source: evidence.describe() },
    skipped: { noJudge: 0, noPrompt: 0 },
    requireEvidence
  };
  if (!disputes.length) return summary;

  // Group by category so one request carries one category's context.
  const groups = new Map();
  for (const dispute of disputes) {
    if (!byId.has(dispute.category_id)) {
      summary.skipped.noPrompt += 1;
      continue;
    }
    if (!groups.has(dispute.category_id)) groups.set(dispute.category_id, []);
    groups.get(dispute.category_id).push(dispute);
  }
  if (!roles.length) summary.skipped.noJudge = disputes.length;
  if (!roles.length || !groups.size) return summary;

  for (const [categoryId, rows] of groups) {
    const prompt = byId.get(categoryId);
    for (const batch of chunk(rows, size)) {
      summary.batches += 1;
      const items = batch.map((row, index) => ({
        id: `d${index + 1}`,
        letter: row.letter,
        term: row.display || row.normalized,
        normalized: row.normalized,
        row
      }));
      const byItemId = new Map(items.map((item) => [item.id, item]));
      const collected = new Map(); // normalized -> model -> verdict row

      for (const item of items) {
        collected.set(item.normalized, new Map());
        for (const cached of store.verdictsFor(categoryId, item.letter, item.normalized)) {
          collected.get(item.normalized).set(cached.model, {
            model: cached.model,
            verdict: cached.verdict,
            confidence: cached.confidence,
            reason: cached.reason,
            cached: true
          });
        }
      }

      for (const role of roles) {
        const models = config.roles[role].models || [];
        // Only ask a judge about items it has not already judged.
        const needed = items.filter((item) => !models.some((model) => collected.get(item.normalized).has(model)));
        if (!needed.length) continue;

        const result = await client.call(role, {
          messages: verdictMessages({ prompt, items: needed }),
          schema: "verdicts",
          meta: { category: categoryId, batch: summary.batches }
        });
        summary.requests += 1;

        if (!result || !result.ok) {
          const judge = summary.judges[role];
          judge.failed += 1;
          judge.errors.push(String(result?.error || "no result").slice(0, 120));
          log?.("verifier.judge-failed", { role, category: categoryId, batch: summary.batches, error: result?.error ?? "no result" });
          continue;
        }
        summary.judges[role].ok += 1;

        const served = result.model || models[0];
        for (const entry of result.data?.verdicts || []) {
          const item = byItemId.get(String(entry?.id ?? ""));
          const clean = cleanVerdict(entry);
          if (!item || !clean) continue;
          store.saveVerdict({
            category_id: categoryId,
            letter: item.letter,
            normalized: item.normalized,
            model: served,
            verdict: clean.verdict,
            confidence: clean.confidence,
            reason: clean.reason,
            raw: JSON.stringify(entry).slice(0, 500)
          });
          collected.get(item.normalized).set(served, { model: served, ...clean, cached: false });
        }
      }

      for (const item of items) {
        const votes = [...collected.get(item.normalized).values()];
        const quorum = judgeQuorum(
          votes.map((vote) => ({ judge: vote.model, servedModel: vote.model, verdict: vote.verdict, confidence: vote.confidence })),
          { threshold, required }
        );
        const evidenceResult = await evidence.lookup({ category: categoryId, letter: item.letter, term: item.normalized });
        if (evidenceResult.found) summary.evidence.found += 1;
        else summary.evidence.missing += 1;

        let action;
        let kind;
        if (quorum.status === "pass" && (evidenceResult.found || !requireEvidence)) {
          action = "accept";
          kind = "add-term";
        } else if (quorum.status === "reject") {
          action = "add";
          kind = "add-negative";
        } else {
          action = "review";
          kind = "add-term";
        }
        summary.outcomes[quorum.status] += 1;

        const provenance = {
          category_id: categoryId,
          category: prompt.title,
          letter: item.letter,
          term: item.normalized,
          display: item.term,
          dispute_reason: item.row.reason || null,
          source: item.row.source || "player",
          count: item.row.count,
          personas: item.row.personas,
          run_ids: item.row.run_ids,
          quorum: { status: quorum.status, reason: quorum.reason, threshold, required, families: quorum.families },
          judges: votes.map((vote) => ({
            model: vote.model,
            verdict: vote.verdict,
            confidence: vote.confidence,
            reason: vote.reason,
            cached: !!vote.cached
          })),
          evidence: evidenceResult,
          verified_at: new Date().toISOString()
        };

        const created = store.insertProposal({
          kind,
          category_id: categoryId,
          letter: item.letter,
          term: item.normalized,
          action,
          status: "pending",
          provenance
        });
        summary.proposals.byAction[action] += 1;
        if (created) summary.proposals.created += 1;
        else summary.proposals.existing += 1;
        log?.("verifier.proposal", {
          category: categoryId,
          letter: item.letter,
          term: item.normalized,
          action,
          quorum: quorum.status
        });
      }
    }
  }
  return summary;
}
