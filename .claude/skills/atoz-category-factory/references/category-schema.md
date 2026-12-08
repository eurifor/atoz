# Category schema — the three shapes a category has to take

A category exists in three places, and a factory run has to produce all three or
it produces nothing playable. They are not redundant: each is read by a different
consumer, and each carries exactly the fields that consumer needs.

| shape | file | read by | carries |
|---|---|---|---|
| in-game entry | `atoz.html` → `PROMPTS` | the game in the browser | `id, title, subtitle, freeSkipLetters, letters` |
| factory file | `data/<id>.json` | the gates and the reviewer | everything above plus `family, parents, status, freeSkipReasons, rare` |
| ontology record | `lexicon/categories.yaml` | `tools/build-lexicon.mjs` | `id, title, subtitle, family, parents, status, rules[]` |

## Contents
1. The in-game `PROMPTS` entry
2. The factory file `data/<id>.json`
3. The `categories.yaml` record
4. Mapping between the three
5. Worked example A — Dances (thematic)
6. Worked example B — Percussion instruments (taxonomic narrow pack)
7. Traps that cost a rebuild

## 1. The in-game `PROMPTS` entry

```js
{
  id: "animals",
  title: "Animals",
  subtitle: "Any living creature — pets, wildlife, sea life.",
  freeSkipLetters: ["X"],
  letters: {
    A: { accepted: ["ant", "ape", …], nudge: "ant", hint: "a tiny insect", reveal: "ant" },
    …
  }
}
```

Every letter A–Z appears in `letters`. A free-skip letter carries `accepted: []`
and null clues; the game then offers the player a skip instead of asking for an
answer. It never carries an answer: a letter with one is playable, so it is
played and rendered green. G1 fails a skip holding an answer for that reason.

The three clue fields are not interchangeable, and getting them wrong is one of
the two ways a category ships broken:

- **`nudge` must be an accepted answer.** The game renders it as a length
  pattern — the number of letters the answer has — so the player sees blanks, not
  words. A nudge that is not an accepted answer tells the player the wrong length.
