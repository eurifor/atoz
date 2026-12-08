"""Unit tests for the atoz-category-factory gate scripts.

Every test names the verdict it is protecting: a clean category must pass, and
each mutant fixture must fail for exactly the reason its name claims. That way a
future edit that loosens a gate breaks a specific test rather than quietly
shipping.

Run from the skill directory:
    python -m unittest discover -s scripts/tests -v
    python scripts/tests/test_scripts.py
"""

from __future__ import annotations

import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPTS = Path(__file__).resolve().parents[1]
SKILL = SCRIPTS.parent
FIX = Path(__file__).resolve().parent / "fixtures"
sys.path.insert(0, str(SCRIPTS))

import _common  # noqa: E402
import overlap  # noqa: E402

GATES = FIX / "gates.json"
GATES_STRICT = FIX / "gates-strict.json"
CATS = FIX / "categories.yaml"
CORPUS = FIX / "corpus"


def run(script: str, *args: object) -> subprocess.CompletedProcess:
    """Run one script the way a user would, from the skill directory."""
    return subprocess.run(
        [sys.executable, str(SCRIPTS / script), *[str(arg) for arg in args]],
        capture_output=True,
        text=True,
        cwd=str(SKILL),
    )


def payload(result: subprocess.CompletedProcess) -> dict:
    return json.loads(result.stdout)


class NormalizeTests(unittest.TestCase):
    def test_hyphen_and_space_are_the_same_answer(self):
        self.assertEqual(_common.normalize("Ice-Cream"), _common.normalize("ice cream"))

    def test_possessive_is_the_same_answer(self):
        self.assertEqual(_common.normalize("Adam's apple"), _common.normalize("adams apple"))

    def test_trailing_punctuation_is_dropped(self):
        self.assertEqual(_common.normalize("rock 'n' roll!"), _common.normalize("rock n roll"))

    def test_jaccard_ignores_order_and_empty(self):
        self.assertEqual(_common.jaccard({"a", "b"}, {"b", "a"}), 1.0)
        self.assertEqual(_common.jaccard(set(), {"a"}), 0.0)


class HelpTests(unittest.TestCase):
    def test_every_script_documents_itself(self):
        for script in (
            "lint_category.py",
            "overlap.py",
            "playability.py",
            "negatives.py",
            "sensitivity_screen.py",
            "report.py",
        ):
            with self.subTest(script=script):
                result = run(script, "--help")
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertIn("usage", result.stdout.lower())


class LintTests(unittest.TestCase):
    def test_clean_category_passes(self):
        result = run("lint_category.py", FIX / "clean.json", "--gates", GATES, "--json")
        self.assertEqual(result.returncode, 0, result.stdout)
        self.assertEqual(payload(result)["gate"], "G1")
        self.assertEqual(payload(result)["status"], "PASS")

    def test_duplicate_answer_fails(self):
        result = run("lint_category.py", FIX / "dup.json", "--gates", GATES)
        self.assertEqual(result.returncode, 1)
        self.assertIn("duplicate", result.stdout.lower())

    def test_reveal_outside_accepted_fails(self):
        result = run("lint_category.py", FIX / "reveal-bad.json", "--gates", GATES)
        self.assertEqual(result.returncode, 1)
        self.assertIn("reveal", result.stdout.lower())

    def test_free_skip_letter_with_an_answer_fails(self):
        # Owner policy: a letter with an answer is played and shows green, so a
        # free skip may never carry one. One answer is already a contradiction.
        result = run("lint_category.py", FIX / "freeskip-answer.json", "--gates", GATES)
        self.assertEqual(result.returncode, 1)
        self.assertIn("free-skip but carries 1 answer(s)", result.stdout)

    def test_missing_letter_fails(self):
        doc = json.loads((FIX / "clean.json").read_text(encoding="utf-8"))
        del doc["letters"]["Q"]
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "missing.json"
            path.write_text(json.dumps(doc), encoding="utf-8")
            result = run("lint_category.py", path, "--gates", GATES)
        self.assertEqual(result.returncode, 1)
        self.assertIn("missing letter keys: Q", result.stdout)

    def test_duplicate_ids_across_files_fail(self):
        result = run("lint_category.py", FIX / "clean.json", FIX / "corpus" / "fixtures-clean.json", "--gates", GATES)
        self.assertEqual(result.returncode, 1)
        self.assertIn("already used", result.stdout)


class PlayabilityTests(unittest.TestCase):
    def test_clean_category_is_playable(self):
        result = run("playability.py", FIX / "clean.json", "--gates", GATES, "--json")
        self.assertEqual(result.returncode, 0, result.stdout)
        row = payload(result)["categories"][0]
        self.assertEqual(row["playableLetters"], 26)
        self.assertEqual(row["totalAccepted"], 52)
        self.assertEqual(row["stars"], 1)

    def test_strict_thresholds_fail_a_shallow_category(self):
        result = run("playability.py", FIX / "clean.json", "--gates", GATES_STRICT)
        self.assertEqual(result.returncode, 1)
        self.assertIn("accepted answers", result.stdout)

    def test_lying_free_skip_fails_playability(self):
        result = run("playability.py", FIX / "freeskip-answer.json", "--gates", GATES)
        self.assertEqual(result.returncode, 1)
        self.assertIn("free-skip but has 1 answers", result.stdout)

    def test_thin_letters_stay_playable_instead_of_becoming_skips(self):
        # clean.json has two answers per letter: thin, but playable. Under the
        # "a letter with an answer is green" policy none of them is a skip.
        result = run("playability.py", FIX / "clean.json", "--gates", GATES, "--json")
        row = payload(result)["categories"][0]
        self.assertEqual(row["playableLetters"], 26)
        self.assertEqual(row["freeSkipLetters"], [])
        self.assertEqual(row["freeSkipWithAnswers"], [])


