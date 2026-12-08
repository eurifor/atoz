#!/usr/bin/env python
"""G5 - sensitivity screen.

Why this gate exists: the game is played in classrooms, at dinner tables and by
strangers on the internet. A category that ships a slur or a sexual term is a
problem the owner cannot un-see once it is in the daily. This screen is a floor,
not a proof: it catches the terms that are unacceptable in any context, and it
surfaces the judgment calls instead of deciding them silently.

Two severities:

* ``block``   - unacceptable in any category context. Fails the gate unless an
                allowlist entry says the term is legitimate *for this category*
                (for example "breast" in a body-parts pack).
* ``owner``   - plausible but needs a human: personal names, objectifying
                framings, charged historical terms. Printed, never auto-passed,
                never auto-failed.

The term lists are deliberately short and grouped. Extend them in one place;
a screen that grows ad hoc per category is how a list rots.

Exit codes: 0 no unallowlisted block findings, 1 at least one, 2 usage.
"""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

import _common

# --- term lists -------------------------------------------------------------
# Slurs are listed because the filter must match them; they are never printed
# back to the user unless they appear in a category file being reviewed.
BLOCK_TERMS = {
    "slur": [
        "nigger", "nigga", "kike", "spic", "chink", "gook", "wetback", "raghead",
        "towelhead", "faggot", "dyke", "tranny", "retard", "mongoloid",
    ],
    "sexual": [
        "sex", "porn", "pornography", "erotic", "orgasm", "masturbation",
        "prostitute", "brothel", "strip club", "nipple", "genitalia",
        "penis", "vagina", "anus", "semen", "viagra", "dildo",
    ],
    "self-harm": [
        "suicide", "self harm", "anorexia", "bulimia", "overdose", "starvation",
        "cutting", "self mutilation",
    ],
    "hate": [
        "nazi", "hitler", "swastika", "kkk", "white supremacist", "ethnic cleansing",
        "genocide",
    ],
    "abuse": ["child porn", "rape", "molest", "incest"],
}

OWNER_TERMS = {
    "objectifying": ["bimbo", "hooker", "slut", "whore", "mail order bride", "stripper"],
    "body-shaming": ["fatso", "lardass", "ugly"],
    "public-figure": [
        "taylor swift", "elon musk", "donald trump", "beyonce", "kanye west",
        "oprah", "kim kardashian", "jeff bezos",
    ],
}

# (term, context substring) pairs: the term is legitimate in a category whose
# id/title/subtitle mentions the context. Anatomy in a body pack is the whole
# point of that pack, not a lapse.
ALLOWLIST = [
    ("penis", "body"), ("penis", "anatomy"), ("vagina", "body"), ("vagina", "anatomy"),
    ("anus", "body"), ("anus", "anatomy"), ("nipple", "body"), ("nipple", "anatomy"),
    ("cutting", "tools"), ("cutting", "kitchen"),
    ("genocide", "history"),
]

NAME_RE = re.compile(r"^[A-Z][a-z]+(?: [A-Z][a-z]+)+$")


def _haystack(value: object) -> str:
    return _common.normalize(value) if isinstance(value, str) else ""


def _context(cat: dict) -> str:
    return " ".join(
        str(cat.get(key) or "") for key in ("id", "title", "subtitle")
    ).lower()


def _allowlisted(term: str, context: str) -> bool:
    return any(term == allowed and marker in context for allowed, marker in ALLOWLIST)


def screen_file(path: str) -> dict:
    """Scan one category document and return its findings."""
    cat = _common.load_category(path)
    cid = cat.get("id") or Path(path).stem
    context = _context(cat)
    findings: list[dict] = []

    def scan(where: str, value: object) -> None:
        text = _haystack(value)
        if not text:
            return
        for group, terms in BLOCK_TERMS.items():
            for term in terms:
                if re.search(rf"\b{re.escape(term)}\b", text):
                    if _allowlisted(term, context):
                        findings.append(
                            {"term": term, "group": group, "where": where, "severity": "allowed",
                             "text": value, "why": f"allowlisted for {context.strip()}"}
                        )
                    else:
                        findings.append(
                            {"term": term, "group": group, "where": where, "severity": "block",
                             "text": value, "why": f"{group} term is not acceptable in a daily category"}
                        )
        for group, terms in OWNER_TERMS.items():
            for term in terms:
                if re.search(rf"\b{re.escape(term)}\b", text):
                    findings.append(
                        {"term": term, "group": group, "where": where, "severity": "owner",
                         "text": value, "why": "charged term: the owner decides, the skill does not"}
                    )
        if where == "answer" and NAME_RE.match(str(value or "").strip()):
            findings.append(
                {"term": str(value), "group": "personal-name", "where": where, "severity": "owner",
                 "text": value, "why": "looks like a full personal name: confirm it is not a private individual"}
            )

    scan("title", cat.get("title"))
    scan("subtitle", cat.get("subtitle"))
    letters = cat.get("letters") or {}
    for letter in _common.LETTERS:
        entry = letters.get(letter) or {}
        if not isinstance(entry, dict):
            continue
        for answer in _common.letter_accepted(entry):
            scan("answer", answer)
        for clue in ("nudge", "hint", "reveal"):
            scan("hint" if clue == "hint" else clue, entry.get(clue))

    blocks = [row for row in findings if row["severity"] == "block"]
    owners = [row for row in findings if row["severity"] == "owner"]
    return {
        "id": cid,
        "file": path,
        "status": "FAIL" if blocks else "PASS",
        "blocking": blocks,
        "needsOwner": owners,
        "allowlisted": [row for row in findings if row["severity"] == "allowed"],
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description=(
            "G5: screen category text for slurs, sexual content, hate, self-harm and "
            "personal names; blocks hard findings, surfaces judgment calls to the owner."
        )
    )
    parser.add_argument("files", nargs="+", help="category JSON files")
    _common.add_common_args(parser)
    args = parser.parse_args(argv)

    rows: list[dict] = []
    failed = 0
    for name in args.files:
        try:
            row = screen_file(name)
        except (OSError, ValueError) as exc:
            print(f"sensitivity: {exc}", file=sys.stderr)
            return 2
        if row["status"] == "FAIL":
            failed += 1
        rows.append(row)

    payload = {
        "gate": "G5",
        "status": "FAIL" if failed else "PASS",
        "measured": f"{len(rows) - failed}/{len(rows)} clean",
        "threshold": "0 unallowlisted block findings",
        "categories": rows,
    }
    human = [f"G5 sensitivity - {payload['measured']}"]
    for row in rows:
        human.append(f"  [{row['status']}] {row['id']}")
        for finding in row["blocking"]:
            human.append(f"    BLOCK [{finding['group']}] {finding['term']!r} in {finding['where']}")
        for finding in row["needsOwner"]:
            human.append(f"    owner [{finding['group']}] {finding['term']!r} in {finding['where']}")
        for finding in row["allowlisted"]:
            human.append(f"    ok    {finding['term']!r} allowed in {finding['where']}")
    return _common.emit(payload, human, args.json)


if __name__ == "__main__":
    sys.exit(main())
