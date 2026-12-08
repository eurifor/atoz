---
name: atoz-add-category
description: Add one new category to the AtoZ recognition lexicon, from naming it to a measured build and an audited precision number. Use whenever the user wants to add, create, draft, promote or extend a game category — "add a weapons category", "make a category for things at the beach", "this category accepts too much junk", "we need more answers for foods", "turn these Wikipedia categories into game categories" — or asks whether a category is ready to ship. Also use when an existing category fails recall or precision and its rules need reworking.
---

# Adding a category to the AtoZ lexicon

The lexicon is a versioned set of shards: every item carries provenance, every
build has a hash, and every change is judged by measurement. Adding a category is
one iteration of that loop, not a bulk import. Doing several at once makes a bad
result impossible to attribute; doing one at a time keeps every regression
traceable to the rule that caused it.

## Ground rules

- `node tools/verify.mjs` must still print 18 PASS, and `node tools/verify-lexicon.mjs`
  is the scorer for lexicon goals. A goal is not done because the code looks right.
- Never change thresholds, probe files, or tests to make a number pass. If a
  threshold looks wrong, stop and show the data.
- Never patch lists using the probe set. Probes measure; they do not steer.
- Curated lists in `atoz.html` stay the offline fallback. The lexicon adds to
  them; it never replaces them.

## Step 1 — shape the category

Write down, before touching any file:

| field | meaning | how to choose |
|---|---|---|
| `id` | kebab-case id, stable forever | the thing, not the prompt: `things-at-a-beach` |
| `title` / `subtitle` | what a player reads | the subtitle does the disambiguating ("anything you drink, hot or cold") |
| `family` | `type`, `theme`, `place`, `attribute` | `type` = a kind of thing, `theme` = a place/scene, `attribute` = a property |
| `parents` | broader categories | inheritance is free: a vegetable is a food and a plant |
| `status` | `pilot` while new | `needs-review` never reaches shards |

The subtitle is the contract for every later judgement. "Things you hold to get a
job done" is why a refrigerator is wrong for tools; write that sentence before
you collect members, and quote it when auditing.

## Step 2 — pick sources by their measured failure modes

Each source has a failure you have to design around. These are measured on this
project, not guessed:

| source | gives you | failure you must handle |
|---|---|---|
| curated (`atoz.html`) | the words players already type | hand-written phrases and misspellings slip in ("people enjoying themselves") |
| `wordnet` | deep hyponym trees, free | **depth 0 is the hypernym itself** — `countries` got country, nation, land, state; the builder now skips depth 0 |
| `conceptnet` | relations | `AtLocation` is co-occurrence (cat, kitchen) and the stream contains phrases; only single-word terms and non-job items are taken |
| `wiki` | real article titles with real membership | categories mix instances with topics (`Plant_physiology` beside `Ferns`); redirects include misspellings and brands |
| Wikidata | `instance of` / `subclass of` hierarchy | still being ingested; use `--prefix` to sanity-check before a full pass |

Prefer two narrow sources over one broad one. A rule you cannot explain in one
sentence will produce members you cannot defend.

## Step 3 — probe before writing the rule

Measure the source first; a rule with 40 members is not worth a version bump.

```bash
# Wikipedia: bounded scan of candidate categories -> out/wikipedia/wiki.sqlite
node tools/ingest-wikipedia.mjs --select=out/tmp/candidates.txt
node tools/ingest-wikipedia.mjs --stats
```

Then read counts per category from `cat_members` (a category, its subcategories
and their pages). English Wikipedia categories are umbrellas: naming 56 obvious
ones returned 4,052 rows at depth 1 and ~78,000 at depth 2, so `depth` is part of
the design, not a detail.

For Wikidata, `node tools/ingest-wikidata.mjs --prefix` ingests a slice and
reports edges and labels so you can see the shape before committing an hour.

## Step 4 — write the rule

```json
{ "type": "wiki", "category": "Desserts", "depth": 2 }
{ "type": "wordnet", "root": "vegetable", "depth": 8 }
{ "type": "conceptnet", "relation": "AtLocation", "node": "/c/en/kitchen", "direction": "target" }
```

Keep `status: "pilot"` until the audit is in. Then:

```bash
node tools/build-lexicon.mjs      # prints version, items, assignments, shard sizes
```

Read the membership distribution it prints. If a rule added thousands of
single-category items, it bought size, not coverage — the head is the whole
lexicon, so single-category items dilute L1.

## Step 5 — measure, do not judge by eye

```bash
node tools/verify-lexicon.mjs
```

Report L1/L2/L3/L5 for the new version against the previous one, and say which
goal moved and why. L5 caps size (300 KB per shard, 1.5 MB per daily file), so a
category that adds 12,000 members is a budget decision as much as a coverage one.

## Step 6 — audit precision for the build that ships

`L4` scores `lexicon/audit-reviewed.json` against the current version, and marks
an audit of another build UNVERIFIED — the number must describe what ships.

1. Read `out/lexicon/<version>/audit-sample.json`.
2. Carry forward a verdict only when the same (item, category) pair existed in an
   earlier reviewed build; the assignment did not change, so neither did the
   verdict.
3. Judge every new pair in one pass with the stated rule: *correct = the item
   names, or is a well-known synonym for, a member of the category as a player
   would read it. Generic hypernyms, phrases, verbs, misspellings and mere
   co-occurrence are wrong.*
4. Record `version`, `reviewer`, `rule`, `tuning: none`, and per-row
   `source: "carried" | "judged-<date>"`.

Never re-judge after seeing the threshold; if the sample fails, fix the rule and
rebuild, then judge the new sample — the failing verdicts are the evidence.

## Step 7 — report

```
category  <id> — <title>
rules     <what was added and why it is trustworthy>
build     <version> · <items> items · <assignments> assignments · <shard size>
moved     L1 <before> → <after>, L2 ..., L3 ..., L5 ...
L4        <n>/<total> correct on the new sample (carried <k>)
left      <what is still wrong, by error class, and the next candidate fix>
```

## Troubleshooting

| symptom | likely cause | fix |
|---|---|---|
| the hypernym itself is accepted ("food", "country") | WordNet depth 0, or a curated list entry | skip depth 0; delete the generic entry |
| phrases accepted ("plates and silverware") | ConceptNet sentence stream | single-word filter |
| people accepted ("pilot", "chef") | CapableOf / co-occurrence, or job words | drop items that are jobs for non-job categories |
| concepts accepted ("Meristem", "Corymb") | topic subcategories | extend the topic-subcategory pattern in the builder |
| misspellings accepted ("Pumkin") | Wikipedia redirects | keep a redirect only when it respells the same words |
| same version id, different output | hash does not cover the input | the builder hashes its own source and `cat_members`; keep it that way |
| the scoreboard describes a different build | versions were sorted by name, and content hashes have no order | pick the newest by `manifest.generatedAt`, or pass `--version=` |
| L2 barely moves after a big import | members are too obscure to be probe answers | prefer sources whose titles are names a player would type |

## What to read before you start

- `lexicon/README.md` — build, verify, and the Wikipedia index
- `lexicon/SOURCES.md` — measured dump sizes, licences, what each source cannot do
- `lexicon/categories.yaml` — the rule shapes already in use
- `goals.json` — thresholds (read only; never edit to pass)
