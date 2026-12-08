# Quality rubric — what makes a category worth a player's morning

A category is cheap to add and expensive to remove. It goes into a daily rotation
that people play against the same clock every day, so a bad one costs a streak, a
dispute, and trust in the whole board. The gates in `gates.json` catch what can be
counted; this rubric covers what cannot, and it is the part a reviewer has to
exercise.

**Contents**
1. The eight clauses, with the reason each exists
2. The two-people test
3. Rejections, with examples
4. Worked accept/reject pair
5. How the rubric interacts with the gates

## 1. The eight clauses

### Clear membership boundary

Two reasonable players must agree on whether a given word is in or out without
consulting each other. "Animals" passes: a wolf is one, a werewolf is not, and
nobody argues. "Cool things" fails before the first answer because the boundary
is a taste, and taste cannot be adjudicated in a one-line dispute screen.

The boundary is also what makes the *rejection* fair: the game has to tell a
player "not accepted" without explanation, so the answer must be wrong for a
reason the player can see themselves.

### Many answers across most letters

The game hands out one letter per cell. A category with three answers at C and one
at K does not feel hard, it feels arbitrary — the player who knows the subject
still loses because the board ran out of vocabulary. The floor is in G2 (22 of 26
letters playable); the target is depth: four or more answers on the letters that
carry the category's theme, so there is always a second thing to try after the
first one is spent.

Depth is also what makes the free-skip mechanism honest. A free skip should mean
"the language has nothing here", not "I ran out of ideas" — and it must carry no
answers, because one answer makes the letter playable. Before writing a skip,
test it the way a player would: quena, xiphoid, umbrellabird and Yankauer are
all real answers behind letters categories used to skip.

### Answerable by a general adult, or labelled specialist

The daily is played by people who are not entomologists. `aphid` under Animals is
fine because it is a common garden word; `acanthocephalan` is not, and is why deep
cuts belong in `rare` rather than in the main list. A category that is *entirely*
specialist is legitimate — a "Percussion instruments" pack — but then the title has
to say what it is, and the player has to be able to opt in.

The test that matters: a competent player with no special interest should be able
to fill most of the board from ordinary reading and conversation.

### Short title in the house style

`Animals`, `Jobs`, `Countries`, `Things in a kitchen`, `Parts of the body`. Two
words, or a prepositional phrase, sentence case, no colon, no subtitle smuggled
into the title. The title is printed at display size in a paper-like layout; a
long title breaks the page and reads as a different game.

The house style also encodes the boundary: "Things in a kitchen" tells you a
kitchen is the frame, which is why a *chef* is out and a *spatula* is in.

### One-sentence subtitle that fixes scope

The subtitle is where the argument about membership is settled in advance. "Any
living creature — pets, wildlife, sea life" answers three questions a player would
otherwise ask. A subtitle that restates the title ("A category of animals") adds
nothing and leaves the boundary to chance.

### Dialect-inclusive

English is not one language. `colour`/`color`, `lift`/`elevator`, `aubergine`/
`eggplant`, `biscuit`/`cookie` (which mean different things), `football` (which
means two different sports) and `chips`/`fries` all show up in the same game. The
answer list should accept the spellings a player might type, and the *category*
should not depend on one dialect's word for a thing. Where a word is ambiguous
across dialects, either accept both readings or keep it out.

### No content that invites slurs, sexual content, hate, self-harm or private people

Two separate problems. The first is that a word list is a search space: a
category whose answers include slurs will be used to type them. The second is
privacy: a category built around identifiable private individuals invites abuse
of those people and cannot be kept current. Public figures in a clearly public
frame ("World leaders") are a different case from "People I know".

The sensitivity screen (G5) flags candidates; a flag is not a rejection, it is a
question for the owner.

### Meaningfully different from existing categories

G3 measures overlap at 0.6 Jaccard, but the real question is whether a player
would experience the new category as new. "Foods" and "Things you eat" are the
same board with a different title. A near-duplicate dilutes the rotation and
makes two dailies feel like one.

The legitimate way to be close is to be *narrower with a declared parent*: a
subset with a sharper boundary (Percussion instruments ⊂ Musical instruments) is
a different game, and the DAG says so out loud.

## 2. The two-people test

Before writing any answers, write the title and subtitle on one line and five
candidate answers across the boundary: two obviously in, one borderline, two
obviously out. Then read the line as if you were a different person — someone who
plays the daily but does not share your background.

- If you hesitate on the borderline answer for more than a few seconds, the
  boundary is not clear; sharpen the subtitle or drop the category.
- If your two "obviously out" answers could be argued in by a reasonable player,
  the boundary is a matter of taste, and taste is a rejection.
- If your two "obviously in" answers are not the kind of thing a player would type
  first, the category is too specialist for an unlabelled slot.

The test takes two minutes and catches most of what the gates cannot.

## 3. Rejections, with examples

| Rejection | Example | Why |
|---|---|---|
| Subjective | "Cool things", "Things that are fun", "Best movies" | No adjudicable boundary; every rejection is an argument. |
| Too narrow | "Things that are red and round", "Words with a double letter" | Fewer than ~15 letters can be filled honestly, so the board is mostly free skips and the player never gets to play. |
| Near-duplicate | "Things you eat" beside Foods; "Vehicles" beside "Things that move" | Same board, two names; dilutes rotation and doubles the maintenance. |
| One-dialect pun | "Things in a boot" (car trunk, UK only), "Biscuits" (cookie vs cracker) | Half the players cannot answer, and the other half cannot see why. |
| All brand names | "Soft drinks" answered only by Pepsi, Coke, Sprite… | Brands are trademarks, churn yearly, and turn a vocabulary game into an ad. A few brands inside a broader category are fine. |
| A rubric, not a set | "Things that start with the letter", "Words with three syllables" | The membership rule is the answer, so there is no category — the player is solving a different puzzle. |
| Private people | "People on my street" | Privacy, and it cannot be kept current. |
| Unbounded abstractions | "Feelings", "Ideas" | Thousands of valid answers, no way to adjudicate a rejection, and the nudge length gives nothing away. |

## 4. Worked accept/reject pair

**Reject — "Things at the beach":** the shipped category already exists
(`beach`), so a second board with the same title is a near-duplicate. Its answer
list also drifts: half the entries are people who happen to be there (`bum`,
`sunbather`), which is a boundary problem the audit caught as wrong assignments.

**Accept — "Things you bring to the beach":** the frame is now a bag, not a
place. In: towel, sunscreen, cooler, umbrella, bucket, spade, kite, snorkel.
Out: seagull, sand, tide, lifeguard (they are there, you did not bring them). The
boundary is decidable in one second, the subtitle can state it, and the answers
are things a general adult owns. It overlaps the shipped `beach` on maybe a third
of its words — under G3 — and reads as a different board. Declare `parents:
["beach"]` so the relationship is explicit.

## 5. How the rubric interacts with the gates

The gates are floors. Passing G1–G8 means a category is *not broken*; the rubric
decides whether it is *good*. In the review report, a category that passes every
gate but fails a rubric clause should be listed as accepted-with-a-caveat rather
than silently promoted, and the caveat belongs in the open for the owner.

The reverse also matters: a category that fails a gate is not automatically bad
in the rubric sense — it may be a good idea that needs another hour of work. The
report should say which it is, because the fix is different.
