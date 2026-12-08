---
name: AtoZ
description: A printed daily A–Z puzzle page — paper, ink, one ballpoint.
colors:
  paper: "#f4efe2"
  paper-2: "#ebe4d3"
  ink: "#15130f"
  muted: "#6d6455"
  line: "#cbc2ad"
  rule: "#15130f"
  accent: "#1b3bb8"
  accent-wash: "#e4e8f7"
  correct-green: "#0f5a3a"
  correct-wash: "#dfeee0"
  highlighter-amber: "#74490a"
  amber-wash: "#f7e9c6"
  penalty-red: "#8a2a24"
  red-wash: "#f6dcd7"
  clean-gold: "#8f6408"
  night-paper: "#131110"
  night-paper-2: "#1c1915"
  night-ink: "#f3ecdc"
  night-muted: "#a79b88"
  night-line: "#38322a"
  night-rule: "#9a8f7b"
  night-accent: "#93a6ff"
  night-accent-wash: "#1e2440"
  night-green: "#86d6a9"
  night-amber: "#e8bd6b"
  night-red: "#eda096"
  night-gold: "#dfae51"
typography:
  display:
    fontFamily: "Georgia, \"Iowan Old Style\", \"Times New Roman\", serif"
    fontSize: "clamp(38px, 9.4vw, 60px)"
    fontWeight: 700
    lineHeight: 0.96
    letterSpacing: "-0.025em"
  headline:
    fontFamily: "Georgia, \"Iowan Old Style\", \"Times New Roman\", serif"
    fontSize: "clamp(36px, 8vw, 52px)"
    fontWeight: 700
    lineHeight: 0.98
    letterSpacing: "-0.025em"
  brand:
    fontFamily: "Georgia, \"Iowan Old Style\", \"Times New Roman\", serif"
    fontSize: "25px"
    fontWeight: 700
    lineHeight: 1
    letterSpacing: "-0.01em"
  title:
    fontFamily: "Georgia, \"Iowan Old Style\", \"Times New Roman\", serif"
    fontSize: "16px"
    fontWeight: 700
    lineHeight: 1.2
  body:
    fontFamily: "ui-sans-serif, system-ui, -apple-system, \"Segoe UI\", Roboto, Helvetica, Arial, sans-serif"
    fontSize: "15px"
    fontWeight: 400
    lineHeight: 1.45
  compact-body:
    fontFamily: "ui-sans-serif, system-ui, -apple-system, \"Segoe UI\", Roboto, Helvetica, Arial, sans-serif"
    fontSize: "12px"
    fontWeight: 400
    lineHeight: 1.55
  label:
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
    fontSize: "9.5px"
    fontWeight: 500
    lineHeight: 1.4
    letterSpacing: "0.14em"
  micro:
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
    fontSize: "9px"
    fontWeight: 500
    lineHeight: 1.4
    letterSpacing: "0.1em"
  tile:
    fontFamily: "Georgia, \"Iowan Old Style\", \"Times New Roman\", serif"
    fontSize: "clamp(21px, 6vw, 29px)"
    fontWeight: 700
    lineHeight: 1
  button:
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
    fontSize: "9.5px"
    fontWeight: 600
    lineHeight: 1.4
    letterSpacing: "0.13em"
  score:
    fontFamily: "Georgia, \"Iowan Old Style\", \"Times New Roman\", serif"
    fontSize: "clamp(26px, 8vw, 42px)"
    fontWeight: 700
    lineHeight: 1
  mono:
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
    fontSize: "clamp(17px, 6.5vw, 23px)"
    fontWeight: 400
    lineHeight: 1.32
    letterSpacing: "0.05em"
rounded:
  none: "0"
spacing:
  hair: "1px"
  xs: "6px"
  sm: "9px"
  md: "14px"
  lg: "22px"
  xl: "28px"
