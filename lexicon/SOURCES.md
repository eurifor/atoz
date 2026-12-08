# Sources: the lightest route that works

Measured on 2026-12-05 from this machine, not recalled.

| Source | Current artefact | Size | Licence | Used in the pilot |
|---|---|---|---|---|
| WordNet 3.0 | `node_modules/wordnet-db/dict` (already a devDependency) | 31 MB | WordNet 3.0 licence | **Yes** — hypernym DAG, 7.8k items |
| ConceptNet 5.7.0 assertions | `conceptnet-assertions-5.7.0.csv.gz` from `https://s3.amazonaws.com/conceptnet/downloads/2019/edges/` | 497,963,447 bytes gz, 34,074,917 edges | CC BY-SA 4.0 | **Yes** — 1,223 assignments across 18 thematic/attribute rules |
| Wikipedia SQL dumps | `data/wikipedia/enwiki-latest-{page,redirect,categorylinks,linktarget,page_props}.sql.gz` | 7,177,451,454 B gz total (page 2,451,054,574 · categorylinks 2,588,190,002 · linktarget 1,461,279,622 · page_props 488,202,325 · redirect 188,724,931) | CC BY-SA 4.0 / GFDL | **Yes** — index in `out/wikipedia/wiki.sqlite` |
| Wikidata truthy | `wikidatawiki/entities/latest-truthy.nt.bz2` (measured 2026-12-05) | **43,814,898,953 B (43.8 GB) gz** — over the 30 GB line, not downloaded | CC0 | **No** — waits for an explicit yes |
| Wikimedia pageviews | per-month, per-hour files | GB per file | CC0 (Analytics) | **No** — see "What this costs" |

## Why the pilot is WordNet + ConceptNet + the curated lists

1. The whole pilot had to be reproducible on this laptop in minutes, not hours. WordNet is already installed and ConceptNet 5.7.0 is a single 475 MB file that streams in 70 s.
2. The constraint "ask before any download over 30 GB" rules out the Wikidata truthy dump and any month of pageview files for the pilot, so neither is downloaded.
3. ConceptNet 5.9.0 does not exist at the advertised path (404); 5.7.0 is the current dump. The download is resumable (`curl -C -`) and its SHA-256 is recorded in `data/conceptnet/conceptnet-assertions-5.7.0.csv.gz.sha256` and in the manifest.

## What this costs, measured

- **ConceptNet is sparse for themes.** The whole English dump holds 206 `AtLocation -> /c/en/kitchen` edges, 81 `HasProperty -> red`, and 15 `HasA -> wheel`. That is why the thematic categories in the pilot are thin: the pilot's 18 ConceptNet rules produce 1,223 assignments in total, and 36 drafted categories would add only ~1,500 more.
- **No popularity weights.** Without pageviews, `weight` is a documented proxy: curated answers 1.0, ConceptNet `0.2 + edge weight/10`, WordNet `0.5 − depth·0.03`. L1 therefore ranks by a proxy, not by real pageviews. This is the single largest deviation from the brief and it is why L1 is reported as failing rather than tuned.
- **The item base is 8,617 items.** Reaching "every popular item in ≥5 categories" needs a two-order-of-magnitude larger item set plus a many-hundred-category ontology; WordNet's noun tree plus ConceptNet's English edges cannot reach it.

## The Wikipedia route: measured, on disk

The five files total **7.18 GB** — individually under the 30 GB line, so they were
downloaded without asking. `df` before the download: 665 GB free.

```bash
node tools/ingest-wikipedia.mjs          # data/wikipedia/*.sql.gz -> out/wikipedia/wiki.sqlite
node tools/ingest-wikipedia.mjs --stats
```

Streamed, never loaded whole. Two schema facts found in the dumps rather than
assumed:

1. `page` holds 66,608,357 rows; only namespaces 0 (articles) and 14 (categories)
   are kept — 22,055,686 rows — in 601 s.
2. This wiki's `categorylinks` **no longer stores `cl_to`**. It stores
   `cl_target_id`, a foreign key into `linktarget`. Category titles therefore have
   to be resolved through `linktarget` (`lt_namespace = 14`, ~2M rows held in
   memory as an id → title map). `linktarget` was downloaded for this reason.

Column order is read from each dump's own `CREATE TABLE`, and the ingest throws
rather than write rows if a column it needs is missing.

### Measured result: Wikipedia categories are umbrellas

A bounded probe of 83 candidate category titles (`out/tmp/candidates.txt`) found
56 of them and produced, in one full scan of all 229,420,815 membership rows:

| | rows |
|---|---|
| named categories that returned any row | 54 of 56 |
| direct article members | 2,662 |
| subcategory edges | 1,390 |
| total | 4,052 |

That is the whole yield from naming 56 obvious categories (Desserts, Tools,
Furniture, Birds, Plants, …). The reason is structural: English Wikipedia files
the actual articles one level down (`Category:Birds` holds `Category:Birds by
country`, `Category:Bird families`, …), so a rule with `depth: 0` reaches almost
nothing, and a useful rule needs the subcategory graph traversed.

Two consequences, both measured rather than assumed:

1. **Depth is not optional.** Rules need `depth` ≥ 2 and the builder's BFS needs
the grandchildren edges, which means a second `--select` pass seeded with the
1,390 subcategory names found in the first.
2. **Indexing every membership row is the wrong shape.** `CREATE INDEX` on
   229M `categorylinks` rows ran >15 min without completing; the bounded
   `--select` scan over the same rows takes ~14 min and produces a table of a
   few thousand rows. The route keeps the bounded table.

## Wikidata truthy: downloaded and ingesting

`latest-truthy.nt.bz2` is **43,814,898,953 B (43.8 GB)**, approved by the user
and downloaded byte-exact to `data/wikidata/`; `SHA256SUMS` records
`ca7a225c…f4f8c0`. Disk after the download: 611 GB free.
`tools/ingest-wikidata.mjs` streams it through `bzcat` into
`wd_edge(child, parent, prop)` and `wd_label(qid, label)` at roughly 20M lines
per minute, so one full pass is about an hour. It adds the `instance of` /
`subclass of` joins and the type hierarchy that thematic categories cannot
supply.

What the Wikipedia pass also showed: categories mix instances with topics, so
membership alone is not a membership test. `Category:Plants` files
`Plant_physiology` and `Works_about_plants` next to `Ferns`, and the articles
under those subtrees are concepts, not plants. The builder therefore skips
subcategories whose names match a study/org/person/list pattern, and keeps a
redirect only when it respells the same words as its target.

Pageviews are still not downloaded either: one month of per-hour files is many
GB and no single file is a usable sample. `weight` remains the documented proxy.
