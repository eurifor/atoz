/*
 * The machine's single SQLite store: out/machine.db.
 *
 * Every stage writes here and every stage is resumable. A run's units are
 * planned first, each finished unit commits its answers in one transaction, and
 * a rerun picks up the pending units, so a crash loses nothing and rerunning
 * never duplicates an answer.
 */
import { DatabaseSync } from "node:sqlite";
import { dirname } from "node:path";
import { BudgetExceededError } from "./llm.mjs";
import { ensureDir, nowIso, resolvePath, sha256, utcDay } from "./util.mjs";

export const SCHEMA_VERSION = 2;

const DDL = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);

CREATE TABLE IF NOT EXISTS runs (
  run_id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  split TEXT NOT NULL,
  status TEXT NOT NULL,
  seed INTEGER,
  categories TEXT NOT NULL DEFAULT '[]',
  personas TEXT NOT NULL DEFAULT '[]',
  notes TEXT,
  error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS units (
  run_id TEXT NOT NULL,
  persona_id TEXT NOT NULL,
  category_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  model TEXT,
  finished_at TEXT,
  PRIMARY KEY (run_id, persona_id, category_id)
);

CREATE TABLE IF NOT EXISTS answers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL,
  split TEXT NOT NULL,
  persona_id TEXT NOT NULL,
  category_id TEXT NOT NULL,
  letter TEXT NOT NULL,
  raw TEXT NOT NULL,
  normalized TEXT NOT NULL,
  ok INTEGER NOT NULL,
  reason TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS answers_cell ON answers (category_id, letter, ok);

CREATE TABLE IF NOT EXISTS disputes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  category_id TEXT NOT NULL,
  letter TEXT NOT NULL,
  normalized TEXT NOT NULL,
  display TEXT NOT NULL,
  reason TEXT,
  suggestion TEXT,
  route TEXT NOT NULL DEFAULT 'pending',
  source TEXT NOT NULL DEFAULT 'player',
  count INTEGER NOT NULL DEFAULT 1,
  personas TEXT NOT NULL DEFAULT '[]',
  run_ids TEXT NOT NULL DEFAULT '[]',
  first_seen TEXT NOT NULL,
  last_seen TEXT NOT NULL,
  UNIQUE (category_id, letter, normalized)
);
CREATE INDEX IF NOT EXISTS disputes_route ON disputes (route, category_id);

CREATE TABLE IF NOT EXISTS verdicts (
  category_id TEXT NOT NULL,
  letter TEXT NOT NULL,
  normalized TEXT NOT NULL,
  model TEXT NOT NULL,
  verdict TEXT NOT NULL,
  confidence REAL,
  reason TEXT,
  raw TEXT,
  judged_at TEXT NOT NULL,
  PRIMARY KEY (category_id, letter, normalized, model)
);

CREATE TABLE IF NOT EXISTS proposals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  category_id TEXT NOT NULL,
  letter TEXT,
  term TEXT,
  action TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  provenance TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  decided_at TEXT,
  decided_by TEXT,
  UNIQUE (kind, category_id, letter, term, action)
);

