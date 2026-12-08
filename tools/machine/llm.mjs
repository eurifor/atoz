/*
 * ONE OpenAI-compatible Chat Completions client for every role.
 *
 *   ATOZ_LLM_BASE_URL   http://localhost:8080/v1   (freellmpool proxy default)
 *   ATOZ_LLM_API_KEY    any placeholder on a keyless loopback gateway
 *
 * No provider SDK, no JSON mode, no streaming, no secrets on disk. Robustness
 * lives here so callers only ever see { ok, data, model, latencyMs, ... }:
 * rate limiting, 429/5xx backoff with jitter and Retry-After, a per-model
 * circuit breaker, parse-failure demotion and one schema-repair retry.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { requestJson } from "./http.mjs";
import { parseAndValidate, repairNote } from "./json.mjs";
import { ROOT, nowIso, round, sleep, utcDay } from "./util.mjs";

export class BudgetExceededError extends Error {
  constructor(role, used, budget, day) {
    super(`${role}: daily request budget spent (${used}/${budget} on ${day})`);
    this.name = "BudgetExceededError";
    this.role = role;
    this.used = used;
    this.budget = budget;
    this.day = day;
  }
}

/** Accept "localhost:8080/v1", "http://host:8080" or a full /v1 URL. */
export function endpointFromEnv(env = process.env) {
  let url = String(env.ATOZ_LLM_BASE_URL || "http://localhost:8080/v1").trim();
  if (!/^https?:\/\//i.test(url)) url = `http://${url}`;
  url = url.replace(/\/+$/, "");
  if (!/\/v\d+$/.test(url)) url += "/v1";
  return url;
}

/** A key is never logged. Loopback gateways ignore a placeholder. */
export function apiKeyFromEnv(env = process.env, baseUrl = endpointFromEnv(env)) {
  const key = String(env.ATOZ_LLM_API_KEY || "").trim();
  if (key) return { key, source: "env" };
  let host = "";
  try {
    host = new URL(baseUrl).hostname;
  } catch {
    host = "";
  }
  if (["localhost", "127.0.0.1", "::1", "[::1]"].includes(host)) return { key: "unused", source: "loopback-placeholder" };
  return { key: null, source: "missing" };
}

/** `canopylabs/orpheus-*` matches by prefix; everything else is an exact id. */
export function isIgnoredModel(model, ignore = []) {
  const id = String(model || "");
  return ignore.some((pattern) => {
    const p = String(pattern || "");
    if (!p) return false;
    return p.endsWith("*") ? id.startsWith(p.slice(0, -1)) : id === p;
  });
}

/**
 * Per-model request parameters such as Groq's reasoning controls. They are
 * model-scoped on purpose: a role can mix gpt-oss and qwen, and `reasoning_*
 * must only be sent to a model that documents it. Keys starting with `$` are
 * comments and never go on the wire.
 */
function paramTable(raw = {}) {
  const out = {};
  for (const [model, params] of Object.entries(raw || {})) {
    if (!params || typeof params !== "object") continue;
    const clean = Object.fromEntries(Object.entries(params).filter(([key]) => !key.startsWith("$")));
    if (Object.keys(clean).length) out[model] = clean;
  }
  return out;
}

export function loadLlmConfig(path = resolve(ROOT, "config/llm.json")) {
  const config = JSON.parse(readFileSync(path, "utf8"));
  if (!config.roles) throw new Error("config/llm.json: no roles");
  config.ignore = Array.isArray(config.ignore) ? config.ignore : [];
  config.modelParams = paramTable(config.modelParams);
  // Non-chat models are never assigned, even if a role lists one by mistake.
  config.ignoredAssignments = [];
  for (const [role, cfg] of Object.entries(config.roles)) {
    const models = Array.isArray(cfg.models) ? cfg.models : [];
    cfg.models = models.filter((model) => {
      if (!isIgnoredModel(model, config.ignore)) return true;
      config.ignoredAssignments.push({ role, model });
      return false;
    });
  }
  config.settings = {
    retries: 3,
    backoffBaseMs: 500,
    backoffMaxMs: 8000,
    breakerThreshold: 3,
    breakerCooldownMs: 60000,
    demoteAfterAttempts: 4,
    demoteParseFailureRate: 0.5,
    judgeBatchSize: 30,
    dbPath: "out/machine.db",
    logDir: "out/logs",
    ...(config.settings || {})
  };
  return config;
}

/** In-memory ledger: same interface as the SQLite one, used by tests/mock runs. */
export class MemoryLedger {
  constructor({ budgets = {}, day = utcDay() } = {}) {
    this.budgets = budgets;
    this.day = day;
    this.rows = [];
    this.pending = new Map();
    this.breakers = new Map();
    this.models = new Map();
  }
  takeBudget(role) {
    const budget = this.budgets[role];
    if (!budget) return { used: 0, budget: null };
    const used = this.rows.filter((r) => r.role === role && r.day === this.day).length + (this.pending.get(role) || 0);
    if (used >= budget) throw new BudgetExceededError(role, used, budget, this.day);
    this.pending.set(role, (this.pending.get(role) || 0) + 1);
    return { used: used + 1, budget };
  }
  record(entry) {
    const role = entry.role;
    if (this.pending.get(role)) this.pending.set(role, this.pending.get(role) - 1);
    this.rows.push({ day: this.day, ...entry });
  }
  breaker(model) {
    const state = this.breakers.get(model);
    if (!state) return { open: false, failures: 0 };
    return { open: state.until > Date.now(), failures: state.failures };
  }
  failModel(model, threshold = 3, cooldownMs = 60000) {
    const state = this.breakers.get(model) || { failures: 0, until: 0 };
    state.failures += 1;
    if (state.failures >= threshold) state.until = Date.now() + cooldownMs;
    this.breakers.set(model, state);
    return { failures: state.failures, open: state.until > Date.now() };
  }
  succeedModel(model) {
    this.breakers.set(model, { failures: 0, until: 0 });
  }
  noteParse(model, ok) {
    const row = this.models.get(model) || { attempts: 0, parse_failures: 0, requests: 0 };
    row.attempts += 1;
    if (!ok) row.parse_failures += 1;
    this.models.set(model, row);
  }
  used(role) {
    return this.rows.filter((r) => r.role === role && r.day === this.day).length;
  }
  usage(role) {
    const rows = this.rows.filter((r) => r.role === role);
    return {
      requests: rows.length,
      promptTokens: rows.reduce((sum, r) => sum + (r.promptTokens || 0), 0),
      completionTokens: rows.reduce((sum, r) => sum + (r.completionTokens || 0), 0)
    };
  }
}

// Only the final assistant message counts. Reasoning models may also return
// `reasoning`, `reasoning_content` or an `analysis` part; those are ignored, and
// an empty final message stays empty rather than falling back to the thinking.
function messageText(body) {
  const choice = body && Array.isArray(body.choices) ? body.choices[0] : null;
  const content = choice && choice.message ? choice.message.content : null;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .filter((part) => !part || typeof part === "string" || !/reason|think|analys/i.test(String(part.type || "")))
      .map((part) => (typeof part === "string" ? part : part && (part.text || part.content) ? part.text || part.content : ""))
      .join("");
  }
  return "";
}

