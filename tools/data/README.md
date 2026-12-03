# Spelling data

Dev-only data for `tools/spell.mjs` and `tools/check.mjs`. Nothing here ships
with the game; `atoz.html` never reads it.

## `words_alpha.txt`

- Source: <https://github.com/dwyl/english-words> — `words_alpha.txt`, fetched
  from `raw.githubusercontent.com/dwyl/english-words/master/words_alpha.txt`.
- Licence: the repository is released under the Unlicense (public domain); the
  list itself descends from a 1913 Webster's dictionary.
- Contents: 370,105 lowercase words, one per line. Ordinary English only — no
  proper nouns, brands, loanwords or modern coinages.

Refresh (4 MB; keep the file, the gate wants it offline anyway):

```
curl -fsSL -o tools/data/words_alpha.txt \
  https://raw.githubusercontent.com/dwyl/english-words/master/words_alpha.txt
```

## `allowlist.txt`

The reviewed exceptions: proper nouns, titles, brands, dishes, instruments,
species names and loanwords that the dictionary is too old to know. The gate
fails on any token that is neither in the dictionary nor listed here, so this
file is the place to record a real word — never a typo (fix the answer in
`atoz.html` instead).

```
node tools/spell.mjs --missing     # what is missing right now
```

A token is skipped without an allowlist entry only when it is capitalised in the
source answer (a name or acronym: `Azerbaijan`, `MRI`) or is a number (`451`).
There is deliberately no stemming: a word the dictionary lacks is written down
here, with its reason, so nothing is excused silently.
