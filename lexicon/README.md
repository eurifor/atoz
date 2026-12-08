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

## Wikipedia index (started, measured)

```bash
node tools/ingest-wikipedia.mjs                          # all dumps -> out/wikipedia/wiki.sqlite
node tools/ingest-wikipedia.mjs --only=page,redirect     # partial (resumable)
node tools/ingest-wikipedia.mjs --select=out/tmp/candidates.txt   # bounded category probe
node tools/ingest-wikipedia.mjs --stats
```

The seven-GB route is the only one that can lift L1/L2, because WordNet's noun
tree and ConceptNet's 34M edges cannot supply either popularity or the thematic
memberships a player expects. What is on disk now: `page` 22,055,686 rows
(ns 0 + 14), `redirect` 15,638,839 rows, `linktarget` 9,338,277 category titles,
and `categorylinks` 229,420,815 membership rows.

Two facts found in the data rather than assumed:

- `categorylinks` no longer stores category names. It stores `cl_target_id` into
  `linktarget`; a first version resolved those through an in-memory `Map` and
  died at 4 GB, so resolution happens in SQLite now.
- English Wikipedia categories are umbrellas. Naming 56 obvious categories
  returned 2,662 article members and 1,390 subcategory edges — the articles are
  one level down, so a wiki rule needs `depth` ≥ 2 before it can help.

### Rules in the build

25 `wiki` rules at `depth: 2` feed ten categories: plants (Plants, Trees, Herbs,
Flowers), foods (Foods, Breads, Soups, Cheeses, Salads, Sandwiches), vegetables,
desserts (Desserts, Cakes, Cookies), drinks (Drinks, Cocktails), tools, clothing
(Clothing, Headgear, Footwear, Hats), kitchen (Kitchenware), vehicles and space
(Spaceflight, Planets).

Two filters were needed, and both came from the audit rather than from taste:

- **Redirects are kept only when they respell the same words** (`Ice cream` →
  `Ice-cream`). Wikipedia also redirects misspellings and brand names; those
  were 81 of the 138 redirect-only assignments in the first audited sample
  (59% wrong): `Pumkin`, `Dandilions`, `Rooibush`, `EarPods`.
- **Topic subcategories are not traversed.** Categories mix instances with
  topics: `Category:Plants` holds `Plant_physiology`, `Plant_morphology` and
  `Works_about_plants` beside `Ferns`. Those subtrees contributed concepts
  (`Meristem`, `Corymb`, `Gynomonoecious`), so a subcategory whose name matches
  a study/org/person/list pattern is skipped.

Measured on `v1-486b40e536b7`: 11,355 items (from 8,617), 14,449 assignments,
0.20 MB gz, biggest shard 2.0 KB. L2 85.5% → 86.8% (395 → 401 of 462 held-out
probes); L3 0.29% → 0.35%; L1 0.5% → 0.4% because the added items are mostly
single-category and the head is the whole lexicon; L4 90.9% (1,011/1,112).

### Where the remaining recall is lost

Of the 61 held-out probes still missed, 30 are jobs, 16 kitchen and 11 foods,
and that is a source gap rather than a rule gap:

- This repo's WordNet is a stub: `subtree(wn, "plant", 12)` returns 14 lemmas and
  `subtree(wn, "occupation", 10)` returns 8, so no occupation tree exists to walk.
- ConceptNet holds 6 `IsA → occupation` edges in the whole dump, and its
  `AtLocation` edges do not carry the missing kitchen words either.
- `Category:Occupations` is about occupations (`Job_security`, `Occupational_prestige`);
  the actual job names live three levels down, behind a further `--select` pass,
  and the pages under those categories are people, not job titles.
- The next real source is Wikidata: `P31 → Q28640 (profession)` plus `P106`,
  which needs the ingest to finish and a `P106` pass.

### Precision fixes the audit forced

The first audited build scored 87.2%, so the leaks were fixed at their source
and the new build was re-judged:

- **WordNet depth 0 is the hypernym.** `country, nation, land, state` were
  members of countries and `occupation, business, line of work` of jobs. The
  builder now starts at depth 1: a category name is not one of its members.
- **ConceptNet takes single words only**, and never a person: `plates and
  silverware`, `eat meal` and `CapableOf:fly → pilot` were all wrong for a set of
  things. `AtLocation` stays because a room category really is co-occurrence.
- **More topic subcategories are skipped** (`Weapons` under Tools brought
  naginata and kris; `Cabinets_(furniture)`, `Teaware`, `Programming_tools`,
  `Tool-using_animals`, `Containers`).

The remaining errors are spread thin: people in rooms (astronaut in space, nurse
in hospital), brands, recipes in kitchen, and plural/co-occurrence entries in the
curated lists.

### Version

The hash covers the builder's own source and a digest of `cat_members`, so a
filter change or a different `--select` result cannot ship under an old version
id, and `L4` marks an audit of another build UNVERIFIED instead of scoring it.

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
