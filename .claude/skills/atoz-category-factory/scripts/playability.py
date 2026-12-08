#!/usr/bin/env python
"""G2 + G7 - per-letter coverage, free-skip honesty, difficulty stars.

Why this gate exists: a category fails a player on a letter, not on average. A
26-letter category with 300 answers but none for J, K or Q is still three dead
letters. So the unit of measurement is the letter: how many letters can a player
actually answer, how many are honestly impossible, and how deep is a typical
letter (which is what "difficulty" means here - not how obscure the words are,
but how many shots a player gets before running dry).

A free-skip letter is a promise that no honest answer exists, so it carries
no answers at all: a letter with an answer is played, not skipped.

Exit codes: 0 every candidate passes, 1 any candidate fails, 2 usage/parse.
"""

from __future__ import annotations

import argparse
import statistics
import sys

import _common


def score_of(stats: dict) -> float:
    """Ranking score for the report scoreboard.

    Coverage dominates (each playable letter is worth 2), depth adds a little
    (10 answers = 1 point) and difficulty stars add a steady bonus. The weights
    are documented here because the scoreboard is only meaningful if the reader
    knows what it is ranking on.
    """
    return round(stats["playableLetters"] * 2 + stats["totalAccepted"] / 10 + stats["stars"] * 3, 1)


def analyse(cat: dict, gates: dict) -> dict:
    """Per-letter coverage and difficulty for one category."""
    g2 = gates["g2"]
    g7 = gates["g7"]
    playable_min = g2["playableLetterMinAccepted"]
    max_free_answers = g2["freeSkipMaxValidAnswers"]
    free_skip = set(cat.get("freeSkipLetters") or [])
    letters = cat.get("letters") or {}

    per_letter: list[dict] = []
    total = 0
    for letter in _common.LETTERS:
        entry = letters.get(letter) or {}
        count = len(_common.letter_accepted(entry))
        total += count
        playable = count >= playable_min
        per_letter.append(
            {
                "letter": letter,
                "accepted": count,
                "playable": playable,
                "freeSkip": letter in free_skip,
                "reason": (entry.get("freeSkipReason") if isinstance(entry, dict) else None)
                or (cat.get("freeSkipReasons") or {}).get(letter),
            }
        )

    playable_letters = [row for row in per_letter if row["playable"]]
    depths = [row["accepted"] for row in playable_letters]
    median_depth = statistics.median(depths) if depths else 0
    if median_depth >= g7["depthFor3Stars"]:
        stars = 3
    elif median_depth >= g7["depthFor2Stars"]:
        stars = 2
    else:
        stars = 1

    free_rows = [row for row in per_letter if row["freeSkip"]]
    free_with_answers = [row for row in free_rows if row["accepted"] > max_free_answers]
    unplayed = [row["letter"] for row in per_letter if not row["playable"] and not row["freeSkip"]]

    problems: list[str] = []
    if len(playable_letters) < g2["minPlayableLetters"]:
        problems.append(
            f"only {len(playable_letters)} playable letters (need {g2['minPlayableLetters']})"
        )
    if len(free_rows) > g2["maxFreeSkipLetters"]:
        problems.append(f"{len(free_rows)} free-skip letters (max {g2['maxFreeSkipLetters']})")
    for row in free_with_answers:
        problems.append(
            f"{row['letter']} is free-skip but has {row['accepted']} answers (max {max_free_answers})"
        )
    if total < g2["minTotalAccepted"]:
        problems.append(f"{total} accepted answers (need {g2['minTotalAccepted']})")

    return {
        "id": cat.get("id"),
        "playableLetters": len(playable_letters),
        "totalAccepted": total,
        "freeSkipLetters": sorted(free_skip),
        "freeSkipWithAnswers": [row["letter"] for row in free_with_answers],
        "unplayedLetters": unplayed,
        "medianDepth": median_depth,
        "stars": stars,
        "score": score_of(
            {
                "playableLetters": len(playable_letters),
                "totalAccepted": total,
                "stars": stars,
            }
        ),
        "perLetter": per_letter,
        "problems": problems,
        "status": "FAIL" if problems else "PASS",
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description=(
            "G2/G7: per-letter coverage, free-skip honesty and a 1-3 star difficulty "
            "rating for each category; fails below the playable-letter floor."
        )
    )
    parser.add_argument("candidates", nargs="+", help="category JSON files")
    _common.add_common_args(parser)
    args = parser.parse_args(argv)

    gates = _common.load_gates(args.gates)
    rows: list[dict] = []
    failed = 0
    for name in args.candidates:
        try:
            cat = _common.load_category(name)
        except (OSError, ValueError) as exc:
            print(f"playability: {exc}", file=sys.stderr)
            return 2
        stats = analyse(cat, gates)
        stats["file"] = name
        if stats["status"] == "FAIL":
            failed += 1
        rows.append(stats)

    payload = {
        "gate": "G2/G7",
        "status": "FAIL" if failed else "PASS",
        "measured": f"{len(rows) - failed}/{len(rows)} candidates playable",
        "threshold": (
            f">= {gates['g2']['minPlayableLetters']} playable letters, "
            f"<= {gates['g2']['maxFreeSkipLetters']} free-skip, "
            f">= {gates['g2']['minTotalAccepted']} answers"
        ),
        "gates_source": gates["_source"],
        "categories": rows,
    }

    human = [f"G2/G7 playability - {payload['measured']}"]
    for row in rows:
        human.append(
            f"  [{row['status']}] {row['id']}: {row['playableLetters']}/26 letters, "
            f"{row['totalAccepted']} answers, {len(row['freeSkipLetters'])} free-skip, "
            f"{row['stars']} star(s), score {row['score']}"
        )
        for problem in row["problems"]:
            human.append(f"    FAIL {problem}")
    return _common.emit(payload, human, args.json)


if __name__ == "__main__":
    sys.exit(main())