components:
  masthead:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    borderBottom: "1px solid {colors.rule}"
    height: "52px"
  letter-tile:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    rounded: "{rounded.none}"
    border: "0"
    width: "100%"
    typography: "{typography.tile}"
  answer-line:
    backgroundColor: "transparent"
    textColor: "{colors.ink}"
    borderBottom: "2px solid {colors.rule}"
    typography: "{typography.body}"
  button-primary:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.paper}"
    rounded: "{rounded.none}"
    padding: "9px 14px"
    height: "38px"
    typography: "{typography.button}"
  button-default:
    backgroundColor: "transparent"
    textColor: "{colors.ink}"
    border: "1.5px solid {colors.rule}"
    rounded: "{rounded.none}"
    padding: "9px 13px"
    height: "38px"
    typography: "{typography.button}"
  dialog:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    border: "1.5px solid {colors.rule}"
    rounded: "{rounded.none}"
    padding: "24px"
    shadow: "6px 6px 0 rgba(0, 0, 0, .28)"
---

# Design System: AtoZ

## Overview

**Creative North Star: "The Daily Grid"**

AtoZ is a printed puzzle page, not a web app. One centred masthead, one ruled block of letters, one writing line under it. The page has no cards, no shadows floating above a background, and almost no chrome: type, paper and hairlines do the work. The 26 letters are the page; everything else is a margin note.

The brand voice is a small broadsheet — serif display type set tight, mono for anything a printer would have set in a smaller size (dates, labels, prices, scores), and a single ballpoint indigo that marks the letter you are working on. Dark mode is the same page printed on dark stock, never a different product.

It must never resemble a SaaS dashboard, a card grid, or a marketing page. If a screen could belong to a project-management tool, it is wrong.

**Key Characteristics:**
- A centred masthead and a 3 px double rule. Everything above the board is typography, not containers.
- A single ruled block for the 26 letters: shared 1 px hairlines, no gaps, no per-tile frames.
- Serif letters and serif figures; mono for meta; sans for prose.
- Square corners everywhere. No pills, no rounded cards, no ambient shadows.
- State lives in ink colour and paper wash, never in a floating badge alone.
- A 6 / 7 / 9 column block, centred at 576 px, a 292 px answer column from 880 px, and a 212 px field-notes column from 1240 px on a widened 1240 px sheet.

## Colors

Warm paper, soft ink, one cool accent, and a small pencil set for run state.

### Primary
- **Ballpoint Indigo** (`{colors.accent}`): the only cool colour. The selected tile's fill, the answer prefix, the free-skip corner mark, focus rings, and the "today" marker. Its job is "this is live", never decoration.
- **Indigo, night** (`{colors.night-accent}`): the same role at higher luminance.

### Secondary
- **Correct Green** (`{colors.correct-green}`): a solved letter and positive feedback.
- **Highlighter Amber** (`{colors.highlighter-amber}`): a hinted letter and its cost tag. Amber means help was spent, not danger.
- **Penalty Red** (`{colors.penalty-red}`): revealed and bailed letters, and wrong answers.
- **Clean Gold** (`{colors.clean-gold}`): a zero-cost run only — the badge and the bonus ring.

### Neutral
- **Paper** (`{colors.paper}`): the page, and the fill of every tile.
- **Paper, second impression** (`{colors.paper-2}`): hover, skipped tiles, the share block.
- **Ink** (`{colors.ink}`): text, the masthead rule, and the primary button's fill.
- **Muted graphite** (`{colors.muted}`): supporting copy and labels.
- **Hairline** (`{colors.line}`): 1 px rules — grid lines, dividers, dotted stat rows.
- **Rule** (`{colors.rule}`): the heavy 1–2 px rules that frame the masthead, the hero and the answer line.

Dark mode keeps every hue role on warm near-black stock (`{colors.night-paper}`) with `{colors.night-rule}` for heavy rules. No cool grey, no pure black.

### Named Rules
**The One Pen Rule.** Indigo marks selection, current context, focus, and the free-skip corner. It never fills a section, a header, or a decorative shape.

**The Paper On Indigo Rule.** Type sitting on an indigo fill is the paper colour, never white. The night accent is a light indigo, so a hard white would be near-invisible there; paper reads on both editions.

**The Pencil Rule.** Green, amber, red and gold are annotations of run state. They may tint a tile or colour a line of feedback, and nothing else.

## Typography

**Display / serif:** `Georgia, "Iowan Old Style", "Times New Roman", serif`
**Interface / sans:** the platform system sans stack
**Meta / mono:** the platform system mono stack

