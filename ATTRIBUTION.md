# Attribution and licensing for the AtoZ lexicon

Scope: the sharded recognition lexicon built from public datasets for AtoZ, and
the derived files it ships (`out/lexicon/<version>/…`). This file records what
each source's own terms page said, what notice it asks for, and the questions a
human should answer before publishing. It is not legal advice, and it draws no
conclusions about what is legally required.

Everything in the table and in the per-source sections was read from the URL in
the last column on **5 December 2026**, except the WordNet licence body, which
was read from the copy of `LICENSE` shipped inside WordNet 3.0 (see that
section for why). Facts I could not confirm are listed at the end.

## Sources

| # | Source | Version / dump date | Licence | Required notice | Terms page read |
|---|--------|--------------------|---------|-----------------|-----------------|
| 1 | Wikipedia (SQL dumps: page, redirect, categorylinks, page_props) | Not pinned here; the build records the dump date in the lexicon manifest | Text: GFDL **and** CC BY-SA 4.0; some text CC BY-SA only | Credit the authors via a URL/hyperlink to the page(s) reused (or a stable copy, or an author list); indicate modifications; state the licence with a link to it | <https://dumps.wikimedia.org/legal.html> · <https://foundation.wikimedia.org/wiki/Policy:Terms_of_Use> (§7) |
| 2 | Wikidata (entities: `instance of`, `subclass of`, labels/aliases) | Not pinned here; recorded in the manifest | CC0 1.0 for the main, Property, Lexeme and EntitySchema namespaces | None required by CC0; recorded here anyway | <https://www.wikidata.org/wiki/Wikidata:Licensing> · <https://dumps.wikimedia.org/legal.html> |
| 3 | Wikimedia pageview aggregates (`/other/pageviews/`, `/other/pageview_complete/`) | Not pinned here; recorded in the manifest | CC0 1.0 (stated on both readme pages) | None required by CC0 | <https://dumps.wikimedia.org/other/pageviews/readme.html> · <https://dumps.wikimedia.org/other/pageview_complete/readme.html> |
| 4 | WordNet 3.0 (Princeton) | 3.0, 2006 | WordNet licence (Princeton) — permissive, not share-alike | The copyright notice and the disclaimer must appear on **all** copies, including modifications; Princeton's name may not be used in advertising or publicity | <https://wordnet.princeton.edu/license-and-commercial-use> · <https://wordnet.princeton.edu/documentation/wnlicens7wn> |
| 5 | ConceptNet (assertions) | **5.7.0**, dump dated 2019-01 (the "5.9" release could not be found; see below) | CC BY-SA 4.0 | The attribution paragraph ConceptNet publishes (reproduced below) | <https://conceptnet.io/> · <https://github.com/commonsense/conceptnet5/wiki/Downloads> |

## 1. Wikipedia (SQL dumps)

`dumps.wikimedia.org/legal.html` states: "all original textual content is
licensed under the GNU Free Documentation License (GFDL) and the Creative
Commons Attribution-Share-Alike 4.0 License", with "some text … available only
under the Creative Commons license".

The Terms of Use, §7 ("Licensing of Content"), describe reuse: attribution may be
given "through hyperlink (where possible) or URL to the page or pages that you
are reusing", or to a stable copy, or "through a list of all authors"; and
reuse of modified text means agreeing "to clearly indicate that the original work
has been modified" and to license the modified or added content "under CC BY-SA
4.0 or later", including "a licensing notice stating which license the work is
released under, along with either a hyperlink or URL to the text of the license
or a copy of the license itself".

Attribution line to reproduce (one per shard's `CREDITS` or one in the game's
credits, plus the source article list next to the shard):

