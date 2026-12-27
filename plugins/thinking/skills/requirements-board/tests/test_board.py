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
        self.write("cards/cards.feature", "Feature: Cards\n  Scenario: Add a card\n    Then a")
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


MOVE_MONEY = """Feature: Transfers
  Background:
    Given bank:main is open

  Scenario: Move money
    Given cust:ana holds exactly these accounts:
      | account      | bal      |
      | acct:savings | bal:$100 |
      | acct:bills   | bal:$25  |
    And cust:ben holds exactly these accounts:
      | account  | bal     |
      | acct:ben | bal:$10 |
    When cust:ana moves amt:$40 from acct:savings to acct:bills
    Then cust:ana holds exactly these accounts:
      | account      | bal     |
      | acct:savings | bal:$60 |
      | acct:bills   | bal:$65 |
    And cust:ben still holds exactly these accounts:
      | account | bal |
      | acct:ben | bal:$10 |
    And page:transfer shows msg:"They sent it: ref:9 is still on its way"
    But bank:main still is open

  Scenario Outline: Refuse a transfer
    Given acct:savings has bal:<start>
    When cust:ana moves <amount> from acct:savings to acct:bills
    Then page:transfer shows "<reason>"
    And acct:savings still has bal:<start>

    Examples:
      | start    | amount   | reason           |
      | bal:$100 | amt:$140 | Not enough money |
"""
PREFIXES = ["cust:", "acct:", "bal:", "amt:", "page:", "msg:", "bank:<bank> is open"]


class FaultTest(unittest.TestCase):
    def faults(self, text, terms=()):
        return board.find_faults([board.parse_feature(text, "a.feature")], [{"term": t, "means": "m"} for t in terms])

    def faults_in_steps(self, *steps):
        return self.faults("Feature: A\n  Scenario: S\n" + "\n".join(f"    {step}" for step in steps))

    def assert_one_fault(self, expected, faults):
        self.assertEqual(1, len(faults), faults)
        self.assertRegex(faults[0], expected)

    def test_sound_scenarios_have_no_faults(self):
        self.assertEqual([], self.faults(MOVE_MONEY, PREFIXES))

    def test_a_scenario_needs_a_then_that_is_a_change(self):
        self.assert_one_fault("'S' .*no Then", self.faults_in_steps("Given door b", "When c", "Then door still b"))
        self.assert_one_fault("'S' .*no Then", self.faults_in_steps("Given door b", "When c"))

    def test_a_still_line_repeats_a_given(self):
        self.assert_one_fault("'door still c'", self.faults_in_steps("Given door b", "When x", "Then y", "And door still c"))

    def test_a_still_line_repeats_the_table_of_its_given(self):
        self.assert_one_fault("'ben still has:'", self.faults(MOVE_MONEY.replace("cust:ben still holds exactly these accounts", "ben still has").replace(
            "cust:ben holds exactly these accounts", "ben has").replace("| acct:ben | bal:$10 |\n    And", "| acct:ben | bal:$11 |\n    And")))

    def test_a_still_line_can_repeat_the_background_of_its_own_rule_only(self):
        text = """Feature: A
  Rule: One
    Background:
      Given door b
    Scenario: S
      When x
      Then y
      And door still b
  Rule: Two
    Scenario: Other
      When x
      Then y
      And door still b
"""
        self.assert_one_fault("'Other'", self.faults(text))

    def test_still_as_a_name_or_an_adjective_is_not_a_still_line(self):
        self.assertEqual([], self.faults_in_steps("When x", "Then page:a shows image:still", "And page:a shows a still picture"))

    def test_a_then_that_repeats_a_given_needs_still(self):
        self.assert_one_fault("'door b' .*still", self.faults_in_steps("Given door b", "When x", "Then y", "And door b"))

    def test_a_scenario_has_one_when(self):
        self.assert_one_fault("2 When steps", self.faults_in_steps("When x", "And y", "Then z"))

    def test_steps_have_no_pronouns(self):
        self.assert_one_fault("'its' .*'a has its b'", self.faults_in_steps("When x", "Then a has its b", "And c has its d"))
        self.assertEqual([], self.faults_in_steps("When x opens team:it", 'Then a shows "it"', "And a has <their name> and an it-list"))
        self.assertEqual([], self.faults_in_steps("When x", "Then a reads", '"""', "Given it is theirs", '"""'))

    def test_each_prefix_missing_from_the_legend_is_named_once(self):
        faults = self.faults(MOVE_MONEY, [t for t in PREFIXES if t not in ("amt:", "acct:")])
        self.assertEqual(2, len(faults), faults)
        self.assertRegex(faults[0], "'Move money' uses 'acct:'")

    def test_web_addresses_and_boards_without_terms_need_no_prefix(self):
        steps = "Feature: A\n  Scenario: S\n    When cust:ana opens https://a.b/c:d\n    Then x\n"
        self.assertEqual([], self.faults(steps))
        self.assertEqual([], self.faults(steps, ["cust:"]))

    def test_building_a_board_prints_the_faults(self):
        with tempfile.TemporaryDirectory() as temporary:
            folder = Path(temporary)
            (folder / "a.feature").write_text("Feature: A\n  Scenario: S\n    When x\n")
            printed = io.StringIO()
            with contextlib.redirect_stdout(printed):
                self.assertEqual(1, board.build(folder, folder / "out"))
            self.assertIn("warning: a.feature: 'S' has no Then", printed.getvalue())


if __name__ == "__main__":
    unittest.main()
