# Sources: the lightest route that works

Measured on 2026-12-05 from this machine, not recalled.

| Source | Current artefact | Size | Licence | Used in the pilot |
|---|---|---|---|---|
| WordNet 3.0 | `node_modules/wordnet-db/dict` (already a devDependency) | 31 MB | WordNet 3.0 licence | **Yes** — hypernym DAG, 7.8k items |
| ConceptNet 5.7.0 assertions | `conceptnet-assertions-5.7.0.csv.gz` from `https://s3.amazonaws.com/conceptnet/downloads/2019/edges/` | 497,963,447 bytes gz, 34,074,917 edges | CC BY-SA 4.0 | **Yes** — 1,223 assignments across 18 thematic/attribute rules |
| Wikipedia SQL dumps | `dumps.wikimedia.org` reachable (HTTP 200) | page + categorylinks + linktarget + page_props are GB-scale each | CC BY-SA 4.0 / GFDL | **No, deliberately** |
| Wikidata truthy | `dumps.wikimedia.org/wikidatawiki/entities/` reachable (HTTP 200) | tens of GB compressed | CC0 | **No, deliberately** |
| Wikimedia pageviews | per-month, per-hour files | GB per file | CC0 (Analytics) | **No** — see "What this costs" |

## Why the pilot is WordNet + ConceptNet + the curated lists

1. The whole pilot had to be reproducible on this laptop in minutes, not hours. WordNet is already installed and ConceptNet 5.7.0 is a single 475 MB file that streams in 70 s.
2. The constraint "ask before any download over 30 GB" rules out the Wikidata truthy dump and any month of pageview files for the pilot, so neither is downloaded.
3. ConceptNet 5.9.0 does not exist at the advertised path (404); 5.7.0 is the current dump. The download is resumable (`curl -C -`) and its SHA-256 is recorded in `data/conceptnet/conceptnet-assertions-5.7.0.csv.gz.sha256` and in the manifest.

## What this costs, measured

- **ConceptNet is sparse for themes.** The whole English dump holds 206 `AtLocation -> /c/en/kitchen` edges, 81 `HasProperty -> red`, and 15 `HasA -> wheel`. That is why the thematic categories in the pilot are thin: the pilot's 18 ConceptNet rules produce 1,223 assignments in total, and 36 drafted categories would add only ~1,500 more.
- **No popularity weights.** Without pageviews, `weight` is a documented proxy: curated answers 1.0, ConceptNet `0.2 + edge weight/10`, WordNet `0.5 − depth·0.03`. L1 therefore ranks by a proxy, not by real pageviews. This is the single largest deviation from the brief and it is why L1 is reported as failing rather than tuned.
- **The item base is 8,617 items.** Reaching "every popular item in ≥5 categories" needs a two-order-of-magnitude larger item set plus a many-hundred-category ontology; WordNet's noun tree plus ConceptNet's English edges cannot reach it.

## The next route, when the pilot is approved

1. Wikipedia `page` + `redirect` + `categorylinks` + `linktarget` + `page_props` (filtered to category namespaces), streamed into SQLite (`node:sqlite`, no extra binary) to build titles, redirect aliases and category roots.
2. Wikidata truthy dump filtered to `instance of`/`subclass of` for the QIDs named in `categories.yaml`, joined through `page_props.wikibase_item`. Both are over the 30 GB line, so they wait for an explicit yes and a `df` check first.
3. One pageview month for weights, joined by page id — or, if that is too heavy, a single hourly file used as a documented popularity sample.