> Category membership and titles derived from Wikipedia
> (<https://en.wikipedia.org/>), © Wikipedia contributors, available under
> CC BY-SA 4.0 (<https://creativecommons.org/licenses/by-sa/4.0/>). Data was
> modified: article titles and category memberships were normalised, filtered
> and re-indexed by category.

## 2. Wikidata

`Wikidata:Licensing` states: "All structured data (i.e. the main, Property,
Lexeme, and EntitySchema namespaces) is released into the public domain under
Creative Commons Zero", and the dumps legal page says the same. Text in other
namespaces is CC BY-SA 4.0 — the lexicon only reads structured statements.

CC0 asks for no attribution. Reproduce this anyway:

> Type information derived from Wikidata (<https://www.wikidata.org/>),
> dedicated to the public domain under CC0 1.0
> (<https://creativecommons.org/publicdomain/zero/1.0/>).

## 3. Wikimedia pageview aggregates

The directory indexes (`/other/pageviews/`, `/other/pageview_complete/`) do not
state a licence themselves. Both `readme.html` files do, in identical wording:
"**All Analytics datasets are available under the Creative Commons CC0
dedication**", and `legal.html` says analytics datasets are CC0 "unless
otherwise specified".

CC0 asks for no attribution. If a credit line is wanted anyway:

> Popularity weights derived from Wikimedia pageview aggregates
> (<https://dumps.wikimedia.org/other/pageviews/>), released under CC0 1.0
> (<https://creativecommons.org/publicdomain/zero/1.0/>).

## 4. WordNet 3.0 (Princeton)

The Princeton page *License and Commercial Use of WordNet* says WordNet "is
unencumbered, and may be used in commercial applications in accordance with the
following license agreement", and that the licence "is available as the file
LICENSE in any downloaded version of WordNet"; it links the WordNet 3.0 licence
as a download. The page body served on 5 Dec 2026 did not inline the licence
text, and the `wnlicens(7WN)` man page only names the entry. The wording below is
therefore taken from the `LICENSE` file shipped with WordNet 3.0 in
`wordnet-db@3.1.14` (`node_modules/wordnet-db/LICENSE`), which is the copy this
project actually reads.

The permission is granted "provided that you agree to comply with the following
copyright notice and statements, including the disclaimer, and that the same
appear on ALL copies of the software, database and documentation, including
modifications that you make for internal use or for distribution." Required
notice, verbatim:

> WordNet 3.0 Copyright 2006 by Princeton University. All rights reserved.
>
> THIS SOFTWARE AND DATABASE IS PROVIDED "AS IS" AND PRINCETON UNIVERSITY MAKES
> NO REPRESENTATIONS OR WARRANTIES, EXPRESS OR IMPLIED. BY WAY OF EXAMPLE, BUT
> NOT LIMITATION, PRINCETON UNIVERSITY MAKES NO REPRESENTATIONS OR WARRANTIES OF
> MERCHANTABILITY OR FITNESS FOR ANY PARTICULAR PURPOSE OR THAT THE USE OF THE
> LICENSED SOFTWARE, DATABASE OR DOCUMENTATION WILL NOT INFRINGE ANY THIRD PARTY
> PATENTS, COPYRIGHTS, TRADEMARKS OR OTHER RIGHTS.
>
> The name of Princeton University or Princeton may not be used in advertising
> or publicity pertaining to distribution of the software and/or database. Title
> to copyright in this software, database and any associated documentation shall
> at all times remain with Princeton University and LICENSEE agrees to preserve
> same.

The licence grants permission "to use, copy, modify and distribute this software
and database and its documentation for any purpose and without fee or royalty",
so redistributing a derived word list is within the grant, subject to the notice
and disclaimer above. It is not a share-alike licence.

## 5. ConceptNet

`conceptnet.io` states: "ConceptNet 5 is licensed under a Creative Commons
Attribution-ShareAlike 4.0 International License", and the page's own API example
carries `"license": "cc:by/4.0"`. The Downloads wiki lists **5.7.0** as the
current assertion dump (`conceptnet-assertions-5.7.0.csv.gz`, 2019). The 5.9.0
and 5.8.0 filenames return HTTP 404 at the same path; only 5.7.0 responds. No
5.9 dump was found, so the lexicon should pin 5.7.0 unless the owner finds a
newer source elsewhere.

Attribution text ConceptNet asks for, verbatim:

> This work includes data from ConceptNet 5, which was compiled by the
> Commonsense Computing Initiative. ConceptNet 5 is freely available under
> the Creative Commons Attribution-ShareAlike license (CC BY SA 4.0) from
> <https://conceptnet.io>. The included data was created by contributors to
> Commonsense Computing projects, contributors to Wikimedia projects, Games with
> a Purpose, Princeton University's WordNet, DBPedia, OpenCyc, and Umbel.

Citation it asks for: Robyn Speer, Joshua Chin, and Catherine Havasi. 2017.
"ConceptNet 5.5: An Open Multilingual Graph of General Knowledge." AAAI 31.

## Flags for review

Plain-language questions, no conclusions and no legal advice. Each is a place
where an obligation may or may not attach to the derived lexicon.

1. **Wikipedia category membership and share-alike.** Each shard is an
   (category → items) index derived from Wikipedia categories and titles. Terms
   of Use §7.8 says modifications of reused text are licensed "under CC BY-SA
   4.0 or later". Does that reach a re-indexed list of item names, or is the
   list a collection of facts rather than reused text? If it does reach it,
   would the shards (or the whole lexicon) have to carry CC BY-SA 4.0 — and is
   that acceptable for files shipped inside the game?
2. **Attribution mechanics at scale.** The ToU accepts a URL to the reused
   page(s), a stable copy, or an author list. For tens of thousands of items,
   which of those is practical: a per-shard `CREDITS` file listing source article
   URLs, a credits screen in the game, or both? Does the game itself need to
   surface it, or is a file shipped next to the lexicon enough?
3. **ConceptNet share-alike.** ConceptNet is CC BY-SA 4.0. Does mixing its
   IsA/AtLocation/UsedFor edges into the same shards as Wikipedia and Wikidata
   pull those shards under CC BY-SA 4.0? And must ConceptNet's requested
   paragraph — which names Wiktionary, DBPedia, OpenCyc and WordNet as upstream
   contributors — appear verbatim in the shipped product, or only in this file?
4. **WordNet "all copies".** The licence requires the notice and disclaimer to
   "appear on ALL copies … including modifications". Does that mean every
   generated shard, or is one ATTRIBUTION.md shipped with the lexicon a copy that
   satisfies it? Separately, the licence forbids using Princeton's name "in
   advertising or publicity pertaining to distribution" — does a credits line
   such as "Powered by WordNet" count as publicity? (WordNet is not share-alike,
   so this is a notice question, not a licensing one.)
5. **GFDL versus CC BY-SA.** Wikipedia text is dual-licensed (GFDL and CC BY-SA
   4.0), and the ToU says reusers "may comply with either license or both". Is
   relying on CC BY-SA 4.0 alone acceptable for this derived data, and does any
   GFDL-only text need excluding?
6. **Mixed-licence shards.** A single shard may combine Wikipedia (CC BY-SA),
   ConceptNet (CC BY-SA), WordNet (WordNet licence) and Wikidata (CC0)
   assignments. Which licence governs the shard as a whole, and should the
   manifest record a per-assignment licence so the mix stays visible?
7. **CC0 sources.** Wikidata and the pageview aggregates require no attribution.
   Do you still want them named in the credits for honesty, knowing nothing
   obliges it? This one is a product decision, not an obligation I found.
8. **Popularity ordering.** If items are ranked by pageview weight, the ranking
   is derived from a CC0 dataset. No notice is required; is a source line in the
   manifest enough for you?

## What was verified, and what was not

Verified on live pages on 5 December 2026:

- Wikimedia dump text licensing (GFDL + CC BY-SA 4.0), the Wikidata CC0
  exception, the analytics-datasets CC0 statement, and the ToU §7 attribution
  and modification wording — `dumps.wikimedia.org/legal.html` and
  `foundation.wikimedia.org/wiki/Policy:Terms_of_Use`.
- Wikidata CC0 for structured data — `Wikidata:Licensing` and the dumps legal
  page agree.
- CC0 for both pageview datasets — the two `readme.html` pages, in identical
  wording. The directory index pages state no licence on their own.
- ConceptNet's CC BY-SA 4.0 licence and its requested attribution paragraph —
  `conceptnet.io`.
- That `conceptnet-assertions-5.7.0.csv.gz` exists (HTTP 206 on a range request)
  while 5.8.0 and 5.9.0 return 404 at the same path, and that the Downloads wiki
  names 5.7.0 as current.

Could not confirm:

- **ConceptNet 5.9.** It is named in the brief but does not exist at the
  advertised S3 path, and the Downloads wiki lists 5.7.0. Either the brief is
  wrong or the dump lives somewhere else; the version must be pinned from a
  source that actually resolves.
- **The WordNet licence body on Princeton's website.** The pages I read link the
  licence and name it, but do not inline the text; the wording above comes from
  the `LICENSE` file shipped with WordNet 3.0 in `wordnet-db@3.1.14`.
- **Dump dates for this lexicon.** No version is pinned yet, so the actual
  Wikipedia/Wikidata/pageview dump dates cannot be recorded here; they belong in
  the generated manifest.
- **Trademark terms** (Wikimedia ToU §6) were not read in detail and are not
  addressed above.
