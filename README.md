# AtoZ

A solo daily A–Z word game in one self-contained `atoz.html`, plus a build-time
content machine that proposes improvements to its categories. The game never
calls a model at runtime and its daily rules do not change.

- `atoz.html` — the game (see `PRODUCT.md` and `DESIGN.md`).
- `tools/` — dev tools for the game and the content machine.
- `config/` — machine configuration: roles, personas, schemas.
- `out/` — machine state (SQLite, logs, releases). Ignored by git.

## Unpatched methods (loopholes)

`data/loopholes.json` is the versioned registry of deliberate, letter-locked
loopholes: cheap guesses that sometimes work even though the answer is not a
normal entry. The game embeds the same object as `LOOPHOLES` so `atoz.html`
stays one self-contained file; `npm test` fails if the two copies drift.

| id | type | letters | rule |
| --- | --- | --- | --- |
| `james` | namePattern | any | a common first name (up to three words) |
| `regionalAdjective` | prefixShell | A B C D E F G I J K L M N P R S T V W | nationality + an accepted food/creature |
| `newPlace` | prefixShell | N S M L F | New/Saint/Mount/Lake/Fort + a known place word |
| `giantShell` | prefixShell | A B C D G L P | size word + an accepted creature |
| `seaShell` | prefixShell | D M O S | sea/ocean/marine + an accepted creature |
| `honorific` | honorific | C D M P | Mr/Mrs/Dr/Captain/Professor + a known name |
| `theArticle` | article | T | "The" + a title the category already accepts |

`CONFIG.loopholes` holds the switch and the caps (`enabled`, 6 per run, 2 per
method, plus `practiceCountsTowardCodex` and `stampInPractice`). The layer is
consulted only after core validation has rejected an answer, and before the
existing autocorrect — a typed name means the name, not the word its spelling
sits near. A capped method is simply not offered.
`node tools/verify.mjs` measures it with the LH goals: off changes nothing,
gibberish stays out, negatives stay out, caps are enforced and silent.

### What the player sees
- **Discovery stamp.** The first time a method works, the console prints a 2 px
  ink box: `Unpatched method found: First-Name Drop`. Once per method, never
  again; practice stays quiet unless `stampInPractice` is on.
- **The tile.** A letter solved this way keeps its green solved wash and gains
  an amber `◆` in the top-left corner. Its accessible label reads `accepted via
  an unpatched method`.
- **The share grid.** Five squares now: 🟩 clean, 🟨 helped, 🟥 revealed or
  bailed, ⬜ free skip, 🟧 unpatched. A run with any unpatched letters adds one
  final line, `Loopholes: N`. Method names and answers never appear.
- **By a thread.** Cost 1.0 or less with three or more unpatched letters earns
  the amber stamp `By a thread · 3 unpatched` on the result slip. It is a fact
  about the run, not a rank.
- **Methods Codex.** Stats lists every enabled method as a cell. Found methods
  show their name and `codexDescription`; the rest show `???` and their
  `codexHint`, so the rule can be guessed. `Found N / M` counts enabled methods.
  Every cell is a keyboard-operable button that prints its line under the grid.
  The record lives in its own versioned key (`atoz.v3.codex`), never in the
  daily run, and a legacy bare list or a corrupt value migrates to an empty
  Codex instead of breaking the game.
- **History.** Every stored daily row now carries `loopholeVersion` (the
  registry version, e.g. `lh-2`) and `loopholes` (the count), so a stored run
  says which rules it was played under.

## The content machine

An offline pipeline that uses one OpenAI-compatible endpoint to simulate players,
collect rejected answers as disputes and (in later phases) judge them, propose
categories and build versioned lexicon releases. AIs propose; evidence and a
human approve. Nothing is auto-approved and the machine never edits the daily
schedule.

### Requirements

- Node 24. `node:sqlite` is built in, so there is nothing to install for the
  machine itself; the game's dev dependencies are already in `package.json`.
