#!/usr/bin/env node
/*
 * WIKIPEDIA INGEST — the route for real coverage
 *
 *   node tools/ingest-wikipedia.mjs                 # build out/wikipedia/wiki.sqlite
 *   node tools/ingest-wikipedia.mjs --only=page,redirect
 *   node tools/ingest-wikipedia.mjs --prefix-test   # parse 5k rows of the page dump
 *   node tools/ingest-wikipedia.mjs --stats         # report what is already indexed
 *
 * Streams the compressed dumps from data/wikipedia/, never loads a whole dump into
 * memory, and writes a small SQLite index (node:sqlite, no extra binary):
 *
 *   page          ns 0 articles + ns 14 categories      id, ns, title, redirect
 *   redirect      article redirects (alias source)      from, ns, title
 *   linktarget    category-namespace titles only          id, title
 *   categorylinks article -> category id                 from, target, type
 *   page_props    wikibase QID per article               page, qid
 *
 * This wiki's categorylinks stores cl_target_id instead of the category name
 * (Wikimedia moved category titles into linktarget), so membership is resolved
 * through linktarget. That resolution is a SQL join, not an in-memory map: an
 * earlier version held every category title in a Map and died at 4 GB.
 */
import { createReadStream, existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { createGunzip } from "node:zlib";
import { StringDecoder } from "node:string_decoder";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ROOT, parseArgs } from "./prompts.mjs";

const { flags, value } = parseArgs();
const ONLY = value("only") ? new Set(value("only").split(",")) : null;
const DATA = join(ROOT, "data", "wikipedia");
const OUT = join(ROOT, "out", "wikipedia");
const DB_PATH = join(OUT, "wiki.sqlite");
const dumpPath = (file) => join(DATA, `enwiki-latest-${file}.sql.gz`);

/* -------------------------------------------------------------- SQL parser */
/*
 * Yields one tuple per INSERTed row as an array of strings.
 * The final character of each chunk is carried over so a quote pair split across
 * a chunk boundary is never mis-read, and nothing above the first INSERT is read
 * as a row (the schema contains parentheses too).
 */
export async function* sqlTuples(path) {
  const decoder = new StringDecoder("utf8");
  const stream = createReadStream(path).pipe(createGunzip());
  let carry = "";
  let inTuple = false;
  let inString = false;
  let escaped = false;
  let field = "";
  let values = [];
  let armed = false;
  for await (const chunk of stream) {
    const text = carry + decoder.write(chunk);
    let i = 0;
    for (; i < text.length - 1; i += 1) {
      const c = text[i];
      if (inString) {
        if (escaped) { field += c; escaped = false; }
        else if (c === "\\") escaped = true;
        else if (c === "'") {
          if (text[i + 1] === "'") { field += "'"; i += 1; }
          else inString = false;
        } else field += c;
      } else if (inTuple) {
        if (c === "'") inString = true;
        else if (c === ",") { values.push(field); field = ""; }
        else if (c === ")") { values.push(field); field = ""; yield values; values = []; inTuple = false; }
        else field += c;
      } else if (text.startsWith("INSERT", i) && !armed) {
        armed = true;
        i += 5;
      } else if (c === "(" && armed) {
        inTuple = true;
        field = "";
        values = [];
      }
    }
    carry = text.slice(i);
  }
}

/* Column order is read from the dump's own CREATE TABLE, never assumed. */
function columnOrder(header, table) {
  const start = header.indexOf(`CREATE TABLE \`${table}\``);
  if (start < 0) throw new Error(`no CREATE TABLE for ${table} in dump header`);
  const block = header.slice(start, header.indexOf("ENGINE", start));
  const names = [...block.matchAll(/^\s*`([a-z_]+)`/gm)].map((m) => m[1]);
  if (!names.length) throw new Error(`could not read columns for ${table}`);
  return names;
}

async function headerOf(path) {
  const stream = createReadStream(path).pipe(createGunzip());
  let text = "";
  for await (const chunk of stream) {
    text += chunk.toString("utf8");
    if (text.includes("INSERT INTO") || text.length > 400_000) break;
  }
  stream.destroy();
  return text;
}

