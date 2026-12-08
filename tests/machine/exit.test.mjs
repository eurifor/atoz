/*
 * Exit-path tests. On Windows, a Node process that is torn down while a handle
 * is still closing aborts with "Assertion failed: ... src\win\async.c ..."
 * (nodejs/node#56645). These tests keep the machine's CLIs on the exit path that
 * avoids it: no process.exit(), one fresh socket per request, bodies always
 * read, and a clean exit over real TLS.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";
import { requestJson } from "../../tools/machine/http.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..", "..");
const TLS = join(ROOT, "tests", "fixtures", "tls");
const SERVERS = [];

after(async () => {
  await Promise.all(
    SERVERS.map((server) => {
      server.closeAllConnections?.();
      return new Promise((done) => server.close(done));
    })
  );
});

async function listen(server) {
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  SERVERS.push(server);
  return server.address().port;
}

function unauthorized(res) {
  const body = JSON.stringify({ error: { message: "unauthorized" } });
  res.writeHead(401, { "content-type": "application/json", "content-length": Buffer.byteLength(body) });
  res.end(body);
}

function runCli(env, args = ["--list-models"]) {
  return new Promise((done) => {
    const child = spawn(process.execPath, [join(ROOT, "tools", "llm-check.mjs"), ...args], {
      cwd: ROOT,
      // Cleared first so a real gateway in this shell cannot leak into a test.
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

/** Comments explain the rule; only code may break it. */
function codeOnly(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/[^\n]*/g, "$1");
}

test("no machine entry point calls process.exit", () => {
  const machine = readdirSync(join(ROOT, "tools", "machine")).filter((file) => file.endsWith(".mjs"));
  const files = ["tools/llm-check.mjs", "tools/run-cycle.mjs", ...machine.map((file) => `tools/machine/${file}`)];
  for (const file of files) {
    const source = codeOnly(readFileSync(join(ROOT, file), "utf8"));
    assert.doesNotMatch(source, /process\.exit\s*\(/, `${file}: set process.exitCode and flush the streams instead`);
  }
});

test("the transport closes every connection instead of pooling it", async () => {
  const seen = [];
  let connections = 0;
  const server = createHttpServer((req, res) => {
    seen.push(req.headers);
    unauthorized(res);
  });
  server.on("connection", () => {
    connections += 1;
  });
  const port = await listen(server);

  const first = await requestJson(`http://127.0.0.1:${port}/v1/models`);
  const second = await requestJson(`http://127.0.0.1:${port}/v1/models`);

  assert.equal(first.status, 401);
  assert.equal(second.status, 401);
  assert.equal(seen.length, 2, "an error body is read as well, not discarded");
  assert.ok(seen.every((headers) => headers.connection === "close"), "every request tells the server to close");
  assert.equal(connections, 2, "a fresh socket per request: no keep-alive pool left for exit to tear down");
});

test("llm-check exits cleanly over HTTPS when the gateway refuses", async () => {
  const server = createHttpsServer({ key: readFileSync(join(TLS, "key.pem")), cert: readFileSync(join(TLS, "cert.pem")) }, (_req, res) => unauthorized(res));
  const port = await listen(server);

  const result = await runCli({
    ATOZ_LLM_BASE_URL: `https://127.0.0.1:${port}/v1`,
    ATOZ_LLM_API_KEY: "dummy-exit-test",
    NODE_EXTRA_CA_CERTS: join(TLS, "cert.pem")
  });

  assert.equal(result.code, 1, "a 401 fails the check");
  assert.match(result.stdout, /http-401/);
  assert.doesNotMatch(result.stderr, /Assertion failed/, "the process left the loop instead of aborting in teardown");
});

test("llm-check --list-models exits 0 over HTTPS when the gateway lists models", async () => {
  const server = createHttpsServer({ key: readFileSync(join(TLS, "key.pem")), cert: readFileSync(join(TLS, "cert.pem")) }, (_req, res) => {
    const body = JSON.stringify({ object: "list", data: [{ id: "probe/model-a" }, { id: "probe/model-b" }] });
    res.writeHead(200, { "content-type": "application/json", "content-length": Buffer.byteLength(body) });
    res.end(body);
  });
  const port = await listen(server);

  const result = await runCli({
    ATOZ_LLM_BASE_URL: `https://127.0.0.1:${port}/v1`,
    ATOZ_LLM_API_KEY: "dummy-exit-test",
    NODE_EXTRA_CA_CERTS: join(TLS, "cert.pem")
  });

  assert.equal(result.code, 0, `expected a clean pass, stderr: ${result.stderr}`);
  assert.match(result.stdout, /probe\/model-a/);
  assert.doesNotMatch(result.stderr, /Assertion failed/);
});