- **`hint` is a short sub-category phrase** ("a ball sport", "an orange
  vegetable"). It may not name the answer; its job is to narrow the space.
- **`reveal` must be an accepted answer** and is shown when the player gives up.
  It is also what the game counts as the canonical answer for that cell.

`atoz.html` defines a helper for exactly these constraints:

```js
const entry = (accepted, hint, rare) => ({
  accepted,
  nudge: accepted[0],
  hint,
  reveal: accepted[0],
  ...(rare && rare.length ? { rare } : {})
});
```

`entry()` makes nudge and reveal equal to `accepted[0]`. That is not a shortcut
for its own sake — it makes the two invariants true by construction, which is why
the large prompt sets use it. The consequence for authoring: **`accepted[0]` is
what the player is nudged with and shown at the end**, so the first answer must be
the most obvious, most-canonical member of the category, not the cleverest one.
Order the rest after it.

`rare` is an optional array of deep-cut answers. It marks answers that are real
members but that a general player will not reach for (`agama` under Animals). It
is metadata for scoring and for the reviewer; it is not a separate acceptance
list, so every entry in `rare` also appears in `accepted`.

## 2. The factory file `data/<id>.json`

The factory writes a richer file because the gates need to know things the game
does not care about:

```json
{
  "id": "dances",
  "title": "Dances",
  "subtitle": "Named social, folk and stage dances.",
  "family": "theme",
  "parents": [],
  "status": "needs-review",
  "freeSkipLetters": ["X", "Y"],
  "freeSkipReasons": { "X": "no established dance name begins with X", "Y": "…" },
  "letters": { "A": { "accepted": [], "nudge": "", "hint": "", "reveal": "", "rare": [] } }
}
```

- `family` and `parents` are what the overlap gate and the balance report read.
- `status` is always `needs-review` when the factory writes it. See §3.
- `freeSkipReasons` is required by G1 for every free-skip letter. A skip is a
  claim about the world ("nothing starts with X"), and an unexamined claim is how
  a category quietly loses a letter that had three easy answers. A letter may
  carry the same justification inline as `"freeSkipReason"` instead; the linter
  accepts either, and the inline form is better when the reason is specific to
  one letter.
- `rare` is optional per letter.

## 3. The `categories.yaml` record

`lexicon/categories.yaml` is a JSON document (YAML's JSON subset, so it parses
with `JSON.parse`). Each record is:

```json
{
  "id": "instruments",
  "title": "Musical instruments",
  "subtitle": "Orchestral, folk, electric and homemade instruments.",
  "family": "type",
  "parents": [],
  "status": "pilot",
  "rules": [{ "type": "curated", "prompt": "instruments" }, { "type": "wordnet", "root": "instrument", "depth": 6 }]
}
```

`status` has three values and they are not decorative:

- `existing` — a category that ships in `atoz.html`; the builder fills it in.
- `pilot` — hand-checked, included in the lexicon build.
- `needs-review` — drafted. **Kept out of the shipped shards until the owner
  approves it.** This is the factory's only safe landing spot: the work is
  visible, reviewable and buildable with `--include-draft`, and it cannot reach a
  player's daily game on its own.

`rules` is how items enter a category in the lexicon. A factory category that is
new vocabulary usually needs only `{"type":"curated","prompt":"<id>"}` — the
curated answers are the word list the game already trusts. Rules may also be
`wordnet` (a root plus depth) or `wiki` (a Wikipedia category plus depth); those
are for classes, not for named sets of things.

**Before an overlap run:** the game ships 31 prompts but this file has records for
24. `sports`, `screen`, `mythology`, `literature`, `produce`, `subjects` and
`tablegames` are missing, so a G3 check against this file alone cannot see them —
and that is where a new category is most likely to collide. See the end of
`families.md` for what to do about it.

## 4. Mapping between the three

| factory field | in-game entry | yaml record | notes |
|---|---|---|---|
| `id` | `id` | `id` | kebab-case, stable, never reused |
| `title` | `title` | `title` | short, house style |
| `subtitle` | `subtitle` | `subtitle` | one sentence, fixes scope |
| `family` | — | `family` | `type｜theme｜place｜attribute` |
| `parents` | — | `parents` | declared ancestry, exempts G3 |
| `status` | — | `status` | factory always writes `needs-review` |
| `freeSkipLetters` | `freeSkipLetters` | — | drives skips in the game |
| `freeSkipReasons` | — | — | review evidence only |
| `letters[L].accepted` | `accepted` | — | becomes curated answers |
| `letters[L].nudge` | `nudge` | — | must be in `accepted` |
| `letters[L].hint` | `hint` | — | sub-category phrase |
| `letters[L].reveal` | `reveal` | — | must be in `accepted` |
| `letters[L].rare` | `rare` | — | subset of `accepted` |

## 5. Worked example A — Dances (thematic)

Two free skips, 24 playable letters, every clue present. This is what a
`data/dances.json` looks like when it is ready for the gates.

```json
{
  "id": "dances",
  "title": "Dances",
  "subtitle": "Named social, folk and stage dances.",
  "family": "theme",
  "parents": [],
  "status": "needs-review",
  "freeSkipLetters": ["X", "Y"],
  "freeSkipReasons": {
    "X": "no dance name in common English begins with X",
    "Y": "no dance name in common English begins with Y"
  },
  "letters": {
    "A": { "accepted": ["allemande", "apache", "argentine tango"], "nudge": "allemande", "hint": "a Renaissance court dance", "reveal": "allemande" },
    "B": { "accepted": ["ballet", "bachata", "bolero", "breakdance", "bhangra"], "nudge": "ballet", "hint": "a stage dance on pointe", "reveal": "ballet" },
    "C": { "accepted": ["cha-cha", "can-can", "cumbia", "conga", "cotillion"], "nudge": "cha-cha", "hint": "a Latin ballroom dance", "reveal": "cha-cha" },
    "D": { "accepted": ["disco", "dabke", "do-si-do"], "nudge": "disco", "hint": "a 1970s floor dance", "reveal": "disco" },
    "E": { "accepted": ["electric slide", "ecossaise", "eightsome reel"], "nudge": "electric slide", "hint": "a line dance at weddings", "reveal": "electric slide" },
    "F": { "accepted": ["foxtrot", "flamenco", "fandango"], "nudge": "foxtrot", "hint": "a smooth ballroom dance", "reveal": "foxtrot" },
    "G": { "accepted": ["gavotte", "galliard", "gumboot", "go-go"], "nudge": "gavotte", "hint": "a French court dance", "reveal": "gavotte" },
    "H": { "accepted": ["hip-hop", "hora", "hula", "hornpipe"], "nudge": "hip-hop", "hint": "a street dance style", "reveal": "hip-hop" },
    "I": { "accepted": ["irish dance", "irish step"], "nudge": "irish dance", "hint": "a step dance from Ireland", "reveal": "irish dance" },
    "J": { "accepted": ["jive", "jitterbug", "jig", "jazz"], "nudge": "jive", "hint": "a fast swing dance", "reveal": "jive" },
    "K": { "accepted": ["kathak", "krump", "kizomba", "kolo"], "nudge": "kathak", "hint": "a classical Indian dance", "reveal": "kathak" },
    "L": { "accepted": ["limbo", "line dance", "lambada", "lindy hop"], "nudge": "limbo", "hint": "you bend under a bar", "reveal": "limbo" },
    "M": { "accepted": ["mambo", "minuet", "merengue", "macarena", "moonwalk"], "nudge": "mambo", "hint": "a Cuban ballroom dance", "reveal": "mambo" },
    "N": { "accepted": ["northern soul", "nightclub two-step"], "nudge": "northern soul", "hint": "a 1970s club scene dance", "reveal": "northern soul" },
    "O": { "accepted": ["one-step", "oberek"], "nudge": "one-step", "hint": "a simple ballroom walk", "reveal": "one-step" },
    "P": { "accepted": ["polka", "paso doble", "pogo", "pavan"], "nudge": "polka", "hint": "a fast Czech couple dance", "reveal": "polka" },
    "Q": { "accepted": ["quadrille", "quickstep"], "nudge": "quadrille", "hint": "a square dance for four couples", "reveal": "quadrille" },
    "R": { "accepted": ["rumba", "reel", "rock and roll", "robot"], "nudge": "rumba", "hint": "a slow Cuban dance", "reveal": "rumba" },
    "S": { "accepted": ["salsa", "samba", "swing", "square dance", "schottische"], "nudge": "salsa", "hint": "a partnered Latin dance", "reveal": "salsa" },
    "T": { "accepted": ["tango", "twist", "tarantella", "two-step"], "nudge": "tango", "hint": "an Argentine couple dance", "reveal": "tango", "rare": ["tarantella"] },
    "U": { "accepted": ["uprock", "ukrainian hopak"], "nudge": "uprock", "hint": "a breaking battle dance", "reveal": "uprock" },
    "V": { "accepted": ["viennese waltz", "veleta"], "nudge": "viennese waltz", "hint": "a fast waltz", "reveal": "viennese waltz" },
    "W": { "accepted": ["waltz", "waacking", "west coast swing"], "nudge": "waltz", "hint": "a turning ballroom dance", "reveal": "waltz" },
    "X": { "accepted": [], "nudge": null, "hint": null, "reveal": null },
    "Y": { "accepted": [], "nudge": null, "hint": null, "reveal": null },
    "Z": { "accepted": ["zouk", "zumba", "zapateado"], "nudge": "zouk", "hint": "a Brazilian partner dance", "reveal": "zouk" }
  }
}
```

## 6. Worked example B — Percussion instruments (taxonomic narrow pack)

A narrow pack earns its place by being a strict subset of a broad one with a
clearer boundary. `parents: ["instruments"]` declares that, which is what makes
the overlap with `instruments` a fact about the design rather than an accident —
and what exempts it from G3.

```json
{
  "id": "percussion",
  "title": "Percussion instruments",
  "subtitle": "Anything you hit, shake or scrape to make a sound.",
  "family": "type",
  "parents": ["instruments"],
  "status": "needs-review",
  "freeSkipLetters": ["Q"],
  "freeSkipReasons": { "Q": "no percussion instrument in common English begins with Q" },
  "letters": {
    "A": { "accepted": ["agogo", "ashiko", "anvil"], "nudge": "agogo", "hint": "a pair of tuned bells", "reveal": "agogo" },
    "B": { "accepted": ["bongo", "bodhran", "bass drum", "balafon", "bell"], "nudge": "bongo", "hint": "a pair of hand drums", "reveal": "bongo" },
    "C": { "accepted": ["conga", "cymbal", "castanet", "cowbell", "celesta", "chime"], "nudge": "conga", "hint": "a tall hand drum", "reveal": "conga" },
    "D": { "accepted": ["drum", "djembe", "darbuka", "doumbek"], "nudge": "drum", "hint": "you hit it with sticks", "reveal": "drum" },
    "E": { "accepted": ["egg shaker", "electronic drum"], "nudge": "egg shaker", "hint": "a small shaken percussion", "reveal": "egg shaker" },
    "F": { "accepted": ["frame drum", "flexatone", "finger cymbal"], "nudge": "frame drum", "hint": "a shallow hand drum", "reveal": "frame drum" },
    "G": { "accepted": ["gong", "glockenspiel", "guiro", "gong chime"], "nudge": "gong", "hint": "a large struck metal disc", "reveal": "gong" },
    "H": { "accepted": ["hand drum", "hammered dulcimer", "hi-hat"], "nudge": "hand drum", "hint": "played with the palms", "reveal": "hand drum" },
    "I": { "accepted": ["igba", "idiophone", "iron bell"], "nudge": "igba", "hint": "a Nigerian hand drum", "reveal": "igba" },
    "J": { "accepted": ["jawbone", "jingle bells", "janggu"], "nudge": "jawbone", "hint": "a rattling animal jaw", "reveal": "jawbone" },
    "K": { "accepted": ["kettle drum", "kalimba", "kakko"], "nudge": "kettle drum", "hint": "a tuned orchestral drum", "reveal": "kettle drum" },
    "L": { "accepted": ["lithophone", "log drum", "lamellophone"], "nudge": "lithophone", "hint": "stones struck like a xylophone", "reveal": "lithophone" },
    "M": { "accepted": ["marimba", "maracas", "mbira", "metallophone"], "nudge": "marimba", "hint": "a wooden xylophone", "reveal": "marimba" },
    "N": { "accepted": ["naker", "nagara"], "nudge": "naker", "hint": "a medieval kettledrum", "reveal": "naker" },
    "O": { "accepted": ["octoban", "ocean drum", "o-daiko"], "nudge": "octoban", "hint": "a tuned tube drum", "reveal": "octoban" },
    "P": { "accepted": ["pandeiro", "pakhavaj"], "nudge": "pandeiro", "hint": "a Brazilian tambourine", "reveal": "pandeiro" },
    "Q": { "accepted": [], "nudge": null, "hint": null, "reveal": null },
    "R": { "accepted": ["rainstick", "rattle", "riq", "rototom"], "nudge": "rainstick", "hint": "it sounds like falling rain", "reveal": "rainstick" },
    "S": { "accepted": ["snare drum", "steel drum", "shaker", "shekere", "spoons", "surdo"], "nudge": "snare drum", "hint": "the marching-band drum", "reveal": "snare drum" },
    "T": { "accepted": ["tambourine", "timpani", "tabla", "triangle", "tom-tom"], "nudge": "tambourine", "hint": "a ring of jingles", "reveal": "tambourine" },
    "U": { "accepted": ["udu", "udu drum"], "nudge": "udu", "hint": "a clay pot drum", "reveal": "udu" },
    "V": { "accepted": ["vibraphone", "vibraslap"], "nudge": "vibraphone", "hint": "a metal xylophone with motors", "reveal": "vibraphone" },
    "W": { "accepted": ["woodblock", "washboard", "whip"], "nudge": "woodblock", "hint": "a hollow wooden block", "reveal": "woodblock" },
    "X": { "accepted": ["xylophone", "xylorimba"], "nudge": "xylophone", "hint": "wooden bars with mallets", "reveal": "xylophone" },
    "Y": { "accepted": ["yangqin", "yunluo", "yu"], "nudge": "yangqin", "hint": "a hammered Chinese dulcimer", "reveal": "yangqin" },
    "Z": { "accepted": ["zill", "zabumba"], "nudge": "zill", "hint": "finger cymbals", "reveal": "zill" }
  }
}
```

Both examples pass G1 and G2 as written: 24 and 25 playable letters, two and one
free skips, every reveal inside its accepted list.

## 7. Traps that cost a rebuild

- **Order matters.** `entry()` takes `accepted[0]` as nudge and reveal; putting
  the clever answer first nudges with a word most players cannot guess.
- **Punctuation is normalized away.** `cha-cha` and `cha cha` are one answer to
  the matcher, so listing both is a duplicate. `colour` and `color` are two keys
  and both belong; the duplicate check is about the same word twice, not about
  two spellings of one thing.
- **A free-skip is a claim** — write the reason down so a reviewer can check it.
- **`id` is permanent.** It is the shard folder, the curated prompt id and every
  dashboard key. Rename the title freely; never rename the id.
