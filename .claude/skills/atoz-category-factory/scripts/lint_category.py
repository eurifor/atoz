#!/usr/bin/env python
"""G1 - schema and data integrity for one or more category files.

Why this gate exists: every later gate assumes a well-formed file. A category
whose reveal is not one of its accepted answers, or whose B-answers start with
C, still scores as "playable" in a naive count while being broken in the game,
so those contradictions are caught here rather than discovered by a player.

Exit codes: 0 all files clean, 1 at least one error, 2 usage/parse failure.
"""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

import _common

ID_RE = re.compile(r"^[a-z][a-z0-9-]{1,40}$")
SUSPICIOUS_PUNCT = re.compile(r"[^a-z0-9 '\-]", re.IGNORECASE)


def lint_file(cat: dict, gates: dict) -> tuple[list[str], list[str]]:
    """Return (errors, warnings) for one category document."""
    errors: list[str] = []
    warnings: list[str] = []
    max_free_answers = gates["g2"]["freeSkipMaxValidAnswers"]

    for field in ("id", "title", "subtitle", "family", "parents", "status", "letters"):
        if field not in cat:
            errors.append(f"missing required field '{field}'")

    cid = cat.get("id")
    if isinstance(cid, str):
        if not ID_RE.match(cid):
            errors.append(f"id '{cid}' is not lowercase-with-hyphens (1-41 chars)")
    elif cid is not None:
        errors.append("id must be a string")

    title = cat.get("title")
    if isinstance(title, str):
        if not title.strip():
            errors.append("title is empty")
        if len(title) > 40:
            errors.append(f"title is {len(title)} chars (max 40): keep the shelf label short")
    elif title is not None:
        errors.append("title must be a string")

    subtitle = cat.get("subtitle")
    if isinstance(subtitle, str):
        if not subtitle.strip():
            errors.append("subtitle is empty")
        if len(subtitle) > 120:
            errors.append(f"subtitle is {len(subtitle)} chars (max 120)")
        # One sentence: at most one terminator, and only at the end. A subtitle
        # that spells out the whole rule set is a spec, not a scope note.
        body = subtitle.strip()
        inner = body[:-1] if body[-1:] in ".!?" else body
        if re.search(r"[.!?]", inner):
            errors.append("subtitle has more than one sentence")
    elif subtitle is not None:
        errors.append("subtitle must be a string")

    if cat.get("family") not in _common.FAMILIES:
        errors.append(f"family must be one of {', '.join(_common.FAMILIES)}")
    if cat.get("status") not in _common.STATUSES:
        errors.append(f"status must be one of {', '.join(_common.STATUSES)}")

    parents = cat.get("parents")
    if not isinstance(parents, list):
        errors.append("parents must be a list of category ids")
        parents = []
    else:
        for parent in parents:
            if not isinstance(parent, str) or not ID_RE.match(parent):
                errors.append(f"parent '{parent}' is not a category id")
        if cid in parents:
            errors.append("a category cannot be its own parent")

    free_skip = cat.get("freeSkipLetters")
    if not isinstance(free_skip, list):
        errors.append("freeSkipLetters must be a list")
        free_skip = []
    else:
        for letter in free_skip:
            if letter not in _common.LETTERS:
                errors.append(f"freeSkipLetters entry '{letter}' is not A-Z uppercase")

    reasons = cat.get("freeSkipReasons")
    if reasons is not None and not isinstance(reasons, dict):
        errors.append("freeSkipReasons must be an object keyed by letter")

    letters = cat.get("letters")
    if not isinstance(letters, dict):
        errors.append("letters must be an object keyed A-Z")
        return errors, warnings

    missing = [letter for letter in _common.LETTERS if letter not in letters]
    unknown = [key for key in letters if key not in _common.LETTERS]
    if missing:
        errors.append(f"missing letter keys: {', '.join(missing)}")
    if unknown:
        errors.append(f"unknown letter keys: {', '.join(map(str, unknown))}")

    seen: dict[str, str] = {}
    for letter in _common.LETTERS:
        entry = letters.get(letter)
        if entry is None:
            continue
        accepted = _common.letter_accepted(entry)
        is_free = letter in free_skip
        if not isinstance(entry, dict):
            errors.append(f"{letter}: entry must be an object")
            continue
        if not isinstance(entry.get("accepted", []), list):
            errors.append(f"{letter}: accepted must be a list")
            continue

        if not accepted and not is_free:
            errors.append(f"{letter}: no accepted answers and not declared free-skip")
        if is_free and len(accepted) > max_free_answers:
            errors.append(
                f"{letter}: free-skip but carries {len(accepted)} answer(s) "
                f"(max {max_free_answers} - a letter with an answer is played, not skipped)"
            )

        for clue in ("nudge", "hint", "reveal"):
            value = entry.get(clue)
            if is_free and not accepted:
                continue  # a free-skip letter with no answers may carry null clues
            if not isinstance(value, str) or not value.strip():
                errors.append(f"{letter}: {clue} is missing")

        local: dict[str, str] = {}
        for answer in accepted:
            if not isinstance(answer, str) or not answer.strip():
                errors.append(f"{letter}: empty or non-string answer {answer!r}")
                continue
            key = _common.normalize(answer)
            if not key:
                errors.append(f"{letter}: answer {answer!r} normalises to nothing")
                continue
            if not key.startswith(letter.lower()):
                errors.append(f"{letter}: answer {answer!r} does not start with {letter}")
            if key in local:
                errors.append(f"{letter}: duplicate answer {answer!r} (also {local[key]!r})")
            local[key] = answer
            if key in seen and seen[key] != letter:
                errors.append(
                    f"{letter}: answer {answer!r} already used at {seen[key]} - "
                    "one answer belongs to one letter"
                )
            seen.setdefault(key, letter)

            if len(answer) > 40:
                warnings.append(f"{letter}: answer {answer!r} is longer than 40 chars")
            if SUSPICIOUS_PUNCT.search(answer):
                warnings.append(f"{letter}: answer {answer!r} carries unusual punctuation")
            if key.startswith("the "):
                warnings.append(f"{letter}: answer {answer!r} leads with 'the'")

        reveal = entry.get("reveal")
        if isinstance(reveal, str) and reveal.strip() and accepted:
            if _common.normalize(reveal) not in _common.normalize_all(accepted):
                errors.append(f"{letter}: reveal {reveal!r} is not one of its accepted answers")

        if is_free:
            reason = entry.get("freeSkipReason") or (reasons or {}).get(letter)
            if not (isinstance(reason, str) and reason.strip()):
                errors.append(f"{letter}: free-skip needs a freeSkipReason (why no honest answer)")

    return errors, warnings


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description=(
            "G1: check category files for schema and data-integrity errors "
            "(ids, letters, clues, reveal-in-accepted, duplicates, free-skip reasons)."
        )
    )
    parser.add_argument("files", nargs="+", help="category JSON files to lint")
    _common.add_common_args(parser)
    args = parser.parse_args(argv)

    gates = _common.load_gates(args.gates)
    report: list[dict] = []
    ids: dict[str, str] = {}
    total_errors = 0
    total_warnings = 0
    unreadable = 0

    for name in args.files:
        try:
            cat = _common.load_category(name)
        except (OSError, ValueError) as exc:
            # An unreadable path is a usage error (exit 2), not a category that
            # failed the gate (exit 1): the file was never linted at all.
            report.append({"file": name, "id": None, "status": "FAIL", "errors": [str(exc)], "warnings": []})
            total_errors += 1
            unreadable += 1
            continue
        errors, warnings = lint_file(cat, gates)
        cid = cat.get("id")
        if isinstance(cid, str):
            if cid in ids:
                errors.append(f"id '{cid}' already used by {ids[cid]}")
            else:
                ids[cid] = name
        total_errors += len(errors)
        total_warnings += len(warnings)
        report.append(
            {
                "file": name,
                "id": cid,
                "status": "FAIL" if errors else "PASS",
                "errors": errors,
                "warnings": warnings,
            }
        )

    payload = {
        "gate": "G1",
        "status": "FAIL" if total_errors else "PASS",
        "measured": f"{len(report) - sum(1 for row in report if row['status'] == 'FAIL')}/{len(report)} files valid",
        "threshold": "0 errors",
        "counts": {"errors": total_errors, "warnings": total_warnings},
        "gates_source": gates["_source"],
        "files": report,
    }

    human = [f"G1 schema - {payload['measured']}, {total_errors} errors, {total_warnings} warnings"]
    for row in report:
        human.append(f"  [{'PASS' if row['status'] == 'PASS' else 'FAIL'}] {row['file']}")
        for err in row["errors"]:
            human.append(f"    ERROR {err}")
        for warn in row["warnings"]:
            human.append(f"    warn  {warn}")
    code = _common.emit(payload, human, args.json)
    return 2 if unreadable else code


if __name__ == "__main__":
    sys.exit(main())
