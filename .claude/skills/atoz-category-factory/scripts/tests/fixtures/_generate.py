"""Regenerate the test fixtures. Not imported by the tests.

The fixtures are generated rather than hand-kept so that the clean category
covers all 26 letters (the gates care about letters, not averages) and so every
mutant differs from it in exactly one way - a duplicate, a bad reveal, a lying
free-skip - which is what makes each test say something specific.

Run from the skill directory: python scripts/tests/fixtures/_generate.py
"""

from __future__ import annotations

import json
from pathlib import Path

HERE = Path(__file__).resolve().parent

WORDS = {
    "A": ["apple", "ant"], "B": ["ball", "bat"], "C": ["cat", "car"], "D": ["dog", "drum"],
    "E": ["egg", "ear"], "F": ["fish", "fan"], "G": ["goat", "gate"], "H": ["hat", "hen"],
    "I": ["ice", "ink"], "J": ["jam", "jar"], "K": ["key", "kite"], "L": ["lamp", "lion"],
    "M": ["map", "moon"], "N": ["nest", "nail"], "O": ["owl", "oven"], "P": ["pot", "pen"],
    "Q": ["queen", "quilt"], "R": ["ring", "rope"], "S": ["sun", "sock"], "T": ["tree", "tent"],
    "U": ["umbrella", "urn"], "V": ["van", "vase"], "W": ["wolf", "wall"], "X": ["xylophone", "xenon"],
    "Y": ["yarn", "yak"], "Z": ["zebra", "zip"],
}


def letters(words=None):
    words = words or WORDS
    return {
        letter: {
            "accepted": list(values),
            "nudge": values[0],
            "hint": "a fixture word",
            "reveal": values[0],
        }
        for letter, values in words.items()
    }


def write(name, data):
    text = json.dumps(data, indent=2, ensure_ascii=False) + "\n"
    target = HERE / name
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(text, encoding="utf-8")


def category(cid, title, family, letters_map, parents=None, free_skip=None, status="needs-review"):
    return {
        "id": cid,
        "title": title,
        "subtitle": f"Fixture category {title.lower()}.",
        "family": family,
        "parents": parents or [],
        "status": status,
        "freeSkipLetters": free_skip or [],
        "letters": letters_map,
    }


clean = category("fixtures-clean", "Fixture clean", "type", letters())
write("clean.json", clean)
write("corpus/fixtures-clean.json", clean)

# Same answers with six replaced: ~0.7 Jaccard against clean.
near = dict(WORDS)
near["A"] = ["apricot", "anchor"]
near["B"] = ["barrel", "beacon"]
near["C"] = ["castle", "candle"]
near_words = {letter: list(values) for letter, values in near.items()}
write("near-dup.json", category("fixtures-neardup", "Fixture near dup", "theme", letters(near_words)))

# A different family with disjoint answers, for negatives and overlap.
other_words = {letter: [f"{letter.lower()}ather", f"{letter.lower()}eacon"] for letter in WORDS}
other = category("fixtures-other", "Fixture other", "attribute", letters(other_words))
write("corpus/fixtures-other.json", other)

dup = json.loads(json.dumps(clean))
dup["id"] = "fixtures-dup"
dup["letters"]["B"]["accepted"] = ["ball", "bat", "Ball"]
write("dup.json", dup)

bad_reveal = json.loads(json.dumps(clean))
bad_reveal["id"] = "fixtures-reveal"
bad_reveal["letters"]["R"]["reveal"] = "rocket"
write("reveal-bad.json", bad_reveal)

lying = json.loads(json.dumps(clean))
lying["id"] = "fixtures-freeskip"
lying["freeSkipLetters"] = ["Q", "X", "Y"]
for letter in ("Q", "X", "Y"):
    lying["letters"][letter] = {"accepted": [], "nudge": None, "hint": None, "reveal": None,
                                "freeSkipReason": "fixture: no honest answer"}
lying["letters"]["X"]["accepted"] = ["xylophone", "xenon", "xerus"]
write("freeskip-answer.json", lying)

screened = json.loads(json.dumps(clean))
screened["id"] = "fixtures-screen"
screened["letters"]["N"]["accepted"] = ["nest", "nazi"]
screened["letters"]["N"]["reveal"] = "nest"
write("slur.json", screened)

named = json.loads(json.dumps(clean))
named["id"] = "fixtures-named"
named["letters"]["J"]["accepted"] = ["jam", "John Smith"]
named["letters"]["J"]["reveal"] = "jam"
write("named.json", named)

anatomy = json.loads(json.dumps(clean))
anatomy["id"] = "body"
anatomy["title"] = "Body"
anatomy["subtitle"] = "Parts of the human body."
anatomy["letters"]["B"]["accepted"] = ["ball", "nipple"]
anatomy["letters"]["B"]["reveal"] = "ball"
write("anatomy.json", anatomy)

contaminated = json.loads(json.dumps(clean))
contaminated["id"] = "fixtures-contaminated"
contaminated["letters"]["A"]["accepted"] = ["apple", "aather"]
contaminated["letters"]["Z"]["accepted"] = ["zebra", "zeacon"]
write("contaminated.json", contaminated)

write("categories.yaml", {
    "version": 1,
    "families": {"type": "kind", "theme": "context", "place": "geography", "attribute": "quality"},
    "categories": [
        {"id": "fixtures-clean", "title": "Fixture clean", "family": "type", "parents": [], "status": "pilot"},
        {"id": "fixtures-other", "title": "Fixture other", "family": "attribute", "parents": [], "status": "pilot"},
    ],
})

write("gates.json", {
    "version": 1,
    "g2": {"minPlayableLetters": 22, "playableLetterMinAccepted": 1, "maxFreeSkipLetters": 4,
           "freeSkipMaxValidAnswers": 2, "minTotalAccepted": 25},
    "g3": {"maxJaccard": 0.6},
    "g4": {"sampleSize": 40, "minRejectionRate": 0.99, "seed": 7},
    "g7": {"depthFor2Stars": 3, "depthFor3Stars": 6},
})

write("gates-strict.json", {
    "version": 1,
    "g2": {"minPlayableLetters": 22, "playableLetterMinAccepted": 2, "maxFreeSkipLetters": 1,
           "freeSkipMaxValidAnswers": 2, "minTotalAccepted": 60},
    "g3": {"maxJaccard": 0.2},
    "g4": {"sampleSize": 10, "minRejectionRate": 0.99, "seed": 7},
    "g7": {"depthFor2Stars": 3, "depthFor3Stars": 6},
})

print("fixtures written to", HERE)
