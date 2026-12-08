/*
 * One cycle: plan the units, ask the players, validate with the game, route the
 * disputes, commit each unit atomically, and resume whatever is still pending.
 *
 * Dry runs use the local mock gateway (no network, no key) and concurrency 1 so
 * two runs with the same seed produce byte-identical logs.
 */
import { join } from "node:path";
import { loadGame } from "../prompts.mjs";
import { disputeRow } from "./disputes.mjs";
import { BudgetExceededError, LlmClient, apiKeyFromEnv, endpointFromEnv, loadLlmConfig } from "./llm.mjs";
import { startMockServer } from "./mock-server.mjs";
import { judgeUnit, loadPersonas, personaById, playerMessages, unitSeed } from "./players.mjs";
import { openStore, SqliteLedger } from "./store.mjs";
import { createLog, formatTable, nowIso, resolvePath, round, utcDay, writeJson } from "./util.mjs";

export const DEFAULT_CATEGORIES = ["animals", "foods", "countries"];

export class SimulatedCrash extends Error {
  constructor(after) {
    super(`simulated crash after ${after} units`);
    this.name = "SimulatedCrash";
  }
}

const unique = (list) => [...new Set(list)];

function resolveCategories(game, requested) {
  const byId = new Map(game.prompts.map((p) => [p.id, p]));
  const ids = unique(requested && requested.length ? requested : DEFAULT_CATEGORIES);
  const missing = ids.filter((id) => !byId.has(id));
  if (missing.length) {
    throw new Error(`unknown categories: ${missing.join(", ")}\nAvailable: ${[...byId.keys()].join(", ")}`);
  }
  return ids.map((id) => byId.get(id));
}

function budgetsFrom(config, override = {}) {
  const budgets = {};
  for (const [role, cfg] of Object.entries(config.roles)) {
    if (cfg.dailyRequestBudget != null) budgets[role] = Number(cfg.dailyRequestBudget);
  }
  for (const [role, value] of Object.entries(override)) {
    if (!(role in config.roles)) throw new Error(`--budget: unknown role ${role}`);
    budgets[role] = Number(value);
  }
  return budgets;
}

function parseBudgetSpec(spec) {
  const out = {};
  if (!spec) return out;
  for (const part of String(spec).split(",")) {
    const [role, value] = part.split("=");
    if (!role || value == null) throw new Error(`--budget expects role=count pairs, got "${part}"`);
    out[role.trim()] = Number(value);
  }
  return out;
}

export { parseBudgetSpec };

/**
 * @returns {Promise<object>} the run summary; also logs every step.
 */
