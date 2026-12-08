---
name: atoz-category-factory
description: Generate, validate and package new playable categories for the solo daily A-Z word game AtoZ, and audit or rebalance the ones already shipping. Use this whenever the user wants to add, create, brainstorm, expand, grow, fill gaps in, rebalance or audit AtoZ categories, category packs, prompts, letter packs or "playable A-Z categories" — including vague asks like "add 20 categories", "what's missing from the ontology", "more food categories", or "are our categories any good?" — even when they do not say the word skill. Do not invent categories from memory alone: this skill runs the measured gates.
---

# AtoZ category factory

The game asks a player for one answer per letter inside a category. A category is
therefore not a topic, it is a **set with a boundary** that must hold a valid
answer in almost every letter and be read the same way by two strangers. That is
why this skill is a factory and not a brainstorm: every candidate is generated,
then measured, then either packaged with evidence or dropped with a reason.

## Definition of done

A category is done when all of this is true:

- it exists as `data/<id>.json` and passes G1–G5 and G8 with the values in
  `gates.json` (never edited during a run);
- it is appended to `lexicon/categories.yaml` with `status: "needs-review"` — the
  builder excludes needs-review from shipped shards, so nothing leaks to players;
- `reports/` holds a review report that quotes every gate's measured value next
  to its threshold, plus the rejected candidates and their reasons;
- G6 is either measured against the lexicon tools or marked UNVERIFIED with the
  reason. Never PASS by assumption.

**This skill never approves a category and never touches the daily schedule.**
`status: needs-review` → `pilot`/`existing` and scheduling are the owner's calls,
because they are the ones who live with a bad category on a Tuesday.

## Pick the mode first

| The request sounds like | Mode | What you produce |
|---|---|---|
| "add 20 categories", "more food/travel packs", a seed list | **EXPAND** | candidates from the seeds/theme, 3× the number asked |
| "fill the gaps", "what's missing", "rebalance" | **FILL GAPS** | diagnostic of the ontology, then candidates aimed at the gaps |
| "audit", "are these any good", "check the existing ones" | **AUDIT** | gate runs on existing categories; no new data files |

Say which mode you picked in one line before doing the work, and say why if the
request is ambiguous. "Fill the gaps in our ontology" is FILL GAPS even though it
sounds like expansion — the deliverable is a diagnosis first.

## The workflow

### 1. Read the ground, then report it

Read `lexicon/categories.yaml`, count categories per family, and read the shipped
prompts in `atoz.html`. Report: categories per family, which categories are
`needs-review` (invisible to players), and the free-skip letters per category.

Two things worth checking every time, because they are the cheapest wins:
the four families should be roughly balanced, and a letter that is a free skip in
many categories is where the game feels thin. Cross-check `atoz.html` against
`categories.yaml`: a prompt that ships without a record, or a record with no
prompt, is a real defect you can report for free.

### 2. Propose 3× what was asked

Generate three candidates per requested category. Each needs title, subtitle,
family, parents, and one line saying why it is playable. Include the ones you
expect to fail — the rejected list is part of the product, and it is what stops
the next run from proposing the same dead end.

When the lexicon exists (`tools/`, `lexicon/`, `out/lexicon/*/items.json`), use it
to find answers and to find classes whose members spread across most letters. It
is a discovery aid, not an oracle: read `references/families.md` for the balance
targets and the parent/child rule.

**Before looking at any lexicon or existing list, write the answers from your own
knowledge of the category.** Then compare. If you write the list after reading
the lexicon you are measuring the lexicon's opinion of itself, and the overlap and
negatives gates stop meaning anything.

### 3. Generate the per-letter data

For every letter A–Z, per the schema in `references/category-schema.md`:

- `accepted`: the answers a reasonable player would give — plurals, alternate
  spellings (colour/color, doughnut/donut), common nicknames. This list is what
  the game actually accepts, so a missing obvious answer is a bug a player will
  report.
- `nudge` (shown as a length pattern), `hint` (a sub-category phrase), `reveal`
  (a full answer, and it must be inside `accepted`).
- `rare`: the deep cuts. They are optional and never gate anything.
- A letter you genuinely cannot fill becomes a **free skip** with a written
  reason, and the letter still exists in the file with an empty `accepted`. A
  free skip never carries an answer: if you can name one, the letter is played
  and shows green, so check the hard letters before you skip them.
