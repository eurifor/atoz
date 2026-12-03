---
name: ai-judged-entries
description: Add or extend accepted answers in AtoZ using AI judgement (TypeSafe Jev). Use when asked to add words, aliases or new entries to a category, to turn disputed answers into accepted ones, or to automate list upkeep with an AI judge. Runs tools/judge-entries.mjs, applies only confident verdicts, and verifies the file before writing.
---

# AI-judged entries

AtoZ validates answers against hand-written `accepted` lists in `atoz.html`.
This skill automates growing those lists with an AI judgement, without letting
the model write into the game unchecked.

The game itself is already lenient: case, accents, punctuation, hyphens, articles
(`the`/`a`/`an`), `and`/`&`, and a trailing plural are all normalised both ways,
and one clear near-spelling is autocorrected. **Do not add variants for those.**
Add real missing words, not spellings of words that already work.

## What you need

- `TYPESAFE_API_KEY` in the environment for live judging. Without it, every step
  works with `--dry-run`, which uses a mock that only checks the first letter.
- Candidates in one of these shapes (a file path):

```json
[ { "promptId": "foods", "letter": "G", "answer": "gouda" } ]
```

```json
{ "foods": { "G": ["gouda", "ghee"] } }
```

The second shape is exactly what the game's **Review disputes** dialog copies, and
what `tools/triage-disputes.mjs --out` writes, so disputes can flow straight in.

## Steps

1. **Look before judging.** Run the mock pass and read the rows:

   ```
   node tools/judge-entries.mjs <candidates.json> --dry-run
   ```

   It prints one line per row: `accepted`, `present` (already listed, lenient
   match), `rejected`, `skipped` (unknown prompt, bad letter, too short).

2. **Judge for real** when a key is available, without writing:

   ```
   TYPESAFE_API_KEY=... node tools/judge-entries.mjs <candidates.json> --out=accepted.json
   ```

   A word is accepted only at `valid` with confidence ≥ 0.8. Read the rejected
   lines: a rejection is a judgement about the category, not an error.

3. **Apply**, either to the real file or to a copy first:

   ```
   node tools/judge-entries.mjs <candidates.json> --apply
   node tools/judge-entries.mjs <candidates.json> --dry-run --apply --file=/tmp/atoz-check.html
   ```

   `--apply` inserts each accepted word as the last item of the letter's
   `accepted` list, then re-parses the script and re-checks every new word with
   the game's own `isAccepted`. If anything fails it writes nothing and exits 1.

4. **Verify the game, not just the edit.**

   ```
   node tools/rare.mjs
   node tools/audit.mjs --dry-run
   ```

   Then run the page's own suite (`runAllSelfTests()` in the console) or the
   checks in the handover. Open the page and type one new word to see it lock.

5. **Report**: how many rows were accepted, present, rejected; which categories
   changed; anything the judge was unsure about (confidence under 0.8).

## Rules

- **Never touch `rare`.** Deep-cut lists are curated by hand and must stay a
  subset of `accepted`; `tools/rare.mjs` enforces it.
- **One word or short phrase per entry**, lowercase unless it is a proper noun,
  no quotes, no duplicates. The tool rejects quotes and words over 40 characters.
- **Fairness**: these lists are the daily puzzle for everyone on this file. Only
  add words that genuinely belong to the category; when the judge is between
  0.8 and 0.9, say so instead of quietly accepting it.
- **Never apply with `--dry-run` to the real `atoz.html`.** The mock accepts any
  word starting with the right letter.
- **Practice and custom modes are separate.** Custom categories are judged live
  and have no lists to grow; this skill only edits the 31 built-in prompts.
- If the file has uncommitted work, apply to a copy (`--file=...`) and hand the
  patch back rather than overwriting.