class AtozParseTests(unittest.TestCase):
    def test_both_prompt_shapes_parse(self):
        # Regression: taking only the first `accepted: [...]` match stopped at a
        # free-skip letter's empty array and reported the prompt as unanswered.
        parsed, problem = overlap.parse_atoz(FIX / "mini-atoz.html")
        self.assertIsNone(problem)
        self.assertEqual(parsed["alpha"], ["apple", "ant", "ball"])
        self.assertEqual(parsed["beta"], ["accordion", "alto", "banjo"])

    def test_missing_prompts_block_is_reported_not_guessed(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "empty.html"
            path.write_text("<html></html>", encoding="utf-8")
            parsed, problem = overlap.parse_atoz(path)
        self.assertEqual(parsed, {})
        self.assertIn("PROMPTS", problem)


class OverlapTests(unittest.TestCase):
    def test_near_duplicate_fails(self):
        result = run(
            "overlap.py", FIX / "near-dup.json",
            "--categories", CATS, "--corpus", CORPUS, "--gates", GATES, "--json",
        )
        self.assertEqual(result.returncode, 1, result.stdout)
        offenders = payload(result)["offenders"]
        self.assertEqual(offenders[0]["other"], "fixtures-clean")
        self.assertGreater(offenders[0]["jaccard"], 0.6)

    def test_declared_child_is_exempt(self):
        doc = json.loads((FIX / "near-dup.json").read_text(encoding="utf-8"))
        doc["parents"] = ["fixtures-clean"]
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "child.json"
            path.write_text(json.dumps(doc), encoding="utf-8")
            result = run(
                "overlap.py", path,
                "--categories", CATS, "--corpus", CORPUS, "--gates", GATES, "--json",
            )
        self.assertEqual(result.returncode, 0, result.stdout)
        self.assertEqual(payload(result)["offenders"], [])

    def test_unrelated_category_does_not_overlap(self):
        result = run(
            "overlap.py", FIX / "corpus" / "fixtures-other.json",
            "--categories", CATS, "--corpus", CORPUS, "--gates", GATES,
        )
        self.assertEqual(result.returncode, 0, result.stdout)


class NegativesTests(unittest.TestCase):
    def test_clean_category_rejects_foreign_answers(self):
        result = run("negatives.py", FIX / "clean.json", "--corpus", CORPUS, "--gates", GATES, "--json")
        self.assertEqual(result.returncode, 0, result.stdout)
        row = payload(result)["categories"][0]
        self.assertEqual(row["rejectionRate"], 1.0)
        self.assertGreaterEqual(row["sampled"], 40)

    def test_contaminated_category_fails(self):
        result = run("negatives.py", FIX / "contaminated.json", "--corpus", CORPUS, "--gates", GATES)
        self.assertEqual(result.returncode, 1)
        self.assertIn("wrongly accepted", result.stdout)

    def test_sampling_is_reproducible(self):
        first = run("negatives.py", FIX / "clean.json", "--corpus", CORPUS, "--gates", GATES, "--json")
        second = run("negatives.py", FIX / "clean.json", "--corpus", CORPUS, "--gates", GATES, "--json")
        self.assertEqual(payload(first)["categories"][0]["seed"], payload(second)["categories"][0]["seed"])


class SensitivityTests(unittest.TestCase):
    def test_hate_term_blocks(self):
        result = run("sensitivity_screen.py", FIX / "slur.json", "--gates", GATES)
        self.assertEqual(result.returncode, 1)
        self.assertIn("BLOCK", result.stdout)

    def test_personal_name_is_an_owner_decision_not_a_block(self):
        result = run("sensitivity_screen.py", FIX / "named.json", "--gates", GATES, "--json")
        self.assertEqual(result.returncode, 0, result.stdout)
        row = payload(result)["categories"][0]
        self.assertEqual(row["blocking"], [])
        self.assertTrue(any("personal-name" in finding["group"] for finding in row["needsOwner"]))

    def test_anatomy_in_a_body_category_is_allowlisted(self):
        result = run("sensitivity_screen.py", FIX / "anatomy.json", "--gates", GATES, "--json")
        self.assertEqual(result.returncode, 0, result.stdout)
        row = payload(result)["categories"][0]
        self.assertEqual(row["status"], "PASS")
        self.assertTrue(row["allowlisted"])


class ReportTests(unittest.TestCase):
    def test_report_is_written_with_an_honest_g6(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "review.md"
            result = run(
                "report.py", "--candidates", FIX / "clean.json",
                "--categories", CATS, "--corpus", CORPUS, "--gates", GATES,
                "--out", out, "--tests-passed",
            )
            self.assertEqual(result.returncode, 0, result.stdout)
            text = out.read_text(encoding="utf-8")
        self.assertIn("G6", text)
        self.assertIn("UNVERIFIED", text)  # no lexicon measurement was supplied
        self.assertIn("fixtures-clean", text)
        self.assertIn("SURVIVES", text)

    def test_report_json_shape(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "review.md"
            result = run(
                "report.py", "--candidates", FIX / "clean.json", FIX / "near-dup.json",
                "--categories", CATS, "--corpus", CORPUS, "--gates", GATES,
                "--out", out, "--json",
            )
            self.assertEqual(result.returncode, 0, result.stdout)
            data = payload(result)
        self.assertEqual([row["id"] for row in data["rejected"]], ["fixtures-neardup"])
        self.assertEqual(len(data["survivors"]), 1)
        self.assertEqual(data["g8"], "UNVERIFIED")
        self.assertEqual(data["scoreboard"][0]["rank"], 1)


if __name__ == "__main__":
    unittest.main(verbosity=2)
