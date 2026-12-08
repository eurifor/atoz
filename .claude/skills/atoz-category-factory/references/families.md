# Families — the four ways a category can be about something

`lexicon/categories.yaml` puts every category in one of four families. The family
is not bookkeeping: it predicts what a category will be easy at, what it will be
tempted to drift into, and how it should relate to its neighbours.

| family | definition in the file | typical shape | example |
|---|---|---|---|
| `type` | Taxonomic: what kind of thing it is | a class and its members | Animals, Percussion instruments |
| `theme` | Thematic: where it is found, what it is used in | a place or situation and what is in it | Things in a kitchen, Things at the beach |
| `place` | Geographic and cultural | a region and its features | Countries, Capital cities |
| `attribute` | Attribute and role: what it is like or what it does | a quality, job or function | Jobs, Red things |

## `type` — taxonomic

**Good for:** depth. A class has a literature, so the answer sets are deep and
the letters fill themselves. These are the easiest categories to make playable
and the easiest to make too hard.

**Fails by:** drifting technical. Taxonomy is where a thesaurus dumps
`acanthocephalan` next to `ant`. The failure is invisible in the gate — the letter
is playable — but the player cannot answer it. Keep the common word first in
`accepted` (it becomes the nudge), push the deep cuts into `rare`, and prefer a
class whose members a general adult has heard of.

**Narrow packs** live here: Percussion instruments ⊂ Musical instruments,
Mammals ⊂ Animals. Declare the parent.

## `theme` — where it is found, what it is used in

**Good for:** the game's best-loved boards, because the frame is a place everyone
can picture. "Things in a kitchen" needs no specialist knowledge and has obvious
answers at almost every letter.

**Fails by:** losing the frame. A theme category starts as "things in a kitchen"
and ends as "foods, appliances, and also a chef, and also the smell of bread".
The test is whether the subtitle can decide a borderline answer. If the frame is a
room, people who are in the room are usually out (they are not *things in* it),
which is exactly the assignment class the audit keeps finding.

**Narrow packs** also live here: Things you bring to the beach ⊂ Things at the
beach.

## `place` — geographic and cultural

**Good for:** authority. There is no arguing about whether a country is a country.

**Fails by:** collapsing into country lists. Once "Countries" and "Capital
cities" exist, the family is nearly exhausted — every further member is a
subdivision (European countries, Asian countries), and those are near-duplicates
of each other with the same answer shape. The family is structurally small; that
is not a gap to fill.

**Narrow packs:** European countries ⊂ Countries is the classic case, and it is
legitimate only because the parent is declared and the answer set is disjoint from
its siblings.

## `attribute` — role or quality

**Good for:** the most human categories — Jobs, Things that are red, Things that
bite. They cut across type, so they reach words the taxonomic families never get.

**Fails by:** going subjective. "Beautiful things", "Things that are cool" and
"Things that are useful" have no adjudicable boundary. A workable attribute is
observable (a colour, a role, a hazard), not evaluative.

**Narrow packs:** rarely worth it. An attribute subset ("Red fruits") usually
belongs inside the broader attribute board.

## Balance

Count what exists before proposing anything. The file holds 72 records:

```
type      15
theme     32
place      5
attribute 20
```

Measure it in one line rather than trusting this table (it will age):

```bash
python -c "import json,collections;d=json.load(open('lexicon/categories.yaml'));print(collections.Counter(c['family'] for c in d['categories']))"
```

Read the numbers with two caveats. First, `theme` is over-represented because the
shipped prompts are mostly situational; that is fine, but it is why new *type* and
*attribute* categories tend to feel fresher. Second, `place` being small is not a
deficit: the family has a hard ceiling, and padding it produces near-duplicates.

A healthy proposal set for a 20-category request looks roughly like 6 type, 7
theme, 2 place, 5 attribute — proportional to what the game already is, with a
slight lean toward `type` because it has the deepest answer sets. Do not chase
equality across families; chase the shapes the game is short of.

## Parent/child DAGs

`parents` declares that a category is a strict subset of another. Two things
follow:

- **G3 is exempted for declared ancestry.** A narrow pack will always overlap its
  parent; the exemption is what lets the pack exist at all. It does not extend to
  siblings — Percussion instruments and String instruments both overlap each
  other, and neither may claim the other as a parent to hide it.
- **The relation is a claim the reviewer can check.** Every answer in the child
  must be a valid answer to the parent. If one is not, either the parent is wrong
  or the child is not a subset, and the pack needs a different framing.

Depth limits, as a working rule: one level of nesting for a shipped board, two at
most. A chain of three ("Things in a hospital" → "Hospital equipment" → "Surgical
instruments") is three near-identical boards with shrinking answer sets.

## The caveat that matters for G3

`categories.yaml` holds 24 of the 31 shipped prompts. Missing: `sports`,
`screen`, `mythology`, `literature`, `produce`, `subjects`, `tablegames`. An
overlap check that reads only the YAML will report a clean result against those
seven while the new category duplicates them completely. Add the missing records
(or feed the prompt list to the overlap tool) before believing a G3 pass — this is
the single most likely way a duplicate ships.

The same discipline applies to the tool's own report: a clean "worst non-exempt
overlap 0.00" means nothing if the nearest category was never loaded. Read the
`sources` field of `overlap.py --json` and check that the category you expect to
collide with is actually in it; if it is missing, the comparison did not happen
and the verdict is UNVERIFIED, not PASS.
