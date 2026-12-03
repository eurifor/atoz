#!/usr/bin/env node
/*
 * DEV ONLY — a local stand-in for tools/worker.js so the custom-category flow
 * can be exercised without a TypeSafe key. It answers with the same mock the
 * dev tools use, so there is no second copy of the prompt or the rules.
 *
 *   node tools/mock-proxy.mjs          # http://127.0.0.1:8791/judge
 *   # then, in a throwaway copy of the page:
 *   #   CONFIG.jev.proxyUrl = "http://127.0.0.1:8791/judge"; enabled: true
 */
import { createServer } from "node:http";
import { mockJudge } from "./jev.mjs";

const PORT = Number(process.env.PORT) || 8791;
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type"
};

createServer((req, res) => {
  if (req.method === "OPTIONS") {
    res.writeHead(204, cors);
    res.end();
    return;
  }
  if (req.method !== "POST" || !req.url.startsWith("/judge")) {
    res.writeHead(404, { ...cors, "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "not found" }));
    return;
  }
  let body = "";
  req.on("data", (chunk) => { body += chunk; });
  req.on("end", () => {
    let payload = {};
    try {
      payload = JSON.parse(body);
    } catch {
      res.writeHead(400, { ...cors, "Content-Type": "application/json" });
      res.end(JSON.stringify({ verdict: "unsure", confidence: 0 }));
      return;
    }
    res.writeHead(200, { ...cors, "Content-Type": "application/json" });
    res.end(JSON.stringify(mockJudge(payload)));
  });
}).listen(PORT, "127.0.0.1", () => {
  console.log(`mock judge on http://127.0.0.1:${PORT}/judge`);
});