/**
 * Everything --debug-raw needs to explain a completion, and nothing secret: the
 * Authorization header is not part of the response and the API key is never read
 * here. Reasoning is reported as a fidelity check — its length and presence say
 * whether the token budget went into thinking instead of the answer.
 */
export function diagnoseCompletion(body, { status = 0, posts = 1, error = null, errors = [], bodyPreview = "" } = {}) {
  const choice = body && Array.isArray(body.choices) ? body.choices[0] : null;
  const message = (choice && choice.message) || {};
  const raw = message.content;
  const contentText = typeof raw === "string" ? raw : Array.isArray(raw) ? JSON.stringify(raw) : "";
  const usage = (body && body.usage) || {};
  const details = usage.completion_tokens_details || {};
  const reasoning = {};
  for (const key of ["reasoning", "reasoning_content", "analysis"]) {
    if (key in message) reasoning[key] = typeof message[key] === "string" ? message[key].length : typeof message[key];
  }
  if (Array.isArray(raw)) reasoning.contentParts = raw.map((part) => (part && part.type) || typeof part);
  return {
    posts,
    status,
    served: (body && body.model) || (choice && choice.model) || null,
    finishReason: choice ? choice.finish_reason ?? null : null,
    usage: {
      prompt: usage.prompt_tokens ?? null,
      completion: usage.completion_tokens ?? null,
      total: usage.total_tokens ?? null,
      reasoning: details.reasoning_tokens ?? usage.reasoning_tokens ?? null
    },
    contentLength: contentText.length,
    contentPreview: contentText.slice(0, 300),
    contentTruncated: contentText.length > 300,
    reasoning,
    error,
    errors,
    bodyPreview
  };
}

