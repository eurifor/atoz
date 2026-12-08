#!/usr/bin/env node
/*
 * RELEASE — Phase 3: turn approved proposals into a versioned release.
 *
 *   node tools/release.mjs                 # build a candidate, run every gate
 *   node tools/release.mjs --publish       # publish only if every gate passes
 *   node tools/release.mjs --list          # releases and the current pointer
 *   node tools/release.mjs --rollback=v1-… # point the machine at an older release
 *
 * A release is data on disk under out/releases/<version>/: additions per category,
 * new negatives, the audit sample, a manifest of every gate and a changelog. The
 * game's own validateAnswer() measures the gates against a candidate category, so
 * a release is judged by the rules players face. Nothing is published when a gate
 * fails or cannot be measured.
 *
 * Exit codes: 0 built/published/listed, 1 refused, bad arguments or no such release.
 */
import { loadGame } from "./prompts.mjs";
import { loadDotEnv } from "./machine/env.mjs";
import { loadLlmConfig } from "./machine/llm.mjs";
import { buildRelease, currentPointer, loadReleaseConfig, rollbackTo } from "./machine/release.mjs";
import { openStore } from "./machine/store.mjs";
import { flushOutput, formatTable } from "./machine/util.mjs";

loadDotEnv();

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(`--${name}`);
const value = (name) => {
  const hit = argv.find((arg) => arg.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : null;
};

const HELP = `Usage: node tools/release.mjs [options]

  --publish              publish the release if every gate passes (never on FAIL)
  --list                 list releases and the current pointer
  --rollback=VERSION     point the machine at an older published release
  --version=NAME         name this release (default v<seq>-<content hash>)
  --releases=PATH        releases directory (default out/releases)
  --db=PATH              store to use (default out/machine.db)
  --by=NAME              who built it (default "human")
  --json                 print the manifest summary as JSON
  --help                 this text

Gates: PRB probe hash · FA false accepts on fixed negatives · REC held-out recall ·
TST TEST-split answers · AUD audit precision · CAP additions · SIZE budgets.
Publishing is refused unless every gate is PASS (n/a means nothing to measure).`;

const GATE_STATUS_ORDER = { FAIL: 0, UNVERIFIED: 1, PASS: 2, "n/a": 3 };

async function main() {
  if (flag("help")) {
    console.log(HELP);
    return 0;
  }
  const releaseConfig = loadReleaseConfig();
  if (value("releases")) releaseConfig.releasesDir = value("releases");
  const store = openStore(value("db") || loadLlmConfig().settings.dbPath);

  try {
    if (flag("list") || value("rollback")) {
      if (value("rollback")) {
        const result = rollbackTo({ store, config: releaseConfig, version: value("rollback"), by: value("by") || "human" });
        if (!result.ok) {
          console.error(`rollback refused: ${result.error}`);
          return 1;
        }
        console.log(`rolled back  ${result.from || "(none)"} -> ${result.to}`);
        console.log(`pointer      ${releaseConfig.releasesDir}/current.json`);
        return 0;
      }
      const rows = store.releases();
      const pointer = currentPointer(releaseConfig);
      console.log(`AtoZ releases — ${rows.length} total · current ${pointer?.version || "(none)"}`);
      console.log("");
      console.log(
        formatTable(
          rows.map((row) => ({
            version: row.version,
            status: row.status,
            added: row.manifest?.counts?.additions ?? "",
            negatives: row.manifest?.counts?.negatives ?? "",
            created: row.created_at,
            current: row.version === pointer?.version ? "*" : ""
          }))
        )
      );
      return 0;
    }

    const game = loadGame();
    const result = buildRelease({
      store,
      game,
      config: releaseConfig,
      version: value("version"),
      publish: flag("publish"),
      by: value("by") || "human"
    });

    if (result.status === "empty") {
      console.log("Nothing to release: no approved proposals. Decide the queue with `node tools/review.mjs` first.");
      return 0;
    }

    console.log(`AtoZ release ${result.version} — ${result.status}${result.base ? ` (base ${result.base})` : ""}`);
    console.log(`dir       ${result.dir}`);
    console.log("");
    console.log(
      formatTable(
        [...result.gates]
          .sort((a, b) => (GATE_STATUS_ORDER[a.status] ?? 9) - (GATE_STATUS_ORDER[b.status] ?? 9))
          .map((gate) => ({
            gate: `${gate.id} ${gate.title}`,
            metric: gate.metric,
            value: gate.value,
            rule: `${gate.op} ${gate.threshold}`,
            status: gate.status
          }))
      )
    );
    console.log("");
    console.log(
      formatTable([
        {
          additions: result.counts.additions,
          negatives: result.counts.negatives,
          categories: result.counts.categories,
          recall: result.metrics.heldOutRecall == null ? "n/a" : `${result.metrics.heldOutRecall.toFixed(1)}%`,
          "false accepts": result.metrics.falseAcceptRate == null ? "n/a" : `${result.metrics.falseAcceptRate.toFixed(2)}%`,
          audit: result.metrics.auditPrecision == null ? "n/a" : `${result.metrics.auditPrecision.toFixed(1)}%`
        }
      ])
    );
    if (result.skipped.length) {
      console.log("");
      console.log(`skipped ${result.skipped.length}: ${result.skipped.map((item) => `${item.term} (${item.why})`).join(", ")}`);
    }
    console.log("");

    const failing = result.gates.filter((gate) => gate.status === "FAIL" || gate.status === "UNVERIFIED");
    if (flag("publish") && !result.published) {
      console.error(`Publishing refused: ${failing.map((gate) => `${gate.id} ${gate.status}`).join(", ")}.`);
      console.error("The candidate and its changelog are kept for inspection; current.json was not changed.");
      return 1;
    }
    if (result.published) {
      console.log(`Published. Current pointer: ${releaseConfig.releasesDir}/current.json`);
      console.log(`Changelog: ${result.dir}/changelog.md`);
    } else {
      console.log("Candidate written, not published. Re-run with --publish when it looks right.");
      if (failing.length) console.log(`Blocking gates: ${failing.map((gate) => `${gate.id} ${gate.status}`).join(", ")}`);
    }
    if (flag("json")) console.log(JSON.stringify({ ...result, changelog: undefined }, null, 2));
    return result.status === "rejected" ? 1 : 0;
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
