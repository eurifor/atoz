#!/usr/bin/env python
"""G3 - answer-set overlap against every other category.

Why this gate exists: two categories with the same answers are one category
twice. The player sees a new shelf label but plays the same round, and the
daily schedule loses variety. Jaccard is used because it punishes both "same
answers with a different name" and "same answers plus a few extras".

A declared child is exempt: a catalogue of bones is meant to sit inside body
parts, and the DAG is how the ontology says so on purpose.

Exit codes: 0 all overlaps inside the threshold, 1 any non-exempt overlap over
it, 2 usage/parse failure.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

import _common


def parse_atoz(path: str | Path) -> tuple[dict[str, list[str] | None], str | None]:
    """Best-effort read of the PROMPTS block in atoz.html.

    The file is JavaScript, not JSON, and categories written with the `entry()`
    helper put their answers in `entry([...], "hint")` instead of
    `accepted: [...]`. Both shapes are understood; anything else is reported as
    unparsed rather than guessed, because a wrong answer set would silently
    change an overlap verdict.
    """
    text = Path(path).read_text(encoding="utf-8", errors="replace")
    start = text.find("const PROMPTS")
    if start < 0:
        return {}, "no 'const PROMPTS' block found"
    end = text.find("\n];", start)
    block = text[start : end if end > 0 else len(text)]
    marks = [(m.start(), m.group(1)) for m in re.finditer(r'\bid:\s*"([a-z][a-z0-9-]*)"', block)]
    out: dict[str, list[str] | None] = {}
    for index, (pos, cid) in enumerate(marks):
        stop = marks[index + 1][0] if index + 1 < len(marks) else len(block)
        segment = block[pos:stop]
        # A prompt carries one array per letter, and a free-skip letter carries
        # an empty one. Taking only the first match would stop at `accepted: []`
        # and report a rich category as empty, so every array in the segment is
        # collected. Both the literal `accepted: [...]` shape and the compact
        # `entry([...], "hint")` helper are understood.
        bodies = re.findall(r"accepted:\s*\[([^\]]*)\]", segment)
        bodies += re.findall(r"entry\(\[([^\]]*)\]", segment)
        values: list[str] = []
        for body in bodies:
            values.extend(re.findall(r'"((?:[^"\\]|\\.)*)"', body))
        out[cid] = values or None
    return out, None


def check(candidates: list[str], categories_path: str, corpus: str, atoz: str | None, gates: dict) -> dict:
    """Return the overlap payload for the given candidates."""
    threshold = gates["g3"]["maxJaccard"]
    catalogue, parents = _common.load_catalogue(categories_path)
    sources: dict[str, str] = {}
    answers: dict[str, set[str]] = {}

    for cid in catalogue:
        path = Path(corpus) / f"{cid}.json"
        if path.exists():
            try:
                answers[cid] = _common.category_answers(_common.load_category(path))
                sources[cid] = str(path)
                continue
            except (OSError, ValueError):
                pass
        sources[cid] = "missing"

    skipped: list[str] = []
    if atoz:
        parsed, problem = parse_atoz(atoz)
        if problem:
            skipped.append(f"atoz.html: {problem}")
        for cid, values in parsed.items():
            if cid in answers and answers[cid]:
                continue
            if values:
                answers[cid] = _common.normalize_all(values)
                sources[cid] = "atoz.html"

    resolved_ids = {cid for cid, values in answers.items() if values}
    rows: list[dict] = []
    failures = 0
    loaded: dict[str, set[str]] = {}
    # Every catalogue id needs a source so a review can see what was NOT
    # compared. An unmeasured category that is silently dropped looks exactly
    # like a category with no overlap.
    for name in candidates:
        cat = _common.load_category(name)
        cid = cat.get("id") or Path(name).stem
        loaded[cid] = _common.category_answers(cat)
        sources[cid] = name
        resolved_ids.add(cid)
        parents.setdefault(cid, [p for p in (cat.get("parents") or []) if isinstance(p, str)])

    for cid, own in loaded.items():
        own_ancestors = _common.ancestors(cid, parents)
        worst = 0.0
        for other, theirs in answers.items():
            if other == cid or not theirs:
                continue
            score = _common.jaccard(own, theirs)
            exempt = bool(gates["g3"].get("exemptDeclaredAncestry", True)) and (
                other in own_ancestors or cid in _common.ancestors(other, parents)
            )
            shared = sorted(own & theirs)[:6]
            rows.append(
                {
                    "candidate": cid,
                    "other": other,
                    "jaccard": round(score, 3),
                    "exempt": exempt,
                    "shared": shared,
                    "source": sources.get(other, "unknown"),
                }
            )
            if not exempt:
                worst = max(worst, score)
        if worst > threshold:
            failures += 1

    offenders = [row for row in rows if not row["exempt"] and row["jaccard"] > threshold]
    every_id = sorted(set(catalogue) | set(loaded))
    unmeasured = [cid for cid in every_id if cid not in resolved_ids]
    payload = {
        "gate": "G3",
        "status": "FAIL" if failures else "PASS",
        "measured": f"worst non-exempt overlap {max((r['jaccard'] for r in rows if not r['exempt']), default=0):.2f}",
        "threshold": f"<= {threshold} Jaccard",
        "compared": len(resolved_ids),
        "unmeasured": unmeasured,
        "sources": {cid: sources.get(cid, "no answer set") for cid in every_id},
        "skipped": skipped,
        "offenders": offenders,
        "pairs": sorted(rows, key=lambda row: -row["jaccard"])[:25],
        "gates_source": gates["_source"],
    }
    return payload


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description=(
            "G3: compute Jaccard overlap between each candidate category and every "
            "other category (corpus files, optional atoz.html) and fail above the threshold."
        )
    )
    parser.add_argument("candidates", nargs="+", help="candidate category JSON files")
    parser.add_argument("--categories", default="lexicon/categories.yaml", help="categories.yaml (JSON document)")
    parser.add_argument("--corpus", default="data", help="directory holding <id>.json for existing categories")
    parser.add_argument("--atoz", default=None, help="path to atoz.html to read existing prompts from")
    _common.add_common_args(parser)
    args = parser.parse_args(argv)

    gates = _common.load_gates(args.gates)
    try:
        payload = check(args.candidates, args.categories, args.corpus, args.atoz, gates)
    except (OSError, ValueError, KeyError) as exc:
        print(f"overlap: {exc}", file=sys.stderr)
        return 2

    human = [f"G3 overlap - {payload['measured']} (threshold {payload['threshold']})"]
    for row in payload["offenders"]:
        human.append(f"  FAIL {row['candidate']} vs {row['other']}: {row['jaccard']} shared {', '.join(row['shared'])}")
    for row in [r for r in payload["pairs"] if r["exempt"]][:5]:
        human.append(f"  exempt {row['candidate']} vs {row['other']}: {row['jaccard']} (declared ancestry)")
    for note in payload["skipped"]:
        human.append(f"  note {note}")
    if payload["unmeasured"]:
        human.append(
            f"  note {len(payload['unmeasured'])} categories had no answer set and were not "
            "compared: " + ", ".join(payload["unmeasured"][:8])
            + ("..." if len(payload["unmeasured"]) > 8 else "")
        )
    return _common.emit(payload, human, args.json)


if __name__ == "__main__":
    sys.exit(main())
