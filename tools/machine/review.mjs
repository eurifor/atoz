/*
 * HUMAN REVIEW: the queue, the decisions, and the static report.
 *
 * AIs propose; a human decides. This module never approves anything on its own —
 * the CLI passes the ids a person named, and every decision records who made it.
 * The report is a self-contained HTML file so it can be opened, printed or sent
 * without a server, and the random audit sample it marks is the one the release
 * gate will force through review later.
 */
import { writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { ensureDir, mulberry32, nowIso, resolvePath, sha256 } from "./util.mjs";

export const STATUSES = ["pending", "approved", "rejected", "skipped"];

/** One row per proposal with the bits a person needs to decide. */
export function queueRows(store, { status = "pending", kind = null, limit = 500 } = {}) {
  return store.proposals({ status, kind, limit }).map((row) => {
    const provenance = row.provenance || {};
    const judges = Array.isArray(provenance.judges) ? provenance.judges : [];
    // Proposals written before the source field existed still carry the finder's
    // marker in their dispute reason; read it rather than calling them players.
    const source = provenance.source || (/^term-finder:/.test(provenance.dispute_reason || "") ? "termFinder" : "player");
    return {
      id: row.id,
      kind: row.kind,
      action: row.action,
      status: row.status,
      category: provenance.category || row.category_id,
      category_id: row.category_id,
      letter: row.letter,
      term: row.term,
      display: provenance.display || row.term,
      quorum: provenance.quorum?.status || "—",
      quorumReason: provenance.quorum?.reason || "",
      families: (provenance.quorum?.families || []).join("+") || "—",
      votes: judges.map((judge) => `${judge.verdict} ${Number(judge.confidence).toFixed(2)} ${judge.model}`).join(" · ") || "—",
      evidence: provenance.evidence?.found ? provenance.evidence.detail : "no evidence",
      // Who put this candidate here: a player's rejection or a finder's guess.
      source,
      count: provenance.count ?? null,
      seen: source === "termFinder" ? null : provenance.count ?? null,
      personas: (provenance.personas || []).join(",") || "—",
      reason: provenance.dispute_reason || ""
    };
  });
}

/**
 * The audit sample is deterministic for a given population, so the same queue
 * always produces the same forced sample and a reviewer cannot re-roll it.
 */
export function auditSample(rows, n = 30, seed = "atoz-audit") {
  const size = Math.max(0, Math.min(Number(n) || 0, rows.length));
  if (!size) return [];
  const rand = mulberry32(parseInt(sha256(String(seed)).slice(0, 8), 16));
  const pool = [...rows];
  const picked = [];
  while (picked.length < size) {
    const index = Math.floor(rand() * pool.length) % pool.length;
    picked.push(pool.splice(index, 1)[0]);
  }
  return picked;
}

/** Approve/reject/skip by explicit id. Unknown ids are reported, never guessed. */
export function decideMany(store, ids, status, { by = "human" } = {}) {
  const decided = [];
  const missing = [];
  for (const raw of ids) {
    const id = Number(raw);
    const row = store.proposalById(id);
    if (!row) {
      missing.push(id);
      continue;
    }
    store.decideProposal(id, { status, by });
    decided.push({ id, kind: row.kind, category_id: row.category_id, letter: row.letter, term: row.term });
  }
  return { decided, missing, status };
}

const escape = (value) =>
  String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);

/**
 * Standalone HTML: no script, no network, no external font. Safe to open from
 * disk or attach to a review.
 */
export function renderReport({ rows, audit = [], stats = null, generatedAt = nowIso(), dbPath = "out/machine.db" }) {
  const auditIds = new Set(audit.map((row) => row.id));
  const count = (key) => rows.filter((row) => row.kind === key).length;
  const body = rows
    .map(
      (row) => `<tr class="${auditIds.has(row.id) ? "audit" : ""}">
      <td class="num">${row.id}</td>
      <td>${escape(row.category)}<span class="muted">/${escape(row.letter)}</span></td>
      <td class="term">${escape(row.display)}</td>
      <td>${escape(row.kind)}</td>
      <td>${escape(row.action)}</td>
      <td><span class="q q-${escape(row.quorum)}">${escape(row.quorum)}</span></td>
      <td class="votes">${escape(row.votes)}</td>
      <td>${escape(row.evidence)}</td>
      <td>${escape(row.source === "termFinder" ? "finder" : "players")}</td>
      <td class="num">${row.seen ?? ""}</td>
      <td>${auditIds.has(row.id) ? "<b>audit</b>" : ""}</td>
    </tr>`
    )
    .join("\n");

  const statLine = stats
    ? `<p class="muted">${Object.entries(stats.byStatus).map(([key, value]) => `${escape(key)} ${value}`).join(" · ")} · ${escape(Object.entries(stats.byKind).map(([key, value]) => `${key} ${value}`).join(" · "))}</p>`
    : "";

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>AtoZ review queue</title>
<style>
  :root { color-scheme: light dark; --line: #d9dce1; --muted: #6b7280; --audit: #fff4d6; }
  body { margin: 2rem auto; max-width: 1100px; padding: 0 1rem; font: 15px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; }
  h1 { font-size: 1.35rem; margin: 0 0 .25rem; }
  .muted { color: var(--muted); font-size: .85em; }
  table { border-collapse: collapse; width: 100%; margin-top: 1rem; }
  th, td { text-align: left; padding: .4rem .5rem; border-bottom: 1px solid var(--line); vertical-align: top; }
  th { font-size: .75rem; text-transform: uppercase; letter-spacing: .04em; color: var(--muted); }
  td.num { text-align: right; font-variant-numeric: tabular-nums; }
  td.term { font-weight: 600; }
  td.votes { font-size: .82em; }
  tr.audit { background: var(--audit); }
  .q { font-size: .78em; padding: .05rem .4rem; border-radius: 999px; border: 1px solid currentColor; }
  .q-pass { color: #1a7f37; } .q-reject { color: #b42318; } .q-unverified { color: #9a6700; }
  code { background: rgba(127,127,127,.15); padding: .1rem .3rem; border-radius: 4px; }
  @media print { body { margin: 0; } tr.audit { background: #f4f4f4; } }
</style>
</head>
<body>
<h1>AtoZ review queue</h1>
<p class="muted">${rows.length} ${rows.length === 1 ? "proposal" : "proposals"} · ${count("add-term")} term · ${count("add-negative")} negative · generated ${escape(generatedAt)} · ${escape(dbPath)}</p>
${statLine}
<p class="muted">Proposals are never applied by this report. Decide them with <code>node tools/review.mjs --approve=&lt;id&gt;</code>, or bulk with <code>--kind=add-term --approve-all</code>. Highlighted rows are the forced random audit sample (${audit.length}).</p>
<table>
<thead><tr><th>#</th><th>category</th><th>term</th><th>kind</th><th>action</th><th>quorum</th><th>judges</th><th>evidence</th><th>source</th><th>players</th><th></th></tr></thead>
<tbody>
${body || '<tr><td colspan="11" class="muted">Nothing pending. Run the verifiers first.</td></tr>'}
</tbody>
</table>
</body>
</html>
`;
}

export function writeReport(path, html) {
  const full = resolvePath(path);
  ensureDir(dirname(full));
  writeFileSync(full, html);
  return full;
}