/* ------------------------------------------------------------------ ingest */
function openDb() {
  mkdirSync(OUT, { recursive: true });
  const db = new DatabaseSync(DB_PATH);
  db.exec("PRAGMA journal_mode = OFF; PRAGMA synchronous = OFF; PRAGMA cache_size = -200000; PRAGMA temp_store = MEMORY;");
  db.exec(`
    CREATE TABLE IF NOT EXISTS page (id INTEGER PRIMARY KEY, ns INTEGER, title TEXT, redirect INTEGER);
    CREATE TABLE IF NOT EXISTS redirect (from_id INTEGER PRIMARY KEY, ns INTEGER, title TEXT);
    CREATE TABLE IF NOT EXISTS linktarget (id INTEGER PRIMARY KEY, title TEXT);
    CREATE TABLE IF NOT EXISTS page_props (page INTEGER PRIMARY KEY, qid TEXT);
  `);
  // An earlier layout stored the category name directly; drop it rather than
  // writing rows into the wrong columns.
  const columns = db.prepare("PRAGMA table_info(categorylinks)").all().map((row) => row.name);
  if (columns.length && !columns.includes("target_id")) db.exec("DROP TABLE categorylinks");
  db.exec("CREATE TABLE IF NOT EXISTS categorylinks (from_id INTEGER, target_id INTEGER, type TEXT)");
  return db;
}

const PICK = {
  page: { sql: "INSERT OR REPLACE INTO page (id, ns, title, redirect) VALUES (?, ?, ?, ?)", columns: ["page_id", "page_namespace", "page_title", "page_is_redirect"] },
  redirect: { sql: "INSERT OR REPLACE INTO redirect (from_id, ns, title) VALUES (?, ?, ?)", columns: ["rd_from", "rd_namespace", "rd_title"] },
  linktarget: { sql: "INSERT OR REPLACE INTO linktarget (id, title) VALUES (?, ?)", columns: ["lt_id", "lt_namespace", "lt_title"], keepNs: 14 },
  categorylinks: { sql: "INSERT INTO categorylinks (from_id, target_id, type) VALUES (?, ?, ?)", columns: ["cl_from", "cl_target_id", "cl_type"] },
  page_props: { sql: "INSERT OR REPLACE INTO page_props (page, qid) VALUES (?, ?)", columns: ["pp_page", "pp_value"], keep: ["pp_propname", "wikibase_item"] },
};

async function ingest(db, file) {
  const path = dumpPath(file);
  if (!existsSync(path)) return null;
  const order = columnOrder(await headerOf(path), file);
  const spec = PICK[file];
  const pick = spec.columns.map((name) => {
    const index = order.indexOf(name);
    if (index < 0) throw new Error(`${file} dump has no column ${name}`);
    return index;
  });
  const keepAt = spec.keep ? order.indexOf(spec.keep[0]) : -1;
  const nsAt = spec.keepNs ? order.indexOf("lt_namespace") : -1;
  const statement = db.prepare(spec.sql);
  const started = Date.now();
  let seen = 0;
  let kept = 0;
  db.exec("BEGIN");
  for await (const row of sqlTuples(path)) {
    seen += 1;
    if (keepAt >= 0 && row[keepAt] !== spec.keep[1]) continue;
    const args = pick.map((index) => row[index]);
    if (file === "page") {
      const ns = Number(args[1]);
      if (ns !== 0 && ns !== 14) continue;
      statement.run(Number(args[0]), ns, args[2], Number(args[3]));
    } else if (file === "redirect") {
      statement.run(Number(args[0]), Number(args[1]), args[2]);
    } else if (file === "linktarget") {
      if (Number(args[1]) !== spec.keepNs) continue;
      statement.run(Number(args[0]), args[2]);
    } else if (file === "categorylinks") {
      statement.run(Number(args[0]), Number(args[1]), args[2]);
    } else {
      statement.run(Number(args[0]), args[1]);
    }
    kept += 1;
    if (kept % 100_000 === 0) {
      db.exec("COMMIT");
      db.exec("BEGIN");
    }
  }
  db.exec("COMMIT");
  console.log(`${file.padEnd(14)} rows seen ${seen.toLocaleString().padStart(12)} · kept ${kept.toLocaleString().padStart(11)} · ${((Date.now() - started) / 1000).toFixed(1)}s`);
  return kept;
}

/* ------------------------------------------------------------------- modes */
if (flags.has("--prefix-test")) {
  const path = dumpPath("page");
  const order = columnOrder(await headerOf(path), "page");
  let n = 0;
  const samples = [];
  try {
    for await (const row of sqlTuples(path)) {
      if (n < 3) samples.push(row);
      n += 1;
      if (n >= 5000) break;
    }
  } catch (error) {
    console.error(`stream ended early (expected on a partial download): ${error.code || error.message}`);
  }
  console.log(`columns: ${order.join(", ")}`);
  console.log(`parsed ${n} rows`);
  for (const row of samples) console.log("  ", row[0], "ns", row[1], JSON.stringify(row[2]), "redirect", row[3]);
  process.exit(n > 4000 ? 0 : 1);
}