const RETRYABLE = new Set([408, 409, 425, 429, 500, 502, 503, 504, 529]);

export class LlmClient {
  constructor({
    config = loadLlmConfig(),
    ledger,
    log = null,
    fetchImpl = null,
    onDebug = null,
    baseUrl = endpointFromEnv(),
    apiKey = apiKeyFromEnv(process.env, baseUrl).key,
    keySource = "env",
    budgets = {},
    command = "cycle"
  } = {}) {
    this.config = config;
    this.roles = config.roles;
    this.settings = config.settings;
    this.ledger = ledger || new MemoryLedger({ budgets });
    this.log = log;
    this.fetchImpl = fetchImpl;
    this.baseUrl = baseUrl;
    this.apiKey = apiKey;
    this.keySource = keySource;
    this.command = command;
    this.demoted = new Map();
    this.windows = new Map();
    this.modelParams = config.modelParams || {};
    // --debug-raw: the callback prints; the array keeps the last shapes testable.
    this.onDebug = onDebug;
    this.debugLog = [];
  }

  get usable() {
    return !!this.apiKey;
  }

  roleConfig(role) {
    const cfg = this.roles[role];
    if (!cfg) throw new Error(`unknown role: ${role} (have ${Object.keys(this.roles).join(", ")})`);
    return cfg;
  }

  /** Models in preference order; ignored ids never enter, demoted ones go last. */
  modelOrder(role) {
    const models = this.roleConfig(role).models.filter((model) => !isIgnoredModel(model, this.config.ignore));
    const demoted = models.filter((m) => this.demoted.get(m)?.demoted);
    return [...models.filter((m) => !this.demoted.get(m)?.demoted), ...demoted];
  }

  async throttle(role) {
    const cfg = this.roleConfig(role);
    const rpm = Number(cfg.requestsPerMinute) || 0;
    if (!rpm) return;
    const window = this.windows.get(role) || [];
    const now = Date.now();
    const recent = window.filter((stamp) => now - stamp < 60000);
    if (recent.length >= rpm) {
      const wait = 60000 - (now - recent[0]) + 25;
      if (wait > 0) await sleep(wait);
    }
    recent.push(Date.now());
    this.windows.set(role, recent);
  }

  /**
   * One request, fully consumed, always with `connection: close`. This is the
   * only place the client touches the network: node:https by default (no pool,
   * nothing open at exit), or an injected fetch for tests.
   */
  async send(url, { method = "GET", headers = {}, body = null, timeoutMs = 60000 } = {}) {
    if (typeof this.fetchImpl !== "function") {
      return requestJson(url, { method, headers, body, timeoutMs });
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await this.fetchImpl(url, {
        method,
        headers: { ...headers, connection: "close" },
        body: body == null ? undefined : JSON.stringify(body),
        signal: controller.signal
      });
      // Always read the body, error responses included: a half-consumed response
      // keeps its socket alive and turns exit into a teardown race.
      const text = await res.text();
      return { ok: !!res.ok, status: res.status || 0, text, retryAfter: res.headers?.get?.("retry-after") ?? null };
    } catch (err) {
      const timedOut = err && (err.name === "AbortError" || err.name === "TimeoutError");
      return { ok: false, status: 0, text: "", error: timedOut ? "timeout" : String(err?.message || err) };
    } finally {
      clearTimeout(timer);
    }
  }

  async listModels({ timeoutMs = 10000 } = {}) {
    if (!this.usable) return { ok: false, models: [], error: "no api key" };
    const res = await this.send(`${this.baseUrl}/models`, {
      headers: { authorization: `Bearer ${this.apiKey}` },
      timeoutMs
    });
    if (!res.ok) {
      return { ok: false, models: [], error: res.error || `http-${res.status}`, body: String(res.text || "").slice(0, 300) };
    }
    try {
      const body = JSON.parse(res.text);
      const models = (body.data || body.models || []).map((m) => (typeof m === "string" ? m : m.id)).filter(Boolean);
      return { ok: true, models };
    } catch (err) {
      return { ok: false, models: [], error: `unparsable-listing: ${err.message}`, body: String(res.text || "").slice(0, 300) };
    }
  }

