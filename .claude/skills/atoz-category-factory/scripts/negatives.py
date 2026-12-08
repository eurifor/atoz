#!/usr/bin/env python
"""G4 - cross-category negatives.

Why this gate exists: a category is defined as much by what it refuses as by
what it accepts. If a candidate quietly accepts answers from unrelated
categories, its answer list has drifted from its boundary and a player will be
scored on the wrong thing. The check draws answers that belong elsewhere and
asks whether the candidate would accept them.

Sampling is seeded and sorted so the same category always faces the same
negatives; a test that changes its mind between runs cannot be argued with.

Exit codes: 0 rejection rate at or above the threshold, 1 below it, 2 usage.
"""

from __future__ import annotations

import argparse
import hashlib
import random
import sys
from pathlib import Path

import _common


def stable_seed(base: int, category_id: str) -> int:
    """A per-category seed that does not depend on PYTHONHASHSEED.

    random.Random(str) hashes with Python's randomised string hash, so the same
    id would pick different negatives in a different process. Hashing explicitly
    keeps a review reproducible months later.
    """
    digest = hashlib.sha256(f"{base}:{category_id}".encode("utf-8")).hexdigest()
    return int(digest[:12], 16)


def build_pool(corpus: str, exclude_ids: set[str], exclude_family: str | None) -> list[dict]:
    """Every (answer, category, family) row from the corpus, sorted for stability."""
    rows: list[dict] = []
    for path in sorted(Path(corpus).glob("*.json")):
        try:
            cat = _common.load_category(path)
        except (OSError, ValueError):
            continue
        cid = cat.get("id") or path.stem
        if cid in exclude_ids:
            continue
        family = cat.get("family")
        if exclude_family and family == exclude_family:
            continue
        for answer in sorted(_common.category_answers(cat)):
            rows.append({"answer": answer, "category": cid, "family": family})
    return rows


def check(candidate_path: str, corpus: str, gates: dict, exclude_family: bool,
          parents_by_id: dict[str, list[str]] | None = None) -> dict:
    """Draw negatives for one candidate and measure how many it would accept."""
    cat = _common.load_category(candidate_path)
    cid = cat.get("id") or Path(candidate_path).stem
    family = cat.get("family")
    accepted = _common.category_answers(cat)
    g4 = gates["g4"]

    # A declared child is meant to speak its parents' vocabulary: ap-math may
    # accept "sine" from mathematics for the same reason G3 exempts declared
    # ancestry. That is the ontology working, not the boundary drifting. The
    # relation runs both ways, exactly as it does in G3: a parent's answer set
    # is not "foreign" to the child that declares it, and a child's is not
    # foreign to the parent whose words it extends.
    tree = parents_by_id or {}
    kin = _common.ancestors(cid, tree)
    kin |= {other for other in tree if cid in _common.ancestors(other, tree)}
    exclude = {cid} | kin

    pool = build_pool(corpus, exclude, family if exclude_family else None)
    if exclude_family and len(pool) < g4["sampleSize"]:
        # Not enough distant rows to fill the sample: widen to any other
        # category and say so, rather than quietly shrinking the denominator.
        pool = build_pool(corpus, exclude, None)
    if not pool:
        return {
            "id": cid,
            "file": candidate_path,
            "status": "UNVERIFIED",
            "reason": "no other categories in the corpus to draw negatives from",
            "sampled": 0,
            "rejectionRate": None,
            "required": g4["minRejectionRate"],
            "seed": stable_seed(g4["seed"], cid),
        }

    rng = random.Random(stable_seed(g4["seed"], cid))
    size = min(g4["sampleSize"], len(pool))
    sample = rng.sample(pool, size)
    offenders = [row for row in sample if row["answer"] in accepted]
    rate = 1 - len(offenders) / size if size else 0.0
    return {
        "id": cid,
        "file": candidate_path,
        "status": "PASS" if rate >= g4["minRejectionRate"] else "FAIL",
        "excludedAncestors": sorted(kin),
        "sampled": size,
        "rejectionRate": round(rate, 4),
        "required": g4["minRejectionRate"],
        "seed": stable_seed(g4["seed"], cid),
        "offenders": [
            {"answer": row["answer"], "home": row["category"], "family": row["family"]}
            for row in offenders
        ],
        "pool": len(pool),
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description=(
            "G4: draw answers from other categories and measure the share the "
            "candidate wrongly accepts; fails below the rejection threshold."
        )
    )
    parser.add_argument("candidates", nargs="+", help="candidate category JSON files")
    parser.add_argument("--corpus", default="data", help="directory holding the other categories")
    parser.add_argument(
        "--categories",
        default="lexicon/categories.yaml",
        help="categories.yaml, read for declared parents that are not foreign answers (ignored when absent)",
    )
    parser.add_argument(
        "--exclude-family",
        action="store_true",
        help="draw only from other families (falls back to any category if the pool is too small)",
    )
    _common.add_common_args(parser)
    args = parser.parse_args(argv)

    gates = _common.load_gates(args.gates)
    # The catalogue is optional: a reviewer may be running this on a pack that
    # has no categories.yaml nearby. Without it, nothing is exempt as ancestry,
    # which is the stricter reading rather than a silent pass.
    parents_by_id: dict[str, list[str]] = {}
    if Path(args.categories).exists():
        try:
            _, parents_by_id = _common.load_catalogue(args.categories)
        except (OSError, ValueError) as exc:
            print(f"negatives: {exc}", file=sys.stderr)
            return 2
    rows: list[dict] = []
    failed = 0
    for name in args.candidates:
        try:
            row = check(name, args.corpus, gates, args.exclude_family, parents_by_id)
        except (OSError, ValueError) as exc:
            print(f"negatives: {exc}", file=sys.stderr)
            return 2
        if row["status"] == "FAIL":
            failed += 1
        rows.append(row)

    worst = min((row["rejectionRate"] for row in rows if row["rejectionRate"] is not None), default=None)
    payload = {
        "gate": "G4",
        "status": "FAIL" if failed else ("UNVERIFIED" if worst is None else "PASS"),
        "measured": "n/a" if worst is None else f"{worst * 100:.1f}% rejected",
        "threshold": f">= {gates['g4']['minRejectionRate'] * 100:.0f}% rejected",
        "gates_source": gates["_source"],
        "categories": rows,
    }

    human = [f"G4 negatives - {payload['measured']} (threshold {payload['threshold']})"]
    for row in rows:
        if row["status"] == "UNVERIFIED":
            human.append(f"  [UNVERIFIED] {row['id']}: {row['reason']}")
            continue
        human.append(
            f"  [{row['status']}] {row['id']}: {row['rejectionRate'] * 100:.1f}% of "
            f"{row['sampled']} foreign answers rejected (seed {row['seed']})"
        )
        for offender in row.get("offenders", []):
            human.append(f"    wrongly accepted: {offender['answer']} (belongs to {offender['home']})")
    return _common.emit(payload, human, args.json)


if __name__ == "__main__":
    sys.exit(main())