export async function runCycle(options = {}) {
  const config = options.config || loadLlmConfig();
  const settings = config.settings;
  const personasAll = loadPersonas();
  const game = loadGame(options.pagePath);
  const startedAt = Date.now();

  const store = options.store || openStore(options.dbPath || settings.dbPath);
  const ownsStore = !options.store;
  const budgets = budgetsFrom(config, options.budgets || parseBudgetSpec(options.budget));
  const concurrency = Math.max(1, Number(options.concurrency) || (options.mock ? 1 : Number(settings.concurrency) || 3));

  const optionSeed = Number.isFinite(Number(options.seed)) ? Number(options.seed) : 42;
  const kind = options.mock ? "dry" : "live";
  const requestedRunId = options.runId || options.resume || `${kind}-s${optionSeed}-${Date.now().toString(36)}`;

  let run = store.getRun(requestedRunId);
  let resumed = false;
  if (run) {
    if (!options.resume && !options.runId) throw new Error(`run id already exists: ${requestedRunId}`);
    if (run.status === "done" && !options.force) throw new Error(`run ${run.run_id} is already done; pass --force to rerun its failed units`);
    resumed = true;
    store.setRunStatus(run.run_id, "running", null);
    // Failed units are retryable; done units are never repeated.
    store.resetFailedUnits(run.run_id);
  } else {
    const newPersonas = unique(options.personas && options.personas.length ? options.personas : personasAll.map((p) => p.id));
    for (const id of newPersonas) personaById(personasAll, id);
    const newPrompts = resolveCategories(game, options.categories);
    run = store.createRun({
      run_id: requestedRunId,
      kind,
      seed: optionSeed,
      categories: newPrompts.map((p) => p.id),
      personas: newPersonas,
      notes: options.notes || null
    });
  }

  // A resumed run always continues exactly what it planned: a different seed,
  // category list or persona list on the command line cannot change its units.
  const seed = run.seed;
  const prompts = resolveCategories(game, run.categories);
  const personaIds = run.personas;

  if (resumed && (run.kind === "dry") !== !!options.mock) {
    throw new Error(`run ${run.run_id} is a ${run.kind} run; resume it with ${run.kind === "dry" ? "--dry-run" : "--live"}`);
  }

  let mock = null;
  let baseUrl = options.baseUrl;
  let apiKey = options.apiKey;
  let keySource = "provided";
  if (options.mock) {
    mock = await startMockServer({ prompts: game.prompts, personas: personasAll });
    baseUrl = mock.url;
    apiKey = "mock";
    keySource = "mock";
  } else {
    baseUrl = baseUrl || endpointFromEnv();
    const resolved = apiKeyFromEnv(process.env, baseUrl);
    apiKey = apiKey || resolved.key;
    keySource = resolved.source;
    if (!apiKey) {
      throw new Error(
        `No API key. Set ATOZ_LLM_API_KEY (any placeholder on a keyless loopback gateway), or run with --dry-run. Endpoint: ${baseUrl}`
      );
    }
  }

  const logPath = options.logPath || join(settings.logDir, `${run.run_id}.jsonl`);
  const sink = createLog(logPath);
  const log = (event, fields = {}) => sink.event(event, fields);

  const ledger = new SqliteLedger(store, {
    budgets,
    breakerThreshold: Number(settings.breakerThreshold) || 3,
    breakerCooldownMs: Number(settings.breakerCooldownMs) || 60000
  });
  const client = new LlmClient({
    config,
    ledger,
    log,
    fetchImpl: options.fetchImpl || null,
    baseUrl,
    apiKey,
    keySource,
    command: run.kind === "dry" ? "dry-run" : "cycle"
  });

  const units = [];
  for (const prompt of prompts) {
    for (const personaId of personaIds) units.push({ category_id: prompt.id, persona_id: personaId });
  }
  store.planUnits(run.run_id, units);

  log("cycle.start", {
    kind: run.kind,
    seed: run.seed,
    categories: prompts.map((p) => p.id),
    personas: personaIds,
    resumed,
    concurrency,
    budgets
  });
  if (resumed) log("cycle.resume", { done: store.unitCounts(run.run_id).done || 0 });

  const pending = store.pendingUnits(run.run_id);
  let completed = 0;
  let crashed = false;
  let budgetStop = false;
  const crashAfter = Number(options.crashAfter) || 0;

  async function processUnit(unit) {
    const prompt = prompts.find((p) => p.id === unit.category_id);
    const persona = personaById(personasAll, unit.persona_id);
    const seedForUnit = unitSeed(run.seed, persona.id, prompt.id);
    const messages = playerMessages({ prompt, persona, seed: seedForUnit });
    const result = await client.call("player", {
      messages,
      schema: "answers",
      meta: { persona: persona.id, category: prompt.id }
    });

    if (!result.ok) {
      store.failUnit(run.run_id, unit.persona_id, unit.category_id, result.error);
      log("unit.failed", { persona: persona.id, category: prompt.id, error: result.error });
      return { ok: false, error: result.error };
    }

    const judged = judgeUnit({ game, prompt, data: result.data });
    const disputes = judged.rejected.map((rejection) =>
      disputeRow({
        game,
        prompt,
        letter: rejection.letter,
        raw: rejection.raw,
        reason: rejection.reason,
        personaId: persona.id,
        runId: run.run_id
      })
    );
    store.commitUnit(run.run_id, {
      persona_id: persona.id,
      category_id: prompt.id,
      model: result.model,
      answers: judged.answers,
      disputes
    });
    const accepted = judged.answers.filter((a) => a.ok).length;
    log("unit.done", {
      persona: persona.id,
      category: prompt.id,
      model: result.model,
      answers: judged.answers.length,
      accepted,
      rejected: judged.answers.length - accepted,
      disputes: disputes.length,
      duplicates: judged.stats.duplicates
    });
    return { ok: true, answers: judged.answers.length, accepted };
  }

  let cursor = 0;
  async function worker() {
    while (!crashed && !budgetStop && cursor < pending.length) {
      const index = cursor;
      cursor += 1;
      const unit = pending[index];
      try {
        await processUnit(unit);
        completed += 1;
        if (crashAfter && completed >= crashAfter) {
          crashed = true;
          throw new SimulatedCrash(crashAfter);
        }
      } catch (err) {
        if (err instanceof SimulatedCrash) throw err;
        if (err instanceof BudgetExceededError) {
          budgetStop = true;
          log("cycle.budget-stop", { role: err.role, used: err.used, budget: err.budget, day: err.day });
          return;
        }
        store.failUnit(run.run_id, unit.persona_id, unit.category_id, err.message);
        log("unit.failed", { persona: unit.persona_id, category: unit.category_id, error: "internal" });
      }
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, Math.max(1, pending.length)) }, () => worker());
  const settled = await Promise.allSettled(workers);
  if (settled.some((s) => s.status === "rejected" && !(s.reason instanceof SimulatedCrash))) {
    crashed = true; // an unexpected worker failure leaves the run resumable
  }

  if (mock) await mock.close();

  const counts = store.unitCounts(run.run_id);
  let status;
  if (crashed) status = "running";
  else if (budgetStop) status = "stopped";
  else if ((counts.done || 0) === 0 && (counts.failed || 0) > 0) status = "failed";
  else status = "done";
  store.setRunStatus(run.run_id, status, crashed ? "simulated crash" : budgetStop ? "budget spent" : null);

  log("cycle.end", {
    status,
    done: counts.done || 0,
    failed: counts.failed || 0,
    pending: counts.pending || 0,
    answers: store.totalAnswers(run.run_id)
  });

  const summary = buildSummary({ store, run, status, counts, budgets, startedAt, logPath });
  writeJson(join(settings.logDir, `${run.run_id}.summary.json`), summary);
  if (ownsStore) store.close();
  return summary;
}

