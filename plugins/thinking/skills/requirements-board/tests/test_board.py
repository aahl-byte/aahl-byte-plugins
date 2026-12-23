import contextlib
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))
import board

ACCOUNTS = '''@money
Feature: Accounts
  An account holds money.

  Background:
    Given cust:ana holds acct:savings

  # a note to the author
  Scenario: Withdraw money
    When cust:ana withdraws amt:$40 from acct:savings
    Then acct:savings has bal:$60

  @slow
  Rule: Closing
    A closed account keeps its history.

    Scenario Outline: Close an account
      When cust:ana closes <account>
      Then msg:letter reads
        """
        Scenario: this is letter text
        """

      Examples:
        | account      |
        | acct:savings |
'''


class BoardTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.folder = Path(temporary.name) / "bank"
        self.write("accounts.feature", ACCOUNTS)

    def write(self, file, text):
        path = self.folder / file
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text)

    def read(self):
        return board.read_board(self.folder)

    def feature(self):
        return self.read()[0]["categories"][0]["features"][0]

    def answers(self, saved):
        file = self.folder / "answers.jsonl"
        file.write_text("\n".join(json.dumps(doc) for doc in saved))
        printed = io.StringIO()
        with contextlib.redirect_stdout(printed):
            board.answers(self.folder, file)
        return printed.getvalue()

    def test_a_folder_without_board_yaml_shows_every_scenario_under_its_rule(self):
        data, warnings = self.read()
        self.assertEqual(([], "Bank requirements", 2), (warnings, data["title"], data["total"]))
        self.assertEqual([("", ["Withdraw money"]), ("Closing", ["Close an account"])],
                         [(g["title"], [s["title"] for s in g["scenarios"]]) for g in self.feature()["groups"]])

    def test_backgrounds_and_rule_prose_are_shown_for_an_answer(self):
        feature = self.feature()
        self.assertEqual("Background:\n  Given cust:ana holds acct:savings", feature["backgrounds"][0]["text"])
        self.assertEqual("An account holds money.\nClosing: A closed account keeps its history.", feature["description"]["text"])

    def test_scenario_text_keeps_doc_strings_and_leaves_out_tags_and_comments(self):
        withdraw, close = board.scenarios_of(self.feature())
        self.assertTrue(withdraw["text"].endswith("has bal:$60"))
        self.assertIn("Scenario: this is letter text", close["text"])
        self.assertTrue(close["text"].endswith("| acct:savings |"))

    def test_scenarios_and_files_left_out_of_board_yaml_still_show_with_a_warning(self):
        self.write("cards/cards.feature", "Feature: Cards\n  Scenario: Add a card\n    Given a")
        self.write("board.yaml", "categories:\n- name: Money\n  features:\n  - file: accounts.feature\n    use_cases:\n      Spend: [Withdraw money]\n")
        data, warnings = self.read()
        self.assertEqual(["Money", "Not placed yet"], [c["name"] for c in data["categories"]])
        self.assertEqual(["Spend", "Not grouped yet"], [g["title"] for g in data["categories"][0]["features"][0]["groups"]])
        self.assertEqual(2, len(warnings))

    def test_two_cards_never_share_a_saved_answer(self):
        self.write("accounts.feature", ACCOUNTS + "\n  Scenario: Withdraw, money!\n    Given a\n")
        with self.assertRaisesRegex(board.SpecError, "rename one"):
            self.read()

    def test_titles_in_other_alphabets_get_their_own_ids(self):
        self.assertNotEqual(board.slug("Снять деньги"), board.slug("Закрыть счёт"))
        self.assertRegex(board.slug("Снять"), "^[a-z0-9-]+$")

    def test_an_answer_counts_only_for_the_text_it_judged(self):
        withdraw, close = board.scenarios_of(self.feature())
        saved = lambda card_id, text, verdict: {"id": card_id, "data": {"requirement": "R", "verdict": verdict, "note": "why", "text": text}}
        printed = self.answers([saved(withdraw["id"], withdraw["text"], "accept"), saved(close["id"], "older text", "deny"), saved("gone", "x", "accept")])
        self.assertIn("Accepted: 1\n  Accounts > Withdraw money: why", printed)
        self.assertIn("waiting again: 1\n  Accounts > Close an account (was deny): why", printed)
        self.assertIn("No answer yet: 2", printed)
        self.assertIn("renamed or removed: 1\n  R (was accept): why", printed)


if __name__ == "__main__":
    unittest.main()