if (flags.has("--stats")) {
  if (!existsSync(DB_PATH)) { console.error("no index yet: run node tools/ingest-wikipedia.mjs"); process.exit(2); }
  const db = new DatabaseSync(DB_PATH);
  for (const table of ["page", "redirect", "categorylinks", "page_props"]) {
    const row = db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get();
    console.log(`${table.padEnd(14)} ${Number(row.n).toLocaleString()}`);
  }
  const cats = db.prepare("SELECT COUNT(DISTINCT category) AS n FROM categorylinks").get();
  console.log(`distinct Wikipedia categories ${Number(cats.n).toLocaleString()}`);
  console.log(`db ${(statSync(DB_PATH).size / 1e6).toFixed(0)} MB`);
  process.exit(0);
}

/* Bounded alternative to indexing every membership row: one scan keeps only the
 * categories named in a file, in the shape the builder reads. */
if (value("select")) {
  const wanted = new Set(
    readFileSync(join(ROOT, value("select")), "utf8")
      .split(/[\r\n]+/)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith("#"))
  );
  const db = openDb();
  const ltOrder = columnOrder(await headerOf(dumpPath("linktarget")), "linktarget");
  const ltId = ltOrder.indexOf("lt_id");
  const ltNs = ltOrder.indexOf("lt_namespace");
  const ltTitle = ltOrder.indexOf("lt_title");
  const ids = new Map();
  for await (const row of sqlTuples(dumpPath("linktarget"))) {
    if (Number(row[ltNs]) !== 14) continue;
    if (!wanted.has(row[ltTitle])) continue;
    ids.set(Number(row[ltId]), row[ltTitle]);
  }
  const missing = [...wanted].filter((name) => ![...ids.values()].includes(name));
  console.log(`candidate categories found ${ids.size}/${wanted.size}${missing.length ? ` · missing: ${missing.join(", ")}` : ""}`);
  db.exec("DROP TABLE IF EXISTS cat_members");
  db.exec("CREATE TABLE cat_members (category TEXT, title TEXT, type TEXT)");
  const pageOf = db.prepare("SELECT title, ns FROM page WHERE id = ?");
  const insert = db.prepare("INSERT INTO cat_members (category, title, type) VALUES (?, ?, ?)");
  const clOrder = columnOrder(await headerOf(dumpPath("categorylinks")), "categorylinks");
  const clFrom = clOrder.indexOf("cl_from");
  const clTarget = clOrder.indexOf("cl_target_id");
  const clType = clOrder.indexOf("cl_type");
  let seen = 0;
  let kept = 0;
  const started = Date.now();
  db.exec("BEGIN");
  for await (const row of sqlTuples(dumpPath("categorylinks"))) {
    seen += 1;
    const category = ids.get(Number(row[clTarget]));
    if (!category) continue;
    const type = row[clType];
    const page = pageOf.get(Number(row[clFrom]));
    if (!page) continue;
    if (type === "page" && Number(page.ns) === 0) insert.run(category, page.title, "page");
    else if (type === "subcat" && Number(page.ns) === 14) insert.run(category, page.title, "subcat");
    else continue;
    kept += 1;
    if (kept % 50000 === 0) {
      db.exec("COMMIT");
      db.exec("BEGIN");
    }
  }
  db.exec("COMMIT");
  db.exec("CREATE INDEX IF NOT EXISTS cat_members_category ON cat_members (category, type)");
  console.log(`categorylinks rows seen ${seen.toLocaleString()} · kept ${kept.toLocaleString()} · ${((Date.now() - started) / 1000).toFixed(1)}s`);
  process.exit(0);
}

const db = openDb();
let total = 0;
for (const file of ["linktarget", "page", "redirect", "categorylinks", "page_props"]) {
  if (ONLY && !ONLY.has(file)) continue;
  const kept = await ingest(db, file);
  if (kept === null) { console.error(`${file}: dump missing — skipped`); continue; }
  total += kept;
}
console.log("indexing category and page keys…");
db.exec("CREATE INDEX IF NOT EXISTS linktarget_title ON linktarget (title)");
db.exec("CREATE INDEX IF NOT EXISTS categorylinks_target ON categorylinks (target_id, type)");
db.exec("CREATE INDEX IF NOT EXISTS redirect_title ON redirect (ns, title)");
db.exec("CREATE UNIQUE INDEX IF NOT EXISTS page_title_ns ON page (ns, title)");
db.exec("ANALYZE");
db.close();
console.log(`done: ${total.toLocaleString()} rows kept · ${DB_PATH}`);