export function buildSummary({ store, run, status, counts, budgets, startedAt, logPath }) {
  const answerRows = store.answerStats(run.run_id);
  const total = answerRows.reduce((sum, row) => sum + row.answers, 0);
  const accepted = answerRows.reduce((sum, row) => sum + row.accepted, 0);
  const rejected = total - accepted;
  const disputes = store.disputeStats();
  const usage = store.dailyUsage(utcDay());
  const models = store.modelStats();
  return {
    run_id: run.run_id,
    kind: run.kind,
    split: run.split,
    seed: run.seed,
    status,
    categories: run.categories,
    personas: run.personas,
    units: {
      planned: (counts.done || 0) + (counts.failed || 0) + (counts.pending || 0),
      done: counts.done || 0,
      failed: counts.failed || 0,
      pending: counts.pending || 0
    },
    answers: {
      total,
      accepted,
      rejected,
      rejectionPer1000: total ? round((rejected / total) * 1000, 1) : 0,
      bySplit: answerRows
    },
    disputes: {
      rows: disputes.reduce((sum, row) => sum + row.n, 0),
      hits: disputes.reduce((sum, row) => sum + (row.hits || 0), 0),
      routes: Object.fromEntries(disputes.map((row) => [row.route, row.n]))
    },
    budgets: Object.keys(budgets).map((role) => {
      const row = usage.find((u) => u.role === role) || { requests: 0, prompt_tokens: 0, completion_tokens: 0 };
      return { role, requests: row.requests, budget: budgets[role], ptokens: row.prompt_tokens || 0, ctokens: row.completion_tokens || 0 };
    }),
    models,
    log: logPath,
    durationMs: Date.now() - startedAt,
    finishedAt: nowIso()
  };
}

export function printScoreboard(summary) {
  const lines = [];
  lines.push(`AtoZ content machine - ${summary.kind} run ${summary.run_id} (${summary.split}) status: ${summary.status}`);
  lines.push("");
  lines.push(
    formatTable([
      {
        units: `${summary.units.done}/${summary.units.planned}`,
        failed: summary.units.failed,
        pending: summary.units.pending,
        answers: summary.answers.total,
        accepted: summary.answers.accepted,
        rejected: summary.answers.rejected,
        "rej/1000": summary.answers.rejectionPer1000,
        disputes: summary.disputes.rows
      }
    ])
  );
  lines.push("");
  lines.push("Requests against today's budget");
  lines.push(formatTable(summary.budgets, { indent: "  " }));
  if (summary.models.length) {
    lines.push("");
    lines.push("Models");
    lines.push(
      formatTable(
        summary.models.map((m) => ({
          model: m.model,
          requests: m.requests,
          failures: m.failures,
          "parse ok": `${m.parse_attempts - m.parse_failures}/${m.parse_attempts}`
        })),
        { indent: "  " }
      )
    );
  }
  if (Object.keys(summary.disputes.routes).length) {
    lines.push("");
    lines.push(`Disputes by route: ${Object.entries(summary.disputes.routes).map(([route, n]) => `${route} ${n}`).join(" · ")}`);
  }
  lines.push("");
  lines.push(`Log: ${summary.log}`);
  return lines.join("\n");
}
