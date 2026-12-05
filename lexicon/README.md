# AtoZ recognition lexicon — pilot

Everything below is reproducible on a clean checkout with Node 24 and the dev
dependencies already in `package.json`.

## One-time data

```bash
mkdir -p data/conceptnet
curl -sSL -C - -o data/conceptnet/conceptnet-assertions-5.7.0.csv.gz \
  https://s3.amazonaws.com/conceptnet/downloads/2019/edges/conceptnet-assertions-5.7.0.csv.gz
sha256sum data/conceptnet/conceptnet-assertions-5.7.0.csv.gz \
  | tee data/conceptnet/conceptnet-assertions-5.7.0.csv.gz.sha256
```

The dump is 497,963,447 bytes and streams; it is never loaded into memory. WordNet
comes from `node_modules/wordnet-db`. Nothing else is downloaded.

## Build

```bash
node tools/build-lexicon.mjs                    # approved categories -> out/lexicon/<version>/
node tools/build-lexicon.mjs --no-conceptnet     # fast, WordNet + curated only
node tools/build-lexicon.mjs --include-draft     # what-if: drafted categories included
```

The version is `v1-<12 hex>` derived from the ontology, the curated answers and
the ConceptNet SHA-256, so the same inputs always produce the same directory and
byte-identical shards. Output:

```
out/lexicon/<version>/manifest.json                  # counts, sources, per-shard SHA-256
out/lexicon/<version>/items.json                     # item -> categories + provenance
out/lexicon/<version>/<category>/<LETTER>.json        # sorted match keys + 8 suggestions
```

## Verify

```bash
node tools/verify-lexicon.mjs              # score the newest build
node tools/verify-lexicon.mjs --json       # machine-readable
node tools/verify-lexicon.mjs --version=v1-9f4fb0bcb1ad
```

Thresholds and the probe hash live in `goals.json` under `lexiconGoals` and
`lexiconProbesSha256`; the probes are `lexicon/probes/probes.raw.json` and are
frozen. Every run appends to `lexicon/verify-history.jsonl`.

The game's own loop is unchanged:

```bash
node tools/check.mjs        # data gate
node tools/verify.mjs       # 18 goals
node tools/diagnose.mjs     # Step 0: disputes + variant audit
```

## Turning the lexicon on in the page

`atoz.html` ships with `CONFIG.lexicon.enabled = false`, so the daily is exactly
what it was. To use a build, point it at the pinned version and serve the shard
folder beside the page:

```js
lexicon: { enabled: true, baseUrl: "lexicon", version: "v1-9f4fb0bcb1ad", timeoutMs: 1200 }
```

Review order is curated aliases → lexicon shard → near-miss feedback. A shard
that is missing, offline or slower than `timeoutMs` silently falls back to the
curated lists, and `history` entries record `lexiconVersion`.
