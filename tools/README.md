# Dev tools

Nothing in this folder ships with the game. `atoz.html` never imports any of it,
and the game makes no network requests unless you turn judging on.

## What is wired, and what is unverified

Verified against TypeSafe's docs (October 2026):

- `POST https://api.typesafe.ai/v1/systemone`
- `Authorization: Bearer <API_KEY>`, `Content-Type: application/json`
- Body: `{ model, state, questions: { <id>: { type: "choice", instructions, criteria } } }`
- Answer: `{ model, answers: { <id>: { type, choice, confidence, probabilities } }, usage }`

That is enough to write the request in `jev.mjs` and `worker.js` without guessing.
What is **not** verified: a live call against your account (no key here), the
account's exact model aliases, and the real behaviour of Jev on short word-level
judgements. Everything below therefore runs against a mock by default
(`--dry-run`), and the game ships with `CONFIG.jev.enabled = false`.

## Turn it on

The Worker is ready to deploy — `wrangler.jsonc` names it `atoz-judge`, publishes
it on `workers.dev` and leaves logs on.

```
cd tools
npx wrangler login
npx wrangler deploy                            # copy the printed workers.dev URL
npx wrangler secret put TYPESAFE_API_KEY       # paste the key when prompted
```

Then in `atoz.html` set `CONFIG.jev.proxyUrl` to that URL and
`CONFIG.jev.enabled = true`. That is the whole wiring; the key never leaves the
Worker.

`ALLOW_ORIGIN` is `*` on purpose: the game can be opened as a local file, whose
Origin is `null`, so a fixed site origin would block it. Set it to your site's
origin if you host the page and want to refuse everyone else. Rename `name` in
`wrangler.jsonc` if `atoz-judge` is taken on your subdomain.

Without a key you can still try the flow: `node tools/mock-proxy.mjs` serves the
same mock judge on port 8791 for a throwaway copy of the page pointing at it.

## Fairness rule

The daily category is judged by the hand-written lists only, online or offline.
Jev is used only for custom categories and post-run dispute review; a custom
run never touches streak, history or personal bests, and dispute review never
changes a finished score.

## Tools

| Command | What it does |
| --- | --- |
| `npm test` / `node tools/check.mjs` | The quality gate: parse, self-tests, prompt data, `rare`, spelling — in one step. Exit 1 on any failure. |
| `node tools/spell.mjs --missing` | Prints the words used by the lists that the dictionary does not know. |
| `node tools/rare.mjs` | Validates every `rare` (deep cut) entry against the accepted lists. |
| `node tools/audit.mjs --dry-run` | Asks whether every accepted answer really fits its letter and category. |
| `node tools/obvious-misses.mjs [file]` | Traces `category \| letter \| answer` lines through the shipped matcher and classifies each as a matching bug, a missing term or not valid. |
| `node tools/triage-disputes.mjs tools/fixtures/disputes.sample.json --dry-run` | Classifies disputed words into proposed aliases. |
| `node tools/rarity.mjs --dry-run --limit=2` | Proposes `rare` entries and free-skip letters from obscurity scores. |
| `node tools/judge-entries.mjs tools/fixtures/candidates.sample.json --dry-run` | Asks Jev which candidate answers belong, then `--apply` writes the confident ones into `atoz.html` and verifies them. |
| `node tools/mock-proxy.mjs` | Local judge for trying custom runs in the browser without a key. |

All of them accept `--dry-run` (deterministic mock, no key, no network) and `--out` where a machine-readable report helps. Live runs need `TYPESAFE_API_KEY` in the environment.

## The quality gate

```
npm test
```

Runs four sections over `atoz.html` and exits 1 if any fails:

1. **parse** — the inline script still compiles and the CORE block still loads.
2. **self-tests** — the page's own suite (`runAllSelfTests()`), sync and async.
   Letters, reveals, missing hints, duplicates, free skips and rare membership
   are all asserted there, so the gate does not repeat them.
3. **data** — the two gaps the suite leaves: a `hint` that spells out its own
   reveal, and an answer that also fits another letter of the same category
   once the game's lenient matching is applied.
4. **spelling** — every accepted and `rare` word exists in the bundled
   [dictionary](data/README.md) or the reviewed [allowlist](data/allowlist.txt).

It is read-only, needs no key and no network. `--verbose` prints every problem
instead of the first ten per section; `--file=copy.html` checks a copy, the same
flag `judge-entries.mjs` takes, so a proposed edit can be gated before it lands.
`rare.mjs` and `audit.mjs` stay standalone tools for focused work.

The repo's `.git/hooks/pre-commit` runs `node tools/check.mjs`, so a content edit
cannot be committed unless the gate passes (`git commit --no-verify` still can —
that is the escape hatch, not the workflow). Hooks are not tracked by git; to
recreate it after a fresh clone:

```
printf '#!/bin/sh\nexec node tools/check.mjs\n' > .git/hooks/pre-commit
chmod +x .git/hooks/pre-commit
``` `tools/audit.mjs` stays a separate,
optional pass: it asks Jev, so it needs a key to mean anything.

## Adding entries with AI judgement

`judge-entries.mjs` is the automation path for growing the `accepted` lists: it
judges candidates, refuses anything under 0.8 confidence or starting with the
wrong letter, skips words already covered (plurals, articles and `and` are
lenient in the game already), and only writes after re-parsing and re-checking
the file. The full procedure, including how to feed it the alias JSON copied
from **Review disputes**, lives in `.freebuff/skills/ai-judged-entries/SKILL.md`.

## Caveats

- `tools/data/words_alpha.txt` is 4 MB of dev-only dictionary (`tools/data/`);
  the game never loads it. See [data/README.md](data/README.md) for its source,
  licence and the one-line refresh.
- The Worker's rate limiter is per-isolate memory. It blunts casual abuse; add
  Cloudflare Rate Limiting rules before funding the key heavily.
- The browser sends `{ category, letter, answer }` and receives
  `{ verdict, confidence }`. That contract is ours, not TypeSafe's, so a change
  in their schema only touches `worker.js` and `jev.mjs`.
- `mockJudge` only checks the first letter. It proves the plumbing, never the
  quality of a judgement.