**Character:** a small newspaper. The serif carries the masthead, the category, the letters, the result headline and the numbers that matter. Mono is the printer's small type: day numbers, labels, prices, stats, the share block. Sans appears only in running prose so instructions stay easy to read.

### Hierarchy
- **Display** (700, `clamp(38px, 9.4vw, 60px)`, 0.96, −0.025 em): the category, centred under the eyebrow.
- **Headline** (700, `clamp(36px, 8vw, 52px)`, 0.98): the result screen's verdict.
- **Brand** (700, 25 px serif): `AtoZ`, with the *o* italic in indigo. Never uppercase.
- **Title** (700, 16 px serif): inspector headings and practice category names.
- **Tile** (700, `clamp(21px, 6vw, 29px)` serif, 1): the 26 letters.
- **Score** (700, `clamp(26px, 8vw, 42px)` serif, tabular): cost, unaided count and time on the result slip.
- **Body** (400, 15 px sans, 1.45): answer input, instructions.
- **Compact body** (400, 12 px sans, 1.55): inspector copy, status lines.
- **Label** (500, 9.5 px mono, 0.14 em, uppercase): readouts, buttons, navigation.
- **Micro** (500, 9 px mono, 0.1 em, uppercase): tile sublabels, cost tags, table heads.

**The Readable Small Type Rule.** Nothing on the page is set below 9 px. The
smallest type is the tile sublabel at 9 px mono; every label above it is 9.5 px.
Small type earns its size from tracking and weight, never from shrinking, because
a printed page a player has to lean into is a page that reads as unfinished.
- **Mono** (400, `clamp(17px, 6.5vw, 23px)` mono, 1.32): the emoji result grid.

### Named Rules
**The Two Voices Rule.** Serif speaks for the puzzle; mono speaks for the machinery (dates, labels, prices, stats). Never set a letter, a headline or a score in mono, and never set a label in serif.

**The Tabular Rule.** Time, cost, scores and stat values use tabular numerals so nothing shifts as the clock counts up.

## Layout

A centred 900 px column with `clamp(14px, 4vw, 30px)` side padding. The sticky masthead is 52 px tall, closed by a 1 px ink rule with a second 1 px rule 3 px below it.

The sheet is one screen tall. `body` is a column flex container and `main` grows to fill it, with the folio closing the foot of the viewport, so spare paper reads as the page's bottom margin instead of a hole under the board. The sheet needs `width: 100%`: as a flex item, `margin: 0 auto` alone would shrink it to its content.

The hero is centred: an eyebrow, the category at display size, an italic subtitle, the free-skip line, then a 3 px double rule. The board begins 24 px below it.

The block is a single grid: 6 columns below 420 px, 7 from 420 px, 9 from 600 px, capped at 576 px and centred. From 880 px it takes the whole board column instead of floating in it at 576 px, and its cells are set slightly taller than square (`1 : 1.08`) so the block carries the page. Cells share 1 px hairlines (no gaps), so 26 letters end in a short last row — the ragged edge is part of the page, not a bug. Below 880 px the answer console follows the block, separated by a 1 px rule; from 880 px it becomes a 292 px column to the right of the block, separated by a vertical hairline and pinned 76 px from the top.

Result slips cap at 600 px and are centred; dialogs at 512 px. Internal rhythm is 6, 9, 14, 22 and 28 px.

Wide sheets (1240 px and up) widen the page and add a third column of field notes — date, mode, progress, keys, state legend and record — so a desktop screen reads as a full printed page rather than a narrow strip with air on both sides. The block of letters stays the largest element; the rail is muted mono and separated by one hairline.

### Named Rules
**The Board First Rule.** The block of letters is the largest and highest-contrast element on screen. Nothing above it may compete: no hero image, no oversized wordmark, no promo strip.

## Elevation & Depth

There is no ambient elevation. Surfaces are the page; grouping comes from hairlines and space. Two exceptions carry a deliberate, hard printed offset: the dialog (`6px 6px 0`) and the toast (`4px 4px 0`). Nothing else has a shadow — no cards, no buttons, no tiles, no hover lift.

### Named Rules
**The Flat Page Rule.** If a surface needs a shadow to be understood, the layout is wrong. Reach for a rule or a gap first.

**The Hard Offset Rule.** Only dialogs and the toast sit above the page, and they say so with a single hard offset in a flat tone, never a blurred glow.

