#!/usr/bin/env node
/*
 * WIKIDATA INGEST — the type hierarchy behind the categories
 *
 *   node tools/ingest-wikidata.mjs                  # build out/wikidata/wikidata.sqlite
 *   node tools/ingest-wikidata.mjs --prefix          # parse the first 200k lines only
 *   node tools/ingest-wikidata.mjs --fresh           # discard an existing index and rebuild
 *   node tools/ingest-wikidata.mjs --stats           # report what is indexed
 *   node tools/ingest-wikidata.mjs --ancestors=Q5    # closure sanity check
 *
 * Streams data/wikidata/wikidata-latest-truthy.nt.bz2 through the system bzcat
 * (Node has no bzip2 decoder) and keeps only what the lexicon needs:
 *
 *   wd_edge   P31 (instance of) and P279 (subclass of)  child, parent, prop
 *   wd_label  English labels                            qid -> label
 *
 * The dump is ~43.8 GB compressed and is never held in memory; the 4 GB Map that
 * killed the Wikipedia ingest is exactly the mistake this avoids.
 */
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { existsSync, mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ROOT, parseArgs } from "./prompts.mjs";

const { flags, value } = parseArgs();
const DUMP = join(ROOT, "data", "wikidata", "wikidata-latest-truthy.nt.bz2");
const OUT = join(ROOT, "out", "wikidata");
const DB_PATH = join(OUT, "wikidata.sqlite");

const ENTITY = /^<http:\/\/www\.wikidata\.org\/entity\/(Q\d+)> <http:\/\/www\.wikidata\.org\/prop\/direct\/(P31|P279)> <http:\/\/www\.wikidata\.org\/entity\/(Q\d+)> \.$/;
const LABEL = /^<http:\/\/www\.wikidata\.org\/entity\/(Q\d+)> <http:\/\/www\.w3\.org\/2000\/01\/rdf-schema#label> "((?:[^"\\]|\\.)*)"@en \.$/;

function stream() {
  const cat = spawn("bzcat", [DUMP], { stdio: ["ignore", "pipe", "inherit"] });
  cat.on("error", (error) => {
    console.error(`bzcat could not start: ${error.message}`);
    process.exit(2);
  });
  return createInterface({ input: cat.stdout, crlfDelay: Infinity });
}

function openDb() {
  mkdirSync(OUT, { recursive: true });
  const db = new DatabaseSync(DB_PATH);
  // WAL so a reader (--stats, --ancestors, or a query run by hand) never blocks a
  // COMMIT: the first full run died 47 minutes in with "database is locked".
  // busy_timeout covers the write lock itself; synchronous=NORMAL is safe under WAL.
  db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 60000; PRAGMA cache_size = -200000; PRAGMA temp_store = MEMORY;");
  db.exec(`
    CREATE TABLE IF NOT EXISTS wd_edge (child TEXT, parent TEXT, prop TEXT);
    CREATE TABLE IF NOT EXISTS wd_label (qid TEXT PRIMARY KEY, label TEXT);
  `);
  return db;
}

if (flags.has("--stats")) {
  if (!existsSync(DB_PATH)) { console.error("no index yet"); process.exit(2); }
  const db = new DatabaseSync(DB_PATH, { readOnly: true });
  db.exec("PRAGMA busy_timeout = 60000;");
  for (const table of ["wd_edge", "wd_label"]) {
    console.log(`${table.padEnd(10)} ${Number(db.prepare(`SELECT COUNT(*) n FROM ${table}`).get().n).toLocaleString()}`);
  }
  const per = db.prepare("SELECT prop, COUNT(*) n FROM wd_edge GROUP BY prop ORDER BY n DESC").all();
  for (const row of per) console.log(`  ${row.prop} ${Number(row.n).toLocaleString()}`);
  console.log(`db ${(statSync(DB_PATH).size / 1e6).toFixed(0)} MB`);
  process.exit(0);
}

if (flags.has("--ancestors")) {
  const qid = value("ancestors");
  const db = new DatabaseSync(DB_PATH, { readOnly: true });
  db.exec("PRAGMA busy_timeout = 60000;");
  const rows = db.prepare(
    `WITH RECURSIVE up(id) AS (
       SELECT ? UNION
       SELECT e.parent FROM wd_edge e JOIN up ON e.child = up.id WHERE e.prop = 'P279'
     ) SELECT id FROM up LIMIT 40`
  ).all(qid);
  const label = db.prepare("SELECT label FROM wd_label WHERE qid = ?");
  console.log(`${qid} (${label.get(qid)?.label || "?"}) subclass closure: ${rows.map((r) => `${r.id}${label.get(r.id)?.label ? `=${label.get(r.id).label}` : ""}`).join(", ")}`);
  process.exit(0);
}

if (flags.has("--prefix")) {
  if (!existsSync(DUMP)) { console.error(`no dump at ${DUMP}`); process.exit(2); }
  let lines = 0;
  let edges = 0;
  let labels = 0;
  for await (const line of stream()) {
    lines += 1;
    if (ENTITY.test(line)) edges += 1;
    else if (LABEL.test(line)) labels += 1;
    if (lines >= 200_000) break;
  }
  console.log(`${lines.toLocaleString()} lines · ${edges} P31/P279 · ${labels} en labels`);
  process.exit(0);
}

if (!existsSync(DUMP)) { console.error(`no dump at ${DUMP} — download it first`); process.exit(2); }
const db = openDb();
// A full ingest appends. Re-running against a partial index would silently double
// every edge already in it, so a rebuild has to be asked for.
const existing = Number(db.prepare("SELECT COUNT(*) n FROM wd_edge").get().n);
if (existing > 0) {
  if (!flags.has("--fresh")) {
    console.error(`out/wikidata/wikidata.sqlite already holds ${existing.toLocaleString()} edges — pass --fresh to rebuild it from the dump`);
    process.exit(2);
  }
  db.exec("DELETE FROM wd_edge; DELETE FROM wd_label;");
  console.log(`dropped ${existing.toLocaleString()} edges from the existing index`);
}
const edge = db.prepare("INSERT INTO wd_edge (child, parent, prop) VALUES (?, ?, ?)");
const label = db.prepare("INSERT OR REPLACE INTO wd_label (qid, label) VALUES (?, ?)");
let lines = 0;
let edges = 0;
let labels = 0;
const started = Date.now();
db.exec("BEGIN");
for await (const line of stream()) {
  lines += 1;
  const asEntity = ENTITY.exec(line);
  if (asEntity) {
    edge.run(asEntity[1], asEntity[3], asEntity[2]);
    edges += 1;
  } else {
    const asLabel = LABEL.exec(line);
    if (asLabel) {
      label.run(asLabel[1], asLabel[2].replace(/\\(.)/g, "$1"));
      labels += 1;
    }
  }
  if ((edges + labels) % 200_000 === 0) {
    db.exec("COMMIT");
    db.exec("BEGIN");
    console.log(`${lines.toLocaleString()} lines · ${edges.toLocaleString()} edges · ${labels.toLocaleString()} labels · ${((Date.now() - started) / 60000).toFixed(1)} min`);
  }
}
db.exec("COMMIT");
console.log("indexing…");
db.exec("CREATE INDEX IF NOT EXISTS wd_edge_child ON wd_edge (child, prop)");
db.close();
console.log(`done: ${lines.toLocaleString()} lines · ${edges.toLocaleString()} edges · ${labels.toLocaleString()} labels · ${DB_PATH}`);