- Before declaring a skip, spend the same effort you spent on the easy letters.
  Turn the letter over: an instrument starting with Q (quena), a body part with
  X (xiphoid process), a bird with U (umbrellabird), a hospital item with Y
  (Yankauer). A skip is a claim about the language, and most of them are wrong.

Answers you are not sure about go in the report's **needs-judge** list. An
uncertain answer that gets accepted silently is indistinguishable from a wrong
one, and the owner can settle a needs-judge item in a second.

### 4. Run the gates, fix, rerun

```bash
python .claude/skills/atoz-category-factory/scripts/lint_category.py data/<id>.json
python .claude/skills/atoz-category-factory/scripts/overlap.py data/<id>.json --categories lexicon/categories.yaml
python .claude/skills/atoz-category-factory/scripts/playability.py data/<id>.json
python .claude/skills/atoz-category-factory/scripts/negatives.py data/<id>.json --corpus data
python .claude/skills/atoz-category-factory/scripts/sensitivity_screen.py data/<id>.json
```

Run them from the project root; `--categories` and `--corpus` resolve against the
working directory. Each script takes `--json` when you need the machine shape and
`--help` for its contract. Fix what fails and rerun. A candidate that cannot pass
is **dropped**, not relicensed: never pad a list or relabel a failure to get past
a gate.

### 5. Rank and keep

Score = `playable_letters*2 + total_accepted/10 + stars*3` (from
`playability.py --json`). Higher means more letters felt fair and more depth per
letter. Keep the requested number, and report the score of the ones you cut —
a cut candidate at score 60 is a better future idea than a fresh brainstorm.

### 6. Package

Write survivors to `data/<id>.json`, append records to `lexicon/categories.yaml`
(`status: "needs-review"`, `parents` declared for narrow packs so G3 can tell a
child from a duplicate), and generate the report:

```bash
python .claude/skills/atoz-category-factory/scripts/report.py \
  --candidates data/<id>.json data/<other-id>.json \
  --categories lexicon/categories.yaml --atoz atoz.html \
  --out reports/review-<date>.md
```

Add `--lexicon-results <file>` only when you actually ran the lexicon tools; then
quote their recall and false-accept numbers. Without it, G6 is UNVERIFIED by
design.

### 7. Hand over

Show the scoreboard, the rejected list with reasons, and an explicit
"what I could not verify". Then stop. The owner approves.

## The gates

All numbers live in `gates.json`. Read them from there, never retype them.

| Gate | Measures | Fails when |
|---|---|---|
| G1 | schema and data integrity | missing letter, missing clue, reveal outside accepted, duplicate answer, answer under the wrong letter |
| G2 | letter playability | fewer than 22 playable letters, more than 4 free skips, a free skip holding answers, fewer than 25 answers total |
| G3 | overlap with existing categories | Jaccard > 0.6 against a category it does not declare as parent/child |
| G4 | cross-category negatives | the candidate accepts > 1% of answers drawn from categories outside its declared parent/child tree |
| G5 | sensitivity | slurs, sexual content, hate, self-harm, or a private person in the data |
| G6 | lexicon verification | tools missing → UNVERIFIED, never PASS |
| G7 | difficulty | reported as 1–3 stars from median answers per letter |
| G8 | script self-tests | `python -m unittest discover -s scripts/tests` is not green |

G2 is a floor, not a target: a category with one answer on every letter passes and
still plays badly. That is what G7 and the rubric are for, and why the score
rewards depth.

## Honesty rules

These are the whole value of the skill. A pack that lies about its evidence is
worse than no pack.

- `gates.json` is immutable mid-run. If a threshold looks wrong, stop and show the
  measured data; do not move the line.
- UNVERIFIED is a result. Never print PASS for something that was not measured.
- Never fabricate an answer to reach a count. A thin letter becomes a free skip or
  the candidate dies.
- Never edit a test to make a gate pass. If a test is wrong, say so with evidence.
- Everything you judged yourself rather than measured is labelled as self-judged.

## Files

- `references/category-schema.md` — the three data shapes, plus two complete
  worked categories. Read before writing any letters.
- `references/quality-rubric.md` — what makes a category good, and the rejection
  examples. Read before proposing.
- `references/families.md` — the four families, their failure modes, the balance
  target and the parent/child DAG. Read in FILL GAPS mode.
- `gates.json` — thresholds. Immutable.
- `scripts/` — the seven tools, each with `--help`; `scripts/tests/` is G8.
- `assets/category-template.json`, `assets/review-report-template.md`.
- `evals/evals.json` — the four modes plus a deliberately bad request, with the
  behaviour each should produce.