## Shapes

Everything is square. There are no corner radii in the system: tiles, buttons, inputs, dialogs, result slips and the toast are all 0 px. Borders are 1 px hairlines, 1.5 px for controls and dialogs, 2 px for the answer line, and 3 px double for the hero and share rules.

The only non-rectangular mark is the free-skip corner: a 9 px indigo triangle folded into the tile's top-right corner. It replaces the old dashed border, which cannot survive a shared-hairline grid.

### Named Rules
**The Square Rule.** ATOZ has no pills. If a control needs to feel like a tag, it gets a hairline and mono type, not a 999 px radius.

## Components

### Masthead
- **Structure:** wordmark, mono day + category crumb, then readouts and two text actions, all on one 52 px line (two lines under 430 px).
- **Tab icon:** the page in miniature — a 32 px paper square with a serif `A` in ink, inline as an SVG data URI so the game stays a single self-contained file.
- **Readouts:** label above value, separated by 1 px vertical hairlines; the value is 14 px mono, the label 7.5 px uppercase.
- **Actions:** `Help` and `Practice` are 9 px mono text links with a leading hairline, not buttons. Hover underlines them.

### The 26-letter block
- **Structure:** one grid, 1 px hairlines shared between cells, no gaps, no outer frame beyond the top and left rules. The last row is short.
- **Letter:** serif, 700, 21–29 px, centred, with a micro mono sublabel below (the answer, pattern, or nothing).
- **States:** empty on paper; selected filled indigo with white letter; solved on the green wash; hinted on the amber wash; revealed or timed out on the red wash; skipped on the second paper impression in muted ink. Every state also changes the letter's colour, so hue is never the only signal. A pressed tile takes the indigo-soft wash, so the block responds before the answer does.
- **Free skip:** an indigo corner fold plus a tiny bordered `skip` chip in the tile's bottom-right. The chip is a real button and keeps its own focus ring. A free-skip tile offers no clues, so its console shows `Skip free` only.
- **Bonus:** a 2 px gold inset ring. A deep-cut answer floats a 1 px ink-boxed `deep cut` label over the tile; it never changes the tile colour, the cost or the share grid.
- **Unpatched solve:** the green wash stays — the letter was still solved — and a 9 px amber `◆` in a 1 px amber box sits in the top-left corner, opposite the free-skip fold. It is a mark, not a fourth state colour: the glyph carries the meaning, and the share grid prints that letter as 🟧. The tile's label reads `accepted via an unpatched method`.
- **Motion:** a 0.3 s pop on a correct answer, collapsed under `prefers-reduced-motion`.

### Answer console
- **Structure:** the selected letter at 40 px serif, a heading and one line of guidance, the answer line, the hint row, then feedback. A vertical hairline separates it from the board on desktop; a horizontal rule on mobile.
- **Answer line:** a 2 px ink underline, an indigo serif prefix, an 18 px serif input with an italic placeholder, and `Enter` as an 8.5 px mono underlined text action. Focus turns the rule indigo.
- **Hints:** `Nudge 0.5`, `Category 0.75`, `Reveal 1.0` are mono text links with a hairline underline and no boxes. `Finish` is the page's only filled button and sits hard right.
- **Free-skip letters:** no hint links are offered at all — only `Skip free` / `Answer anyway` — and the inspector states in one static line that nothing common starts with that letter.
- **Feedback:** one 9.5 px mono line in state colour; it collapses entirely when empty.
- **Discovery stamp:** under the feedback, once per method and only the first time it works, a 2 px ink box in 7.5 px mono capitals: `Unpatched method found: First-Name Drop`. Same rubber stamp as the milestone — no fill, no colour, no rotation, no motion — and it leaves after a few seconds. Practice runs keep it silent unless `CONFIG.loopholes.stampInPractice` is on.
- **Autocorrect:** one unambiguous near-spelling (same first letter, within the near-miss leash) is accepted as the real word, and the feedback names it — `Corrected to “grapes”. G locked.` A tie between two candidates, or a far miss, is rejected as usual. The `Dispute` link still appears under a genuine rejection.
- **Keys:** ← → walk to the previous or next open letter, ↑ ↓ move a whole row, and typing with nothing selected picks that letter; solved letters are skipped rather than landed on.