- A Chat Completions endpoint. The default is a local
  [freellmpool](https://github.com/0xzr/freellmpool) proxy on
  `http://localhost:8080/v1`. Any OpenAI-compatible provider works.

### Endpoint and key (environment only)

```bash
export ATOZ_LLM_BASE_URL=http://localhost:8080/v1
export ATOZ_LLM_API_KEY=anything        # keyless loopback gateways ignore it
```

`localhost:8080/v1` and `http://host:8080` are both accepted; `/v1` is added if
missing. On a loopback endpoint with no key set, a placeholder is used
automatically. Keys are never written to files, logs, reports or commits — `.env`
and `out/` are gitignored.

`tools/run-cycle.mjs` and `tools/llm-check.mjs` read `.env` from the project root
when it exists (a variable exported in the shell still wins), so this one file is
enough:

```bash
# .env — gitignored
ATOZ_LLM_BASE_URL=https://api.groq.com/openai/v1
ATOZ_LLM_API_KEY=gsk_...
```

### Using Groq directly

Groq is a plain OpenAI-compatible endpoint at `https://api.groq.com/openai/v1`, so
nothing in the machine is provider-specific. The ids in `config/llm.json` are
Groq's current ones:

| role | model | family | reasoning sent |
| --- | --- | --- | --- |
| player | `openai/gpt-oss-20b`, then `qwen/qwen3.8-27b` | gpt-oss + qwen | `reasoning_effort: low`, `reasoning_format: hidden` for gpt-oss |
| judgeA | `openai/gpt-oss-120b` | gpt-oss | same |
| judgeB | `qwen/qwen3.8-27b` | qwen | none (qwen rejects the gpt-oss tiers) |
| judgeC | — | — | UNVERIFIED: no third family on Groq's free/developer tier |
| creator | `openai/gpt-oss-120b`, `openai/gpt-oss-20b` | gpt-oss | same |
| termFinder | `qwen/qwen3.8-27b`, `openai/gpt-oss-20b` | qwen + gpt-oss | per model |

`llama-3.3-70b-versatile` and `llama-3.1-8b-instant` were shut down for free and
developer accounts (16 Aug 2026) and are Enterprise-only, so they are deliberately
not used. `qwen/qwen3.6-27b` was replaced by `qwen/qwen3.8-27b` (14 Sep 2026).

```bash
# 1. put the key in .env (see above), then:
node tools/llm-check.mjs --list-models     # proves the key and shows what Groq offers
node tools/llm-check.mjs                    # one tiny request per role
node tools/run-cycle.mjs --live --categories=animals --personas=kid,brit
```

Groq's free tier is rate limited per minute and per day; the ledger's per-role
`dailyRequestBudget` in `config/llm.json` keeps a cycle inside that, and a cycle
stops cleanly when a budget is spent instead of hammering the endpoint.

### Start a local gateway (optional)

freellmpool needs Python 3.11+ (on this machine: `py -3.11`):

```bash
py -3.11 -m pip install freellmpool
freellmpool proxy --port 8080
# base URL http://localhost:8080/v1 · model "auto" (or a pin like groq/openai/gpt-oss-20b)
```

`config/llm.json` uses its routing aliases (`auto`, `fast`, `quality`, `fair`,
`spread`, `agent`) and concrete provider/model pins. Model ids may be changed
there; `llm-check` lists what the gateway actually offers.

### 1. Check the endpoint

```bash
node tools/llm-check.mjs                 # the endpoint from the environment
node tools/llm-check.mjs --mock          # local mock: no network, no key
node tools/llm-check.mjs --list-models    # just GET /v1/models
node tools/llm-check.mjs --role=judgeB    # one role
node tools/llm-check.mjs --role=judgeB --debug-raw   # why a reply failed
node tools/exit-probe.mjs                 # 10 exit-path runs over HTTPS, no key
node tools/exit-probe.mjs --live          # the same against ATOZ_LLM_BASE_URL
```

It lists models when `GET /v1/models` exists, then sends one tiny request per
role with that role's model, temperature and token cap, and prints latency,
success and JSON-parse success. Requests count against the quota ledger.

### 2. Dry run (no network, no key)

```bash
node tools/run-cycle.mjs
node tools/run-cycle.mjs --seed=7 --categories=animals,foods --personas=kid,brit
node tools/run-cycle.mjs --json
```

The dry run starts the deterministic mock gateway in-process, plays every
persona against every chosen category, validates each answer with the game's own
`validateAnswer` (extracted from `atoz.html`), routes each rejection, and writes
one SQLite unit per persona/category. Same seed → byte-identical
`out/logs/<run>.jsonl`.

Prove the crash/resume path:

```bash
node tools/run-cycle.mjs --run-id=demo --categories=animals --personas=kid,brit,student --crash-after=1
# exits 9, leaving the run resumable
node tools/run-cycle.mjs --resume=demo
```

Spend a budget and watch the cycle stop cleanly:

```bash
node tools/run-cycle.mjs --db=out/tmp/demo.db --categories=animals --budget=player=2
```

Failed units are retried on resume; finished units are never repeated, so no
answer is written twice.

### 3. A real cycle

```bash
export ATOZ_LLM_BASE_URL=http://localhost:8080/v1
export ATOZ_LLM_API_KEY=anything
node tools/llm-check.mjs          # must pass first
node tools/run-cycle.mjs --live --seed=1 --categories=animals
```

Live runs use the configured concurrency (default 3) and stop when a role's
daily request budget is spent. The run summary and scoreboard are printed and
saved to `out/logs/<run>.summary.json`.

### Tests

```bash
npm run test:machine      # the full machine suite: client, store, disputes, cycle, verifiers, review, release, finders, creators, page agreement
npm test                  # the game's own data gate
```

The agreement test drives 200 sampled answers through the real page in Chromium
(`?debug=1`, which exposes `window.__atozCore`) and asserts they validate exactly
as the machine's copy does. That debug hook only exists with the flag.

### Where state lives

| Path | What |
| --- | --- |
| `config/llm.json` | roles, model lists, families, settings, budgets |
| `config/personas.json` | the 12 players, read by the prompt and the mock |
| `config/schema.json` | the JSON a model must return |
| `out/machine.db` | runs, units, answers, disputes, verdicts, proposals, releases, ledger |
| `out/logs/` | deterministic JSONL per run + summary JSON |

### Anti-gaming rules the machine obeys

- Only game data (category, letter, answer words) is sent to a model — never
  source code or personal information.
- Answers are accepted or rejected by the game's function, never by a model.
- Runs are split 70/30 TRAIN/TEST by run id; only TRAIN may feed proposals.
- Thresholds live in config; a model's verdict never overrides a human.
- UNVERIFIED is never reported as PASS, and a failed check is reported as failed.

### 4. Judge the disputes (Phase 2)

A rejected answer is a claim that a real word is missing from a category. No
single model settles one: each batch goes to every judge role, and the family
quorum decides. `judgeC` has no model on Groq's free tier, so the rule is "two
known families agree" and an empty slot is never PASS.

```bash
node tools/verify-disputes.mjs --mock              # scripted judges, no network
node tools/verify-disputes.mjs --limit=60          # live judges from .env
node tools/verify-disputes.mjs --category=animals --evidence=config/evidence.json
```

Outcomes, all as **pending** proposals — nothing is auto-approved:

| quorum | proposal | meaning |
| --- | --- | --- |
| two families valid, above the threshold | `add-term` / `accept` | the list is probably missing a real word |
| a counted judge confidently invalid | `add-negative` / `add` | a future negative for the release gates |
| anything else (split, unsure, thin quorum) | `add-term` / `review` | the human queue |

Verdicts are cached per (category, letter, term, served model), so a resumed or
repeated pass never pays for the same opinion twice, and a judged cell is never
judged again.

**Evidence.** `tools/machine/evidence.mjs` is the seam for a non-model source. The
default is an honest stub that never claims evidence: `out/wikidata/wikidata.sqlite`
indexes `wd_label` by qid only, so a term lookup would full-scan 16 GB, and the
lexicon shards are build output rather than a lookup. Register a real source
(`createJsonEvidence("config/evidence.json")`) and every proposal records what it
found. Set `verification.requireEvidence: true` in `config/llm.json` to hold a
quorum-approved term in review until a source vouches for it.

### 5. Review and decide (Phase 2)

```bash
node tools/review.mjs                                  # pending queue
node tools/review.mjs --kind=add-negative
node tools/review.mjs --approve=12,15 --by=me
node tools/review.mjs --kind=add-term --approve-all    # bulk needs an explicit kind
node tools/review.mjs --report                         # out/review/report.html
```

The report is one self-contained HTML file (no script, no network) with the
quorum, every judge's verdict and confidence, the evidence, and the forced random
audit sample that a release will have to carry. Every decision records who made it
and when. Only approved rows can reach a release (Phase 3).

### 6. Build and publish a release (Phase 3)

```bash
node tools/release.mjs                  # candidate + gates, writes nothing to current
node tools/release.mjs --publish        # publishes only if every gate PASSes
node tools/release.mjs --list           # versions, statuses, current pointer
node tools/release.mjs --rollback=v1-…  # point the machine at an older release
```

Only proposals with `status = 'approved'` **and** a `decided_by` are consumed. The
release is written to `out/releases/<version>/`: `manifest.json` (every gate and
metric), `additions.json` and `categories/<id>.json`, `negatives.json`, the forced
`audit.json` sample, and `changelog.md`. `current.json` is the pointer a build
reads; rollback rewrites that one file and appends to `history.jsonl`, so no
release is ever destroyed.

| gate | what it measures | rule |
| --- | --- | --- |
| PRB | sha256 of `tests/probes.test.json` vs `goals.json` | unchanged |
| FA | fixed negatives wrongly accepted, base vs candidate | ≤ 1% and no worse than base |
| REC | held-out positives accepted | ≥ 95% and no worse than the last release |
| TST | TEST-split answers still accepted | 100% (n/a until TEST runs exist) |
| AUD | sampled approved additions corroborated by quorum or evidence | ≥ 90% |
| CAP | additions per category and in total | ≤ 25 / 200 |
| SIZE | largest shard gz and total gz | ≤ 300 KB / 150 MB |

Every gate is measured with the game's own `validateAnswer()` against a cloned
category with the approved terms merged in, so a release is judged by the rules a
player faces. Publishing is refused if any gate FAILs or is UNVERIFIED; `n/a`
means there was nothing to measure and is never reported as PASS. A refused
candidate and its changelog are kept for inspection and `current.json` is left
alone. Caps and thresholds live in `config/release.json`.

### 7. Find missing terms and propose categories (Phase 4)

```bash
node tools/find-terms.mjs --mock --category=animals --verify   # discover, then judge
node tools/find-terms.mjs --category=animals --letters=A,B,C   # just queue candidates
node tools/create-categories.mjs --mock --count=1              # propose + gate a category
```

**Term finders** ask one model which members a category is missing, per letter in
batches of 8, telling it what the game already accepts so it proposes genuinely
new words. Free-skip letters are never asked about — the game does not ask for
them, so an answer there would be invisible at best. Every candidate is inserted
as an ordinary `list` dispute, which means the **same** verifier quorum and the
**same** release gates judge it. A finder cannot accept anything, and one judge
agreeing is not enough.

Candidates carry `source = 'termFinder'` and a rejection count of 0, and the
review queue shows them as **finder** rather than as player rejections; a word a
player really typed keeps `source = 'player'` and its count. The disputes table
migrates additively (the column is added and finder rows are recognised by their
reason), so an older `out/machine.db` keeps working.

**Category creators** ask for ideas, then for the per-letter data, then measure the
category with the atoz-category-factory skill's gates. The numbers are read from
`.claude/skills/atoz-category-factory/gates.json` at runtime so they cannot drift
from the skill; the semantics are mirrored in Node so the machine stays
dependency-free (the skill's Python scripts are not invoked).

| gate | rule |
| --- | --- |
| G1 integrity | every letter present or a justified free skip; answers start with their letter; no duplicates; a free skip carries no answers |
| G2 playability | ≥ 22 playable letters, ≤ 4 free skips, ≥ 25 answers |
| G3 overlap | Jaccard against every shipped category ≤ 0.6 (parent/child exempt) |
| G4 negatives | seeded sample of other categories' answers; ≥ 99% rejected |
| G5 sensitivity | structural screen + blocked list; a human still reads every term |
| G7 difficulty | 1–3 stars from answer depth per playable letter |

A passing category becomes a **pending `new-category` proposal with status
`needs-review`** and is written to `out/drafts/<id>.json`; a failing one is written
with its gate values and never reaches the queue. Nothing is approved, scheduled
or written into `atoz.html`, and a release never consumes a `new-category`
proposal — releases carry term/negative changes to categories that already ship.

The machine generates accepted lists only, not the `nudge`/`hint`/`reveal` clues,
so G1's clue check is reported as not-generated rather than PASS; a human finishes
those before a category could ship.

### Phase status

Phases 1–4 are complete: the client, mock, llm-check, SQLite store and ledger,
players and disputes; the verifiers with family quorum, evidence interface, human
review CLI and static report; the release manager with its regression gates,
changelog and rollback; and the term finders and category creators wired into the
same verifiers and gates. Phase 5 (a budget-limited end-to-end cycle command, an
optional off-by-default scheduler, and telemetry/drift reports) is not built yet.

Nothing has been published yet: the only proposals in `out/machine.db` came from
mock judges and are uncorroborated, so the audit gate correctly refuses them.

Known gap carried into Phase 3: `disputes.classify()` routes a few junk answers
(such as `"the the the"`) to `list` instead of `reject`, so they can appear in the
queue. It is cheap for a human to skip, and fixing it changes Phase 1 routing.