CREATE TABLE IF NOT EXISTS releases (
  version TEXT PRIMARY KEY,
  status TEXT NOT NULL,
  manifest TEXT NOT NULL,
  changelog TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  day TEXT NOT NULL,
  role TEXT NOT NULL,
  model_requested TEXT,
  model_served TEXT,
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  status TEXT,
  ok INTEGER NOT NULL DEFAULT 0,
  latency_ms INTEGER,
  command TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ledger_day_role ON ledger (day, role);

CREATE TABLE IF NOT EXISTS model_stats (
  model TEXT PRIMARY KEY,
  requests INTEGER NOT NULL DEFAULT 0,
  failures INTEGER NOT NULL DEFAULT 0,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  open_until INTEGER NOT NULL DEFAULT 0,
  parse_attempts INTEGER NOT NULL DEFAULT 0,
  parse_failures INTEGER NOT NULL DEFAULT 0
);
`;

export class Store {
  constructor(db, path) {
    this.db = db;
    this.path = path;
  }

  close() {
    try {
      this.db.close();
    } catch {
      /* already closed */
    }
  }

  meta(key, fallback = null) {
    const row = this.db.prepare("SELECT value FROM meta WHERE key = ?").get(key);
    return row ? row.value : fallback;
  }

  setMeta(key, value) {
    this.db.prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, String(value));
  }

  transaction(fn) {
    this.db.exec("BEGIN");
    try {
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  /* ---- runs ------------------------------------------------------------ */

  createRun({ run_id, kind, seed, categories, personas, notes = null }) {
    const split = splitFor(run_id);
    const stamp = nowIso();
    this.db
      .prepare("INSERT INTO runs (run_id, kind, split, status, seed, categories, personas, notes, created_at, updated_at) VALUES (?, ?, ?, 'running', ?, ?, ?, ?, ?, ?)")
      .run(run_id, kind, split, seed ?? null, JSON.stringify(categories), JSON.stringify(personas), notes, stamp, stamp);
    return { run_id, kind, split, status: "running", seed, categories, personas, notes };
  }

  getRun(run_id) {
    const row = this.db.prepare("SELECT * FROM runs WHERE run_id = ?").get(run_id);
    if (!row) return null;
    return { ...row, categories: JSON.parse(row.categories), personas: JSON.parse(row.personas) };
  }

  latestRun(kind = null) {
    const row = kind
      ? this.db.prepare("SELECT * FROM runs WHERE kind = ? ORDER BY created_at DESC LIMIT 1").get(kind)
      : this.db.prepare("SELECT * FROM runs ORDER BY created_at DESC LIMIT 1").get();
    return row ? this.getRun(row.run_id) : null;
  }

  setRunStatus(run_id, status, error = null) {
    this.db.prepare("UPDATE runs SET status = ?, error = ?, updated_at = ? WHERE run_id = ?").run(status, error, nowIso(), run_id);
  }

  /* ---- units ----------------------------------------------------------- */

  planUnits(run_id, units) {
    const insert = this.db.prepare("INSERT OR IGNORE INTO units (run_id, persona_id, category_id) VALUES (?, ?, ?)");
    this.transaction(() => {
      for (const unit of units) insert.run(run_id, unit.persona_id, unit.category_id);
    });
    return this.unitCounts(run_id);
  }

  pendingUnits(run_id) {
    return this.db.prepare("SELECT * FROM units WHERE run_id = ? AND status = 'pending' ORDER BY category_id, persona_id").all(run_id);
  }

  /** A failed unit is retryable; resuming puts it back in the queue. */
  resetFailedUnits(run_id) {
    return this.db.prepare("UPDATE units SET status = 'pending', error = NULL WHERE run_id = ? AND status = 'failed'").run(run_id).changes;
  }

  failUnit(run_id, persona_id, category_id, error) {
    this.db
      .prepare("UPDATE units SET status = 'failed', attempts = attempts + 1, error = ? WHERE run_id = ? AND persona_id = ? AND category_id = ?")
      .run(String(error).slice(0, 500), run_id, persona_id, category_id);
  }

  unitCounts(run_id) {
    const rows = this.db.prepare("SELECT status, COUNT(*) AS n FROM units WHERE run_id = ? GROUP BY status").all(run_id);
    return Object.fromEntries(rows.map((r) => [r.status, r.n]));
  }

  /**
   * Commit one unit: every answer it produced plus its disputes, then the unit
   * itself, inside one transaction. Either all of it lands or none of it does.
   */
  commitUnit(run_id, { persona_id, category_id, model, answers, disputes }) {
    const split = this.getRun(run_id)?.split || "TRAIN";
    const stamp = nowIso();
    return this.transaction(() => {
      const insertAnswer = this.db.prepare(
        "INSERT INTO answers (run_id, split, persona_id, category_id, letter, raw, normalized, ok, reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
      );
      for (const answer of answers) {
        insertAnswer.run(run_id, split, persona_id, category_id, answer.letter, answer.raw, answer.normalized, answer.ok ? 1 : 0, answer.reason || null, stamp);
      }
      const findDispute = this.db.prepare("SELECT id, count, personas, run_ids FROM disputes WHERE category_id = ? AND letter = ? AND normalized = ?");
      const insertDispute = this.db.prepare(
        "INSERT INTO disputes (category_id, letter, normalized, display, reason, suggestion, route, source, count, personas, run_ids, first_seen, last_seen) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)"
      );
      const updateDispute = this.db.prepare(
        "UPDATE disputes SET display = ?, reason = ?, suggestion = ?, route = ?, source = ?, count = ?, personas = ?, run_ids = ?, last_seen = ? WHERE id = ?"
      );
      for (const dispute of disputes) {
        const personas = JSON.stringify(dispute.personas || []);
        const runIds = JSON.stringify(dispute.run_ids || [run_id]);
        const existing = findDispute.get(dispute.category_id, dispute.letter, dispute.normalized);
        if (existing) {
          updateDispute.run(
            dispute.display,
            dispute.reason || null,
            dispute.suggestion || null,
            dispute.route || "pending",
            dispute.source || "player",
            existing.count + 1,
            JSON.stringify([...new Set([...JSON.parse(existing.personas), ...(dispute.personas || [])])]),
            JSON.stringify([...new Set([...JSON.parse(existing.run_ids), ...(dispute.run_ids || [run_id])])]),
            stamp,
            existing.id
          );
        } else {
          insertDispute.run(
            dispute.category_id,
            dispute.letter,
            dispute.normalized,
            dispute.display,
            dispute.reason || null,
            dispute.suggestion || null,
            dispute.route || "pending",
            dispute.source || "player",
            personas,
            runIds,
            stamp,
            stamp
          );
        }
      }
      this.db
        .prepare("UPDATE units SET status = 'done', attempts = attempts + 1, model = ?, finished_at = ? WHERE run_id = ? AND persona_id = ? AND category_id = ?")
        .run(model || null, stamp, run_id, persona_id, category_id);
      return { answers: answers.length, disputes: disputes.length };
    });
  }

  /* ---- reporting ------------------------------------------------------- */

  answerStats(run_id) {
    const rows = this.db.prepare("SELECT split, COUNT(*) AS n, SUM(ok) AS ok FROM answers WHERE run_id = ? GROUP BY split").all(run_id);
    return rows.map((r) => ({ split: r.split, answers: r.n, accepted: r.ok || 0, rejected: r.n - (r.ok || 0) }));
  }

  totalAnswers(run_id) {
    return this.db.prepare("SELECT COUNT(*) AS n FROM answers WHERE run_id = ?").get(run_id).n;
  }

  disputes({ route = null, limit = 50 } = {}) {
    const rows = route
      ? this.db.prepare("SELECT * FROM disputes WHERE route = ? ORDER BY count DESC, category_id, letter LIMIT ?").all(route, limit)
      : this.db.prepare("SELECT * FROM disputes ORDER BY count DESC, category_id, letter LIMIT ?").all(limit);
    return rows.map((row) => ({ ...row, personas: JSON.parse(row.personas), run_ids: JSON.parse(row.run_ids) }));
  }

  disputeStats() {
    return this.db.prepare("SELECT route, COUNT(*) AS n, SUM(count) AS hits FROM disputes GROUP BY route ORDER BY route").all();
  }

  /** The daily-count ledger for reports and the release's request budget. */
  dailyUsage(day = utcDay()) {
    return this.db
      .prepare("SELECT role, COUNT(*) AS requests, SUM(prompt_tokens) AS prompt_tokens, SUM(completion_tokens) AS completion_tokens, SUM(ok) AS ok FROM ledger WHERE day = ? GROUP BY role ORDER BY role")
      .all(day);
  }

  ledgerFor(day = utcDay()) {
    return this.db.prepare("SELECT * FROM ledger WHERE day = ? ORDER BY id").all(day);
  }

  modelStats() {
    return this.db.prepare("SELECT * FROM model_stats ORDER BY model").all();
  }

  /* ---- phase 2: verdicts, proposals, review ---------------------------- */

  /**
   * Disputes that are genuine list candidates and have no proposal yet. 
   * "matching" disputes are wording variants (a matching-rule fix, not a list
   * entry) and "reject" ones are junk, so neither goes to a judge.
   */
  pendingDisputes({ limit = 500, category = null } = {}) {
    const rows = category
      ? this.db
          .prepare(
            `SELECT d.* FROM disputes d
              WHERE d.route = 'list' AND d.category_id = ?
                AND NOT EXISTS (SELECT 1 FROM proposals p
                                WHERE p.category_id = d.category_id AND p.letter = d.letter AND p.term = d.normalized)
              ORDER BY d.count DESC, d.category_id, d.letter, d.normalized
              LIMIT ?`
          )
          .all(category, limit)
      : this.db
          .prepare(
            `SELECT d.* FROM disputes d
              WHERE d.route = 'list'
                AND NOT EXISTS (SELECT 1 FROM proposals p
                                WHERE p.category_id = d.category_id AND p.letter = d.letter AND p.term = d.normalized)
              ORDER BY d.count DESC, d.category_id, d.letter, d.normalized
              LIMIT ?`
          )
          .all(limit);
    return rows.map((row) => ({ ...row, personas: JSON.parse(row.personas), run_ids: JSON.parse(row.run_ids) }));
  }

  /** One verdict per (cell, model). Re-asking a model about a word is wasted quota. */
  saveVerdict({ category_id, letter, normalized, model, verdict, confidence = null, reason = null, raw = null }) {
    this.db
      .prepare(
        `INSERT INTO verdicts (category_id, letter, normalized, model, verdict, confidence, reason, raw, judged_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(category_id, letter, normalized, model) DO UPDATE SET
           verdict = excluded.verdict, confidence = excluded.confidence, reason = excluded.reason,
           raw = excluded.raw, judged_at = excluded.judged_at`
      )
      .run(category_id, letter, normalized, model, verdict, confidence, reason, raw, nowIso());
  }

  verdictsFor(category_id, letter, normalized) {
    return this.db
      .prepare("SELECT * FROM verdicts WHERE category_id = ? AND letter = ? AND normalized = ? ORDER BY model")
      .all(category_id, letter, normalized);
  }

  /**
   * A term-finder candidate enters the same queue the players' disputes use, so
   * it is judged by the same verifiers and can never be accepted on one model's
   * say-so. Existing rows are left alone: a candidate is asked about once.
   */
  addCandidate({ category_id, letter, normalized, display, reason = "term-finder: not on the accepted list", source = "termFinder" }) {
    const stamp = nowIso();
    const result = this.db
      .prepare(
        `INSERT OR IGNORE INTO disputes (category_id, letter, normalized, display, reason, suggestion, route, source, count, personas, run_ids, first_seen, last_seen)
         VALUES (?, ?, ?, ?, ?, NULL, 'list', ?, 0, ?, '[]', ?, ?)`
      )
      .run(category_id, letter, normalized, display, reason, source, JSON.stringify([source]), stamp, stamp);
    return result.changes > 0;
  }

  /** Proposals are unique per (kind, category, letter, term, action): idempotent. */
  insertProposal({ kind, category_id, letter = null, term = null, action, status = "pending", provenance = {} }) {
    const result = this.db
      .prepare(
        "INSERT OR IGNORE INTO proposals (kind, category_id, letter, term, action, status, provenance, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
      )
      .run(kind, category_id, letter, term, action, status, JSON.stringify(provenance), nowIso());
    return result.changes > 0;
  }

  proposals({ status = null, kind = null, limit = 200 } = {}) {
    const clauses = [];
    const args = [];
    if (status) {
      clauses.push("status = ?");
      args.push(status);
    }
    if (kind) {
      clauses.push("kind = ?");
      args.push(kind);
    }
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    args.push(limit);
    return this.db
      .prepare(`SELECT * FROM proposals ${where} ORDER BY category_id, letter, term, id LIMIT ?`)
      .all(...args)
      .map((row) => ({ ...row, provenance: safeJson(row.provenance) }));
  }

  proposalById(id) {
    const row = this.db.prepare("SELECT * FROM proposals WHERE id = ?").get(Number(id));
    return row ? { ...row, provenance: safeJson(row.provenance) } : null;
  }

  decideProposal(id, { status, by = "human" }) {
    const allowed = ["approved", "rejected", "skipped"];
    if (!allowed.includes(status)) throw new Error(`decideProposal: status must be one of ${allowed.join(", ")}`);
    const result = this.db
      .prepare("UPDATE proposals SET status = ?, decided_by = ?, decided_at = ? WHERE id = ?")
      .run(status, by, nowIso(), Number(id));
    return result.changes > 0;
  }

  /* ---- phase 3: releases ----------------------------------------------- */

  insertRelease({ version, status, manifest, changelog = null }) {
    this.db
      .prepare("INSERT INTO releases (version, status, manifest, changelog, created_at) VALUES (?, ?, ?, ?, ?)")
      .run(version, status, JSON.stringify(manifest), changelog, nowIso());
    return { version, status };
  }

  releaseByVersion(version) {
    const row = this.db.prepare("SELECT * FROM releases WHERE version = ?").get(version);
    return row ? { ...row, manifest: safeJson(row.manifest) } : null;
  }

  releases({ status = null } = {}) {
    const rows = status
      ? this.db.prepare("SELECT * FROM releases WHERE status = ? ORDER BY created_at DESC").all(status)
      : this.db.prepare("SELECT * FROM releases ORDER BY created_at DESC").all();
    return rows.map((row) => ({ ...row, manifest: safeJson(row.manifest) }));
  }

  latestPublishedRelease() {
    return this.releases({ status: "published" })[0] || null;
  }

  setReleaseStatus(version, status) {
    return this.db.prepare("UPDATE releases SET status = ? WHERE version = ?").run(status, version).changes > 0;
  }

  /** Held-out TEST answers: a release may add terms, never stop accepting these. */
  testAnswers() {
    return this.db
      .prepare("SELECT category_id, letter, normalized FROM answers WHERE split = 'TEST' AND ok = 1")
      .all();
  }

  proposalStats() {
    const rows = this.db.prepare("SELECT kind, action, status, COUNT(*) AS n FROM proposals GROUP BY kind, action, status").all();
    const stats = { total: 0, byStatus: {}, byKind: {} };
    for (const row of rows) {
      stats.total += row.n;
      stats.byStatus[row.status] = (stats.byStatus[row.status] || 0) + row.n;
      const key = `${row.kind}/${row.action}`;
      stats.byKind[key] = (stats.byKind[key] || 0) + row.n;
    }
    return stats;
  }
}

function safeJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return {};
  }
}

/** 70/30 TRAIN/TEST by run id, stable for the life of the run. */
export function splitFor(run_id) {
  return parseInt(sha256(String(run_id)).slice(0, 8), 16) % 10 < 7 ? "TRAIN" : "TEST";
}

export function openStore(path = "out/machine.db") {
  const full = resolvePath(path);
  ensureDir(dirname(full));
  const db = new DatabaseSync(full);
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA busy_timeout = 5000");
  db.exec(DDL);
  migrate(db);
  const store = new Store(db, full);
  store.setMeta("schema_version", SCHEMA_VERSION);
  store.setMeta("opened_at", nowIso());
  return store;
}

/**
 * Additive migrations for databases created by an older schema. A column is added,
 * never dropped, and existing rows get the honest default: a finder candidate was
 * marked in its reason before the source column existed, so it is backfilled from
 * that marker rather than being called a player rejection.
 */
function migrate(db) {
  const columns = db.prepare("PRAGMA table_info(disputes)").all().map((column) => column.name);
  if (!columns.includes("source")) {
    db.exec("ALTER TABLE disputes ADD COLUMN source TEXT NOT NULL DEFAULT 'player'");
    db.exec("UPDATE disputes SET source = 'termFinder' WHERE reason LIKE 'term-finder:%'");
  }
}

/** Ledger backed by the store's tables; same interface as MemoryLedger. */
export class SqliteLedger {
  constructor(store, { budgets = {}, day = utcDay(), breakerThreshold = 3, breakerCooldownMs = 60000 } = {}) {
    this.store = store;
    this.budgets = budgets;
    this.day = day;
    this.pending = new Map();
    this.breakerThreshold = breakerThreshold;
    this.breakerCooldownMs = breakerCooldownMs;
    this.cache = new Map();
  }

  takeBudget(role) {
    const budget = this.budgets[role];
    if (!budget) return { used: 0, budget: null };
    const used = this.used(role) + (this.pending.get(role) || 0);
    if (used >= budget) throw new BudgetExceededError(role, used, budget, this.day);
    this.pending.set(role, (this.pending.get(role) || 0) + 1);
    return { used: used + 1, budget };
  }

  used(role) {
    const row = this.store.db.prepare("SELECT COUNT(*) AS n FROM ledger WHERE day = ? AND role = ?").get(this.day, role);
    return row.n;
  }

  record(entry) {
    if (this.pending.get(entry.role)) this.pending.set(entry.role, this.pending.get(entry.role) - 1);
    this.store.db
      .prepare(
        "INSERT INTO ledger (day, role, model_requested, model_served, prompt_tokens, completion_tokens, status, ok, latency_ms, command, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
      )
      .run(
        this.day,
        entry.role,
        entry.modelRequested || null,
        entry.modelServed || null,
        entry.promptTokens || 0,
        entry.completionTokens || 0,
        entry.status || null,
        entry.ok ? 1 : 0,
        entry.latencyMs || 0,
        entry.command || null,
        nowIso()
      );
    // Keep model_stats requests in step with what actually happened.
    this.store.db
      .prepare(
        `INSERT INTO model_stats (model, requests, failures) VALUES (?, 1, ?)
         ON CONFLICT(model) DO UPDATE SET requests = requests + 1, failures = failures + excluded.failures`
      )
      .run(entry.modelRequested || "unknown", entry.ok ? 0 : 1);
  }

  stats(model) {
    if (!this.cache.has(model)) {
      this.cache.set(
        model,
        this.store.db.prepare("SELECT * FROM model_stats WHERE model = ?").get(model) || {
          model,
          requests: 0,
          failures: 0,
          consecutive_failures: 0,
          open_until: 0,
          parse_attempts: 0,
          parse_failures: 0
        }
      );
    }
    return this.cache.get(model);
  }

  breaker(model) {
    const row = this.stats(model);
    return { open: row.open_until > Date.now(), failures: row.consecutive_failures };
  }

  failModel(model, threshold = this.breakerThreshold, cooldownMs = this.breakerCooldownMs) {
    const row = this.stats(model);
    row.consecutive_failures += 1;
    if (row.consecutive_failures >= threshold) row.open_until = Date.now() + cooldownMs;
    this.store.db
      .prepare("UPDATE model_stats SET consecutive_failures = ?, open_until = ? WHERE model = ?")
      .run(row.consecutive_failures, row.open_until, model);
    return { failures: row.consecutive_failures, open: row.open_until > Date.now() };
  }

  succeedModel(model) {
    const row = this.stats(model);
    row.consecutive_failures = 0;
    row.open_until = 0;
    this.store.db.prepare("UPDATE model_stats SET consecutive_failures = 0, open_until = 0 WHERE model = ?").run(model);
  }

  noteParse(model, ok) {
    const row = this.stats(model);
    row.parse_attempts += 1;
    if (!ok) row.parse_failures += 1;
    this.store.db
      .prepare("UPDATE model_stats SET parse_attempts = ?, parse_failures = ? WHERE model = ?")
      .run(row.parse_attempts, row.parse_failures, model);
  }

  usage(role) {
    const row = this.store.db
      .prepare("SELECT COUNT(*) AS requests, COALESCE(SUM(prompt_tokens),0) AS promptTokens, COALESCE(SUM(completion_tokens),0) AS completionTokens FROM ledger WHERE role = ? AND day = ?")
      .get(role, this.day);
    return row;
  }
}
