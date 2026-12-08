/*
 * The machine's HTTP transport: node:https / node:http with `agent: false`.
 *
 * Why not global fetch: undici keeps TLS sockets in a pooled dispatcher and
 * closes them during process teardown. On Windows, Node can call uv_async_send()
 * on a handle that is already closing there, and libuv aborts the process with
 *
 *   Assertion failed: !(handle->flags & UV_HANDLE_CLOSING), src\win\async.c
 *
 * after the work has finished (nodejs/node#56645). A plain request with no
 * agent, `connection: close` and a response that is read to the end leaves
 * nothing alive at exit. The promise resolves only once the socket is closed,
 * so a caller that returns immediately afterwards cannot race the teardown.
 *
 * Every response body is always consumed, including error responses.
 */
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";

/** Wait this long for the socket's close event before settling anyway. */
const SOCKET_CLOSE_GRACE_MS = 500;

/**
 * One request, one socket. Resolves (never rejects) with
 * { ok, status, text, retryAfter?, error? } so callers handle failure as data.
 */
export function requestJson(url, { method = "GET", headers = {}, body = null, timeoutMs = 60000 } = {}) {
  return new Promise((resolve) => {
    let target;
    try {
      target = new URL(url);
    } catch (err) {
      resolve({ ok: false, status: 0, text: "", error: `bad-url: ${err.message}` });
      return;
    }

    const transport = target.protocol === "https:" ? httpsRequest : httpRequest;
    const payload = body == null ? null : Buffer.from(typeof body === "string" ? body : JSON.stringify(body));
    const finalHeaders = { accept: "application/json", connection: "close", ...headers };
    if (payload) finalHeaders["content-length"] = String(payload.length);

    let settled = false;
    let timer = null;
    let closeGrace = null;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (closeGrace) clearTimeout(closeGrace);
      resolve(value);
    };

    const req = transport(target, { method, agent: false, headers: finalHeaders }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("error", (err) => finish({ ok: false, status: 0, text: "", error: err.message }));
      res.on("aborted", () => finish({ ok: false, status: 0, text: "", error: "aborted" }));
      res.on("end", () => {
        const status = res.statusCode || 0;
        const value = {
          ok: status >= 200 && status < 300,
          status,
          text: Buffer.concat(chunks).toString("utf8"),
          retryAfter: res.headers["retry-after"] ?? null
        };
        // Drain first, close second: a TLS socket still shutting down when the
        // process exits is exactly what trips the Windows assertion.
        const socket = req.socket;
        if (socket && !socket.closed && !socket.destroyed) {
          socket.once("close", () => finish(value));
          closeGrace = setTimeout(() => finish(value), SOCKET_CLOSE_GRACE_MS);
        } else {
          finish(value);
        }
      });
    });

    timer = setTimeout(() => {
      req.destroy();
      finish({ ok: false, status: 0, text: "", error: "timeout" });
    }, Math.max(1, timeoutMs));

    // An error after the response ended is a teardown race, not a request
    // failure: the body is already in hand, so finish() keeps the first result.
    req.on("error", (err) => finish({ ok: false, status: 0, text: "", error: err.message }));
    if (payload) req.write(payload);
    req.end();
  });
}
