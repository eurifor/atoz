# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Casual daily word-game players, primarily on phones. They play in short solo sessions, often one-handed, and want a quick daily challenge they can start immediately in a browser. The same surface must stay playable on desktop with a physical keyboard.

## Product Purpose

AtoZ is a solo daily word game built around one category prompt per local day. The player fills all 26 letters with valid terms, using as little help as possible. Success means completing the daily run with the lowest bailout cost, then the fastest time, and having a result worth sharing. The product exists to make a small, fair daily ritual that needs no account, server, or connection.

## Positioning

One category, 26 letters, one short run. AtoZ turns a broad vocabulary prompt into a cost-minimisation puzzle: each letter has a graded help ladder (nudge, category hint, full reveal) with visible costs, plus zero-cost free skips where the category is genuinely unreasonable. The spoiler-free 26-square result grid makes runs comparable without revealing answers.

## Operating Context

- Played solo in a mobile or desktop browser, often in a short break.
- The local calendar date deterministically selects the daily prompt; no server coordinates players.
- The game must work fully offline and survive a refresh mid-run.
- Results are copied as plain text to share elsewhere; the game has no social feed.
- Practice sessions are for trying any category without affecting the daily record.

## Capabilities and Constraints

- One scored daily run per local date; once finished, the daily shows its result instead of allowing a replay.
- Unlimited practice on any prompt, unranked and separate from streaks and daily results.
- A stopwatch counts up from the first keystroke or letter tap and is only used to break cost ties; there is no time limit and nothing expires. Unfinished non-free letters become full bailouts when the player finishes.
- Per-letter help: nudge 0.5, category hint 0.75, full reveal 1.0; a letter is charged its highest tier used, capped at 1.0. Solving after a hint keeps the cost.
- Free-skip letters cost 0 with one tap and never count as bailouts; answering one correctly gives a bonus flourish and increments the bonus count.
- Validation is deliberately lenient, because people write answers the way they say them: case, accents, punctuation, hyphens and extra whitespace are normalised; a leading "the"/"a"/"an", "and"/"&", and a trailing plural are optional in both directions. A listed answer also covers its verb and agent forms and a clipped name for the same thing (`math`/`maths`/`mathematics`, `chem`/`chemistry`), so the accepted set is larger than the literal lists — but only with real word shapes: endings that would invent a word (`mathic`, `mathology`) are not generated, a suffix needs a five-letter word to attach to (`art` does not give `artist`), and a phrase only takes a plural. The answer must still begin with the selected letter.
- One unambiguous near-spelling is autocorrected to the accepted word (same first letter, within the near-miss leash); a tie between candidates or a far miss is rejected normally, and a free-skip letter has nothing to correct against.
- Persistence is localStorage only: in-progress daily run and its start timestamp, daily history, personal best per prompt, current/best streak, clean-run count, disputes, and first-visit state.
- Scoring ranks lower bailout cost first, then faster time; a cost of 0 is a clean run.
- The share result is spoiler-free: day number, category, cost, time, and 26 emoji squares (green clean, yellow hinted, red revealed/timed out, white free skip).
- Delivered as one self-contained `atoz.html` file: HTML, CSS and vanilla JavaScript, with no framework, build step, network calls, accounts, backend, analytics or external services.
- All prompt data lives in one editable `PROMPTS` object; 31 categories ship, from Animals and Countries to Insects and Hospital.
- Accessibility is part of the product: keyboard-operable tiles and form, arrow keys to walk the board, typing to start an answer, Enter submits, Escape clears, labelled controls, live-region announcements, light/dark via `prefers-color-scheme`, and reduced-motion support.
- The shared daily never moves for onboarding: every local date keeps its published prompt, and a player's in-progress run is never discarded. A first-time player is instead offered a warm-up practice round (Animals) from the how-to sheet.
- Explicitly undecided: hosting/deployment target, monetization, brand voice beyond the AtoZ name, and roadmap beyond the six starter prompts.

## Evidence on Hand

- The working implementation is `atoz.html` at the project root.
- Six hand-written prompt datasets with accepted answers, nudge examples, category hints and reveal answers; a built-in data integrity self-test checks that every clue is accepted and starts with its letter.
- There is no player research, traffic, testimonial, benchmark, pricing or other audience evidence. Future work must not fabricate any.

## Product Principles

1. **Keep the daily fair and comparable.** The same local date gives everyone the same prompt; only the daily is scored, and practice never contaminates records.
2. **Make help legible and bounded.** Every assist has a visible cost, a letter never exceeds a full bailout, and free skips never punish an impossible letter.
3. **Respect a short session, without a deadline.** Start playing in one tap, with no sign-in, setup or network dependency; a refresh must not erase the run, and no clock may end it.
4. **Share the shape, never the answers.** Results should be comparable and spoiler-free.
5. **Stay small and editable.** One file, one prompt object, no infrastructure; adding a category should be a data edit.

## Accessibility & Inclusion

Keyboard access on desktop; mobile-first touch targets; labels and live-region announcements for screen readers; light and dark themes with sufficient contrast; reduced-motion support. These behaviours are non-negotiable constraints, not enhancements.
