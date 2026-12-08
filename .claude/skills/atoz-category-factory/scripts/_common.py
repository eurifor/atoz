"""Shared helpers for the AtoZ category factory gate scripts.

Why this module exists: every gate has to agree on what counts as "the same
answer". A player types "Ice Cream", "ice-cream" and "ice cream's" meaning the
same thing; if lint, overlap and negatives each normalise differently, a
duplicate is reported as clean by one gate and as a collision by another, and
the whole report stops being trustworthy. normalize() is therefore the single
definition of answer identity used by every script in this directory.

Standard library only, Python 3.10, Windows-safe paths.
"""

from __future__ import annotations

import json
import re
import unicodedata
from pathlib import Path

LETTERS = list("ABCDEFGHIJKLMNOPQRSTUVWXYZ")
FAMILIES = ("type", "theme", "place", "attribute")
STATUSES = ("pilot", "needs-review", "existing")

# Defaults mirror gates.json. They live here as well so a script still runs (and
# a test still passes) when the skill is copied somewhere without that file —
# but gates.json always wins when present, and --gates always wins over both.
DEFAULT_GATES = {
    "g2": {
        "minPlayableLetters": 22,
        "playableLetterMinAccepted": 1,
        "maxFreeSkipLetters": 4,
        "freeSkipMaxValidAnswers": 0,
        "minTotalAccepted": 25,
    },
    "g3": {"maxJaccard": 0.6, "exemptDeclaredAncestry": True},
    "g4": {"sampleSize": 50, "minRejectionRate": 0.99, "seed": 20240101},
    "g7": {"depthFor2Stars": 3, "depthFor3Stars": 6},
}


def skill_root() -> Path:
    """Directory of the skill itself (the parent of scripts/)."""
    return Path(__file__).resolve().parents[1]


def load_gates(path: str | None = None) -> dict:
    """Load thresholds, merging gates.json over the built-in defaults.

    The merge is shallow per gate so a gates.json that only overrides one number
    keeps every other default. `_source` is reported so a review can say which
    numbers were actually used.
    """
    target = Path(path) if path else skill_root() / "gates.json"
    raw: dict = {}
    if target.exists():
        raw = json.loads(target.read_text(encoding="utf-8"))
    merged = {
        gate: {**DEFAULT_GATES[gate], **(raw.get(gate) or {})}
        for gate in DEFAULT_GATES
    }
    merged["_source"] = str(target) if target.exists() else "built-in defaults"
    return merged


def normalize(text: object) -> str:
    """Canonical form of an answer, used for every comparison.

    Lowercased, NFKC-folded, apostrophes dropped (so "adam's apple" and
    "adams apple" are one answer), hyphens and slashes treated as spaces
    ("ice-cream" == "ice cream"), other punctuation removed, whitespace
    collapsed. Digits are kept: "area 51" is a different answer from "area".
    """
    s = unicodedata.normalize("NFKC", str(text if text is not None else ""))
    s = s.lower().strip()
    s = s.replace("\u2019", "'").replace("\u2018", "'")
    s = s.replace("'", "")
    s = re.sub(r"[-\u2010-\u2015_/\\]", " ", s)
    s = re.sub(r"[^\w\s]", " ", s)
    s = re.sub(r"\s+", " ", s)
    return s.strip()


def normalize_all(items) -> set[str]:
    """Normalised set of a list of answer strings, empty strings dropped."""
    out = set()
    for item in items or []:
        key = normalize(item)
        if key:
            out.add(key)
    return out


def letter_accepted(entry: object) -> list:
    """The accepted[] list of a letter entry, tolerating a malformed entry."""
    if not isinstance(entry, dict):
        return []
    accepted = entry.get("accepted")
    return accepted if isinstance(accepted, list) else []


def category_answers(category: dict) -> set[str]:
    """Every accepted answer of a category, normalised."""
    out: set[str] = set()
    letters = category.get("letters") or {}
    if not isinstance(letters, dict):
        return out
    for entry in letters.values():
        out |= normalize_all(letter_accepted(entry))
    return out


def load_category(path: str | Path) -> dict:
    """Read one category file. Raises ValueError with the path on bad JSON."""
    p = Path(path)
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        raise ValueError(f"{p}: not valid JSON ({exc})") from exc


def load_catalogue(path: str | Path) -> tuple[dict[str, dict], dict[str, list[str]]]:
    """Read categories.yaml (a JSON document) into (by-id, parents-by-id).

    Shared by G3 and G4 so both gates agree on what a declared parent is.
    """
    doc = json.loads(Path(path).read_text(encoding="utf-8"))
    by_id: dict[str, dict] = {}
    parents: dict[str, list[str]] = {}
    for cat in doc.get("categories") or []:
        cid = cat.get("id")
        if not isinstance(cid, str):
            continue
        by_id[cid] = cat
        parents[cid] = [p for p in (cat.get("parents") or []) if isinstance(p, str)]
    return by_id, parents


def jaccard(a: set[str], b: set[str]) -> float:
    """Overlap of two answer sets. Empty vs empty is 0, not a perfect match."""
    if not a or not b:
        return 0.0
    union = a | b
    return len(a & b) / len(union)


def ancestors(category_id: str, parents_by_id: dict[str, list[str]]) -> set[str]:
    """Transitive parents of a category, for the G3 ancestry exemption.

    A declared child is allowed to overlap its parent (a catalogue of bones is
    meant to sit inside body parts); an undeclared near-duplicate is not.
    """
    seen: set[str] = set()
    stack = list(parents_by_id.get(category_id, []) or [])
    while stack:
        node = stack.pop()
        if node in seen or node == category_id:
            continue
        seen.add(node)
        stack.extend(parents_by_id.get(node, []) or [])
    return seen


def emit(payload: dict, human: list[str], as_json: bool) -> int:
    """Print one machine object or a short human summary, and return the code."""
    payload.setdefault("status", "PASS" if not payload.get("failed") else "FAIL")
    if as_json:
        print(json.dumps(payload, ensure_ascii=False, indent=2))
    else:
        for line in human:
            print(line)
    return 0 if payload["status"] == "PASS" else 1


def add_common_args(parser) -> None:
    """The two flags every gate script shares."""
    parser.add_argument(
        "--gates",
        default=None,
        help="path to gates.json (default: ../gates.json next to this script)",
    )
    parser.add_argument(
        "--json",
        action="store_true",
        help="print one JSON object instead of a human summary",
    )
