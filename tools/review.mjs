#!/usr/bin/env node
/*
 * REVIEW — Phase 2: the human side of the machine.
 *
 *   node tools/review.mjs                       # pending queue
 *   node tools/review.mjs --kind=add-term
 *   node tools/review.mjs --approve=12,15 --by=me
 *   node tools/review.mjs --kind=add-negative --reject-all
 *   node tools/review.mjs --report              # + out/review/report.html
 *
 * Decisions are explicit: ids are approved, rejected or skipped exactly as named,
 * and every row records who decided it. A bulk flag must name a kind, so a typo
 * cannot approve a whole queue. Nothing here writes a release; that is Phase 3.
 *
 * Exit codes: 0 done, 1 bad arguments or an unknown id.
 */
import { loadDotEnv } from "./machine/env.mjs";
import { loadLlmConfig } from "./machine/llm.mjs";
import { auditSample, decideMany, queueRows, renderReport, writeReport, STATUSES } from "./machine/review.mjs";
import { openStore } from "./machine/store.mjs";
import { flushOutput, formatTable } from "./machine/util.mjs";

loadDotEnv();

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(`--${name}`);
const value = (name) => {
  const hit = argv.find((arg) => arg.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : null;
};
const idList = (name) => {
  const raw = value(name);
  if (!raw) return null;
  return raw
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => Number(part))
    .filter((id) => Number.isInteger(id) && id > 0);
};

const HELP = `Usage: node tools/review.mjs [options]

  --list                 show the queue (default)
  --status=STATUS        pending (default) | approved | rejected | skipped
  --kind=KIND            add-term | add-negative
  --limit=N              rows to show (default 100)
  --approve=1,2,3        approve these proposal ids
  --reject=1,2,3         reject them
  --skip=1,2,3           skip them (stays out of the way, not a release)
  --approve-all          approve every row matching --kind (kind required)
  --reject-all           reject every row matching --kind (kind required)
  --skip-all             skip every row matching --kind (kind required)
  --by=NAME              who decided (default "human")
  --audit=N              size of the forced random audit sample (default 30)
  --report[=PATH]        write the static HTML report (default out/review/report.html)
  --db=PATH              store to use (default out/machine.db)
  --json                 print the queue and decisions as JSON

A proposal is a suggestion. The machine never approves its own work, and only
approved rows can ever reach a release (Phase 3).`;

async function main() {
  if (flag("help")) {
    console.log(HELP);
    return 0;
  }

  const store = openStore(value("db") || loadLlmConfig().settings.dbPath);
  try {
    const status = value("status") || "pending";
    if (!STATUSES.includes(status)) {
      console.error(`--status must be one of ${STATUSES.join(", ")}`);
      return 1;
    }
    const kind = value("kind");
    const KINDS = ["add-term", "add-negative", "new-category"];
    if (kind && !KINDS.includes(kind)) {
      console.error(`--kind must be one of ${KINDS.join(", ")}`);
      return 1;
    }
    const by = value("by") || "human";
    const before = queueRows(store, { status: "pending", kind, limit: 100000 });

    const decisions = [];
    for (const [name, next] of [["approve", "approved"], ["reject", "rejected"], ["skip", "skipped"]]) {
      const ids = idList(name);
      if (ids) decisions.push({ ...decideMany(store, ids, next, { by }), label: name });
    }
    for (const [name, next] of [["approve-all", "approved"], ["reject-all", "rejected"], ["skip-all", "skipped"]]) {
      if (!flag(name)) continue;
      if (!kind) {
        console.error(`--${name} needs --kind=add-term, add-negative or new-category, so a bulk decision cannot hit the whole queue.`);
        return 1;
      }
      decisions.push({ ...decideMany(store, before.map((row) => row.id), next, { by }), label: name });
    }

    const rows = queueRows(store, { status, kind, limit: Number(value("limit")) || 100 });
    const audit = auditSample(rows, value("audit") ? Number(value("audit")) : 30);
    const stats = store.proposalStats();

    if (flag("report")) {
      const target = value("report") || "out/review/report.html";
      const path = writeReport(target, renderReport({ rows, audit, stats, dbPath: store.path }));
      console.log(`report  ${path}`);
    }

    if (flag("json")) {
      console.log(JSON.stringify({ queue: rows, decisions, audit: audit.map((row) => row.id), stats }, null, 2));
      return decisions.some((d) => d.missing.length) ? 1 : 0;
    }

    for (const decision of decisions) {
      if (!decision.decided.length && !decision.missing.length) continue;
      console.log(`\n${decision.label} ${decision.status}: ${decision.decided.length} ${decision.decided.length === 1 ? "proposal" : "proposals"}`);
      for (const row of decision.decided) console.log(`  #${row.id}  ${row.category_id}/${row.letter}  ${row.term}  (${row.kind})`);
      if (decision.missing.length) console.error(`  unknown id${decision.missing.length === 1 ? "" : "s"}: ${decision.missing.join(", ")}`);
    }

    console.log(`\nAtoZ review queue — ${rows.length} ${status}${kind ? ` ${kind}` : ""}`);
    console.log(
      `totals  ${Object.entries(stats.byStatus).map(([key, n]) => `${key} ${n}`).join(" · ") || "empty"}`
    );
    if (rows.length) {
      console.log("");
      console.log(
        formatTable(
          rows.map((row) => ({
            id: row.id,
            cell: row.kind === "new-category" ? "new category" : `${row.category}/${row.letter}`,
            term: row.display,
            action: row.action,
            quorum: row.quorum,
            families: row.families,
            evidence: row.evidence,
            source: row.source === "termFinder" ? "finder" : "players",
            seen: row.seen ?? ""
          }))
        )
      );
      console.log("");
      console.log(`audit sample (${audit.length}, forced into every release): ${audit.map((row) => `#${row.id}`).join(", ") || "none"}`);
      console.log("decide: --approve=<id>  --reject=<id>  --skip=<id>   report: --report");
    }
    return decisions.some((d) => d.missing.length) ? 1 : 0;
  } finally {
    store.close();
  }
}

try {
  process.exitCode = await main();
} catch (err) {
  console.error(err && err.stack ? err.stack : String(err));
  process.exitCode = 1;
}
await flushOutput();
