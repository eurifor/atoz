#!/usr/bin/env node
/*
 * EXIT-PROBE — prove llm-check exits cleanly, repeatedly, over real HTTPS.
 *
 *   node tools/exit-probe.mjs              # 10 runs against a local HTTPS gateway
 *   node tools/exit-probe.mjs --runs=20
 *   node tools/exit-probe.mjs --live       # 10 runs against ATOZ_LLM_BASE_URL
 *
 * The local gateway answers 401 the way a real one does without a key, so the
 * default run needs no network and no credentials but still goes over TLS. A 401
 * is an expected result: what is checked is that every run ends with the same
 * exit code and no libuv assertion, i.e. that the process leaves the loop
 * instead of being torn out of it (nodejs/node#56645 on Windows). The API key is
 * never printed, not even a dummy one.
 */
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer } from "node:https";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { endpointFromEnv } from "./machine/llm.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const TLS = join(ROOT, "tests", "fixtures", "tls");

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(`--${name}`);
const value = (name) => {
  const hit = argv.find((arg) => arg.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : null;
};
const runs = Math.max(1, Number(value("runs")) || 10);
const live = flag("live");

function runCheck(env) {
  return new Promise((done) => {
    const child = spawn(process.execPath, [join(ROOT, "tools", "llm-check.mjs"), "--list-models"], {
      cwd: ROOT,
      env: { ...process.env, ATOZ_LLM_BASE_URL: "", ATOZ_LLM_API_KEY: "", ...env },
      stdio: ["ignore", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("close", (code) => done({ code, stdout, stderr }));
  });
}

let gateway = null;
let env;
if (live) {
  const key = String(process.env.ATOZ_LLM_API_KEY || "").trim();
  env = { ATOZ_LLM_BASE_URL: endpointFromEnv(), ATOZ_LLM_API_KEY: key };
  console.log(`exit-probe: ${runs} runs against ${env.ATOZ_LLM_BASE_URL} (key ${key ? "from environment" : "MISSING"})`);
} else {
  gateway = createServer(
    { key: readFileSync(join(TLS, "key.pem")), cert: readFileSync(join(TLS, "cert.pem")) },
    (_req, res) => {
      const body = JSON.stringify({ error: { message: "unauthorized (exit probe)" } });
      res.writeHead(401, { "content-type": "application/json", "content-length": Buffer.byteLength(body) });
      res.end(body);
    }
  );
  await new Promise((done) => gateway.listen(0, "127.0.0.1", done));
  env = {
    ATOZ_LLM_BASE_URL: `https://127.0.0.1:${gateway.address().port}/v1`,
    ATOZ_LLM_API_KEY: "exit-probe-not-a-key",
    NODE_EXTRA_CA_CERTS: join(TLS, "cert.pem")
  };
  console.log(`exit-probe: ${runs} runs against a local HTTPS gateway on 127.0.0.1 (no key needed)`);
}

const results = [];
for (let i = 1; i <= runs; i += 1) {
  const result = await runCheck(env);
  const aborted = /Assertion failed/.test(result.stderr);
  results.push({ run: i, exit: result.code, assertion: aborted ? "ASSERTION" : "none" });
  console.log(`  run ${String(i).padStart(2)}  exit=${String(result.code).padStart(2)}  assertion=${aborted ? "YES" : "none"}`);
  if (aborted) console.log(result.stderr.trim());
}

if (gateway) {
  gateway.closeAllConnections?.();
  await new Promise((done) => gateway.close(done));
}

const codes = [...new Set(results.map((r) => r.exit))];
const aborted = results.filter((r) => r.assertion !== "none").length;
console.log("");
console.log(`Exit codes: ${results.map((r) => r.exit).join(" ")}`);
console.log(`Distinct exit codes: ${codes.join(", ")}${codes.length === 1 ? "" : "  (WARNING: unstable)"}`);
console.log(`Runs with "Assertion failed": ${aborted}/${results.length}`);
if (aborted || codes.length !== 1 || !codes.every((code) => code === 0 || code === 1)) {
  console.log("FAIL: the process did not exit cleanly");
  process.exitCode = 1;
} else {
  console.log("PASS: every run left the event loop on its own");
  process.exitCode = 0;
}