  async post(model, messages, cfg) {
    const res = await this.send(`${this.baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${this.apiKey}` },
      body: {
        // Documented Groq reasoning controls for this model, when configured.
        // A model without tuning (qwen) never sees reasoning_* at all.
        ...(this.modelParams[model] || {}),
        model,
        messages,
        temperature: Number.isFinite(cfg.temperature) ? cfg.temperature : 0.7,
        max_tokens: Number(cfg.maxTokens) || 2048,
        stream: false
      },
      timeoutMs: Number(cfg.timeoutMs) || 60000
    });
    return { status: res.status, ok: res.ok, text: res.text, retryAfter: res.retryAfter ?? null, error: res.error || null };
  }

  /** Record one diagnostic shape and hand it to the --debug-raw printer. */
  emitDebug(body, extra) {
    const diag = diagnoseCompletion(body, extra);
    this.debugLog.push(diag);
    if (typeof this.onDebug === "function") this.onDebug(diag);
    return diag;
  }

  backoff(attempt) {
    const base = Number(this.settings.backoffBaseMs) || 500;
    const cap = Number(this.settings.backoffMaxMs) || 8000;
    const delay = Math.min(cap, base * 2 ** Math.max(0, attempt - 1));
    // Full jitter keeps a burst of runs from retrying in lockstep. Tests pass a
    // random() of 0.5 through ZERO_JITTER for byte-identical dry logs.
    return Math.round(delay / 2 + Math.random() * (delay / 2));
  }

  retryAfterMs(value) {
    if (!value) return 0;
    const seconds = Number(value);
    if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
    const date = Date.parse(value);
    return Number.isFinite(date) ? Math.max(0, date - Date.now()) : 0;
  }

  /**
   * One model, up to settings.retries+1 posts: retries on retryable failures,
   * one repair retry after unparsable JSON, then give up so call() can move on.
   */
  async attemptModel(role, model, messages, { schema, maxTokens, temperature, meta = {} }) {
    const cfg = this.roleConfig(role);
    const maxPosts = Number(this.settings.retries) + 1;
    let posts = 0;
    let repaired = false;
    let last = { ok: false, error: "not-attempted" };
    let conversation = messages;

    while (posts < maxPosts) {
      const breaker = this.ledger.breaker(model);
      if (breaker.open) return { ok: false, error: "circuit-open", model, modelRequested: model, posts };

      await this.throttle(role);
      this.ledger.takeBudget(role); // throws BudgetExceededError, never swallowed
      posts += 1;
      const started = Date.now();
      const res = await this.post(model, conversation, {
        ...cfg,
        maxTokens: maxTokens ?? cfg.maxTokens,
        temperature: temperature ?? cfg.temperature
      });
      const latencyMs = Date.now() - started;
      // Parse once, before the failure branch: --debug-raw must see the same
      // body whether Groq answered with a completion or with an error object.
      let body = null;
      try {
        body = res.text ? JSON.parse(res.text) : null;
      } catch {
        body = null;
      }
      const served = body?.model || body?.choices?.[0]?.model || model;
      const usage = body?.usage || {};
      const rawPreview = String(res.text || "").slice(0, 300);

      if (!res.ok || !res.text) {
        const status = res.status || 0;
        const debug = this.emitDebug(body, { status, posts, error: res.error || `http-${status}`, bodyPreview: rawPreview });
        this.ledger.record({
          role,
          modelRequested: model,
          modelServed: null,
          promptTokens: 0,
          completionTokens: 0,
          status: status ? `http-${status}` : res.error || "network",
          ok: false,
          latencyMs,
          command: this.command
        });
        if (RETRYABLE.has(status) || status === 0) {
          const failure = this.ledger.failModel(model, Number(this.settings.breakerThreshold), Number(this.settings.breakerCooldownMs));
          last = { ok: false, error: status ? `http-${status}` : res.error || "network", model, modelRequested: model, posts, debug };
          if (failure.open) return { ...last, error: `${last.error} (breaker open)` };
          const wait = Math.max(this.retryAfterMs(res.retryAfter), this.backoff(posts));
          await sleep(Math.min(wait, Number(this.settings.backoffMaxMs) * 2));
          continue;
        }
        // 400/401/403/404 will not improve by repeating the same request.
        this.ledger.failModel(model, Number(this.settings.breakerThreshold), Number(this.settings.breakerCooldownMs));
        return { ok: false, error: `http-${status}`, model, modelRequested: model, posts, body: rawPreview, debug };
      }

      this.ledger.record({
        role,
        modelRequested: model,
        modelServed: served,
        promptTokens: usage.prompt_tokens || 0,
        completionTokens: usage.completion_tokens || 0,
        status: "http-200",
        ok: true,
        latencyMs,
        command: this.command
      });
      this.ledger.succeedModel(model);

      const text = body ? messageText(body) : res.text;
      const parsed = parseAndValidate(text, schema);
      const debug = this.emitDebug(body, {
        status: res.status || 200,
        posts,
        error: parsed.ok ? null : parsed.errors[0] || parsed.error || null,
        errors: parsed.errors,
        bodyPreview: rawPreview
      });
      this.ledger.noteParse(model, parsed.ok);
      this.noteAttempt(model, parsed.ok);

      if (parsed.ok) {
        return {
          ok: true,
          data: parsed.data,
          modelRequested: model,
          model: served,
          latencyMs,
          posts,
          parseMode: parsed.mode,
          promptTokens: usage.prompt_tokens || 0,
          completionTokens: usage.completion_tokens || 0,
          debug,
          ...meta
        };
      }

      if (!repaired) {
        repaired = true;
        const previous = String(text).slice(0, 4000);
        conversation = [
          ...messages,
          // An empty capped reply must not become an empty assistant turn: some
          // gateways reject it, which would burn the one repair retry.
          { role: "assistant", content: previous || "(empty reply)" },
          { role: "user", content: repairNote(schema, parsed.errors) }
        ];
        last = { ok: false, error: "unparsable", model, modelRequested: model, posts, debug };
        continue;
      }
      return { ok: false, error: "unparsable", model, modelRequested: model, posts, detail: parsed.errors.slice(0, 3), debug };
    }
    return { ...last, posts };
  }

  noteAttempt(model, parsedOk) {
    const row = this.demoted.get(model) || { attempts: 0, parseFailures: 0, demoted: false };
    row.attempts += 1;
    if (!parsedOk) row.parseFailures += 1;
    if (
      !row.demoted &&
      row.attempts >= Number(this.settings.demoteAfterAttempts) &&
      row.parseFailures / row.attempts > Number(this.settings.demoteParseFailureRate)
    ) {
      row.demoted = true;
      this.log?.("llm.demoted", { role: undefined, model, attempts: row.attempts, parseFailures: row.parseFailures });
    }
    this.demoted.set(model, row);
  }

  /** Ask every configured model in order until one returns schema-valid JSON. */
  async call(role, { messages, schema = "answers", maxTokens, temperature, meta = {} } = {}) {
    const order = this.modelOrder(role);
    let last = { ok: false, error: "no-model", role };
    for (const model of order) {
      const result = await this.attemptModel(role, model, messages, { schema, maxTokens, temperature, meta });
      if (result.ok) return { ...result, role };
      last = { ...result, role };
      this.log?.("llm.attempt-failed", {
        role,
        model,
        error: result.error,
        posts: result.posts
      });
    }
    return last;
  }

  /** One tiny request in the role's own configuration; used by llm-check. */
  async checkRole(role) {
    const order = this.modelOrder(role);
    if (!order.length) {
      return { role, modelRequested: null, ok: false, unverified: true, error: "unverified", model: null, latencyMs: 0, posts: 0 };
    }
    const model = order[0];
    const started = Date.now();
    const result = await this.attemptModel(role, model, [
      { role: "system", content: "You are a health check. Reply with strict JSON only." },
      { role: "user", content: 'Return exactly this JSON and nothing else: {"ok": true}' }
    ], { schema: "echo", maxTokens: this.roleConfig(role).checkMaxTokens ?? 32, temperature: 0 });
    // Only a real answer has a served model; a failed request must not claim one.
    return {
      role,
      modelRequested: model,
      ok: result.ok,
      model: result.ok ? result.model || null : null,
      error: result.error || null,
      latencyMs: result.ok ? result.latencyMs : Date.now() - started,
      posts: result.posts || 0,
      debug: result.debug || null
    };
  }

  usageReport() {
    const rows = Object.keys(this.roles).map((role) => ({
      role,
      requests: typeof this.ledger.used === "function" ? this.ledger.used(role) : 0,
      budget: this.roles[role].dailyRequestBudget ?? "—",
      models: this.roles[role].models.join(", "),
      family: this.roles[role].family
    }));
    return rows;
  }
}