### Result slip
- **Structure:** centred, on paper, no card. Eyebrow, clean badge and rank stamp, a serif verdict, an italic summary, an optional one-line "so close" note in gold, a three-cell ruled scoreboard (cost, unaided letters, time), the emoji grid in mono, then a two-column stat list of dotted rows — with a `Deep cuts` row only when the run found an obscure answer.
- **Rank stamp:** a mono uppercase word underlined by a 1.5 px ink rule beside the eyebrow — `Clean`, `Sharp`, `Steady`, `Scrappy` or `Survivor`. It is type, not a badge: no fill, no border box.
- **Milestone stamp:** a 2 px ink box in mono capitals (`★ 7-day streak`) under the summary. A rubber stamp on the slip, not confetti: no fill, no colour, no rotation.
- **By a thread badge:** beside the milestone stamp, the same box in amber: `By a thread · 3 unpatched`. It appears only when the run cost 1.0 or less and three or more letters were solved through an unpatched method; it is a fact about the run, not a rank, and it never changes the score.
- **Tomorrow teaser:** a hairline-footed footnote at the bottom of the slip — `Tomorrow` in mono, the next category in serif, its italic subtitle under it.
- **Challenge line:** a hairline-ruled mono line under the stat list, stating the friend's cost and time and whether this run beat it.
- **Gold state:** a clean run swaps the eyebrow badge for `★ Clean run` in gold. No ring, no glow.
- **Disputes:** when judging is on, a plain hairline `Review disputes` action sits beside `How to play`. It never changes the slip's numbers, and it is absent when judging is off or nothing was disputed.
- **Custom runs:** the eyebrow reads `Custom result`, the stat list's mode line says `Custom · unranked`, and there is no tomorrow teaser and no challenge line. The share header reads `AtoZ (custom) - <category>` and carries no challenge address.
- **Share:** separated by a 3 px double rule; a mono preview block on the second paper tone with a full-width primary copy button. The grid has five squares: 🟩 clean, 🟨 helped, 🟥 revealed or bailed, ⬜ free skip, 🟧 unpatched. A run with unpatched letters adds one final line, `Loopholes: N`; method names and answers never appear.

### Challenge banner
- **Structure:** one ruled strip under the masthead on the second paper tone: an indigo mono `Challenge` label, the sentence in 9.5 px mono, and a `Dismiss` text link. Full width, no box, no icon, no colour beyond the label.

### Your record (stats dialog)
- **Structure:** the 512 px paper sheet, a mono lede, a dotted stat list (average cost, clean runs, best streak, nemesis letter), then the heat map.
- **Heat map:** the same shared-hairline block as the letter grid — 26 cells in 6/7/9 columns, serif letter over a 7 px mono percentage. Missing data prints `–` on bare paper. Rate raises the penalty-red wash in four steps (12/22/34/46 %); at the deepest step the ink turns to paper so contrast holds. No gradient, no legend swatches — the caption carries the meaning.
- **Methods Codex:** under the heat map, a hairline-topped `Methods Codex` block with `Found N / M` in mono on the right and the same shared-hairline grid (two columns, one on narrow phones). A found cell shows the method's display name in serif over its Codex line; an unfound cell shows `???` in mono over its riddle, so the rule can be guessed before it is found. Every cell is a real button: Enter or Space prints the name and line under the grid in `#codexDetail`, and the label reads the riddle out to a screen reader. The game never explains a method outside this panel.

### Custom category (practice picker)
- **Structure:** a hairline-topped block at the foot of the practice list: a mono eyebrow, a 2 px underlined answer-style input, an ink `Play` button, then one 8 px mono line stating the terms — `Judged live. Unranked, no hints — any letter you leave costs 1.0.`
- **Visibility:** only while judging is configured and the browser is online. With judging off, the picker is exactly the list it always was, and nothing is announced about a feature that is not there.
- **In the run:** the eyebrow reads `Custom category`, the subtitle prints the fixed line `Judged live. No hints, no aliases.`, the block and clock are unchanged, and the console offers no hint links at all — the only actions are the answer line and `Finish`.

### Review disputes (dialog)
- **Structure:** the 512 px sheet: a mono lede counting what was checked (`2 checked · 1 accepted as aliases. Scores are never changed.`), a hairline list of `letter · answer` rows with the outcome in mono — `accepted` in green, `rejected` in muted — then the alias JSON on the second paper tone, `Close`, and an ink `Copy aliases`.
- **Reach:** a hairline `Review disputes` action on the result slip, after either a daily or a practice run, and only while judging is on.
- **Promise:** the dialog is a suggestion sheet, not an appeal. It never rewrites the score that is already printed.

### Field notes (margin column)
- **When:** only from 1240 px, where the sheet widens to 1240 px; below that the column does not exist and the page is the two-column sheet it always was.
- **Structure:** a hairline left rule and four ruled blocks: `Field notes` (date, mode, `n of 26 solved`), `Keys` (four mono rows, key left, meaning right), `States` (four 9 × 9 px swatches on the tile washes), `Record` (streak, best, clean runs).
- **Voice:** all mono, all muted, values in ink. No boxes, no fills, no second colour — a printer's margin, not a dashboard.
- **Rule:** the rail may inform and orient; it may never hold a control that competes with the board.

### Folio line
- **Structure:** one hairline-topped row at the foot of the game column — `AtoZ · Daily #1067 · Wed, Dec 2` on the left, `One category · 26 letters · resets at local midnight` on the right, in 8 px mono capitals.
- **Job:** closes the sheet. It is the printed page's footer, not a navigation bar; it holds no links.

### Dialogs
- **Structure:** 512 px paper sheet, 1.5 px ink border, square corners, 24 px padding, one hard 6 px offset. Headline in serif, lede italic.
- **Lists:** rows separated by hairlines, numbers in small indigo mono.
- **Actions:** right-aligned, square, mono uppercase; the confirming action is ink-filled.
- **Warm-up:** the how-to sheet's actions lead with a plain `Warm up: Animals` button. It starts an unranked practice round and never touches the shared daily, so a newcomer meets an easy category without the puzzle of the day moving for anyone.

## Motion

Four movements: the 0.5 s board entrance (rises 10 px and fades in once, on load only — the tiles are redrawn on every answer and must never replay it), the 0.3 s tile pop, the 0.34 s answer shake, and the 0.9 s bonus / deep-cut float. Dialogs fade/scale in 0.16 s. Hover and state changes are 0.1–0.12 s background and colour transitions. Under `prefers-reduced-motion: reduce` movement stops but colour does not: the 0.1 s background and colour transitions stay, so a solved tile still changes state legibly instead of the page cutting from one frame to another.

## Accessibility

- Every tile state changes ink colour and paper tone together; the selected tile also inverts (white on indigo).
- Focus is a 2 px indigo outline with a 2 px offset, never removed.
- The skip chip, tiles, links and dialog actions keep at least a 24 px hit area.
- The answer line's label and the inspector's letter update the input's `aria-label`; feedback is announced politely.
- Text selection is the indigo wash with paper type, the caret is indigo, and the scrollbar is drawn in the hairline — the same pen, everywhere the era natively draws one.
- Body text sits at or above 4.5:1 on paper and on night paper; no label is set below 9 px, and small labels carry tracking and weight for legibility.

## Do's and Don'ts

### Do
- **Do** keep the block of letters as the highest-contrast element, with shared hairlines and square cells.
- **Do** set letters, headlines, scores and the brand in the serif; keep prose in the system sans.
- **Do** use mono for every label, date, price and statistic, uppercase and tracked.
- **Do** use hairlines and space to group; reserve the hard offset for dialogs and the toast.
- **Do** use indigo for the live letter, focus and the free-skip corner only.
- **Do** pair every state colour with a change in letter colour or paper wash.
- **Do** keep the stopwatch counting up, in tabular figures; it measures the run for comparison and never ends it.

### Don't
- **Don't** add corner radii, pills, floating cards or ambient shadows.
- **Don't** introduce gradients, glass, glow, blur or a second accent colour.
- **Don't** use green, amber, red or gold as decoration outside run state.
- **Don't** give each tile its own frame or gap; the block is one printed grid.
- **Don't** put a hero image, illustration or promo card above the board.
- **Don't** set interface labels in serif or letters in mono.
- **Don't** switch dark mode to cool grey or pure black; the night edition stays warm.
