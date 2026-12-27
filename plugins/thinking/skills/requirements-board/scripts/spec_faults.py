"""Faults in Gherkin steps that a script can find without knowing what the steps mean."""
import re
from dataclasses import dataclass, field
from itertools import chain

DOC_STRING = re.compile(r'^\s*("""|```)')
STEP = re.compile(r"^\s*(Given|When|Then|And|But|\*)\s+(.*?)\s*$")
EXAMPLES = re.compile(r"^\s*(Examples|Scenarios):")
CELL_BORDER = re.compile(r"(?<!\\)\|")
QUOTED = re.compile(r'"[^"]*"|“[^”]*”|`[^`]*`|<[^<>]*>')
WEB_ADDRESS = re.compile(r"\bhttps?://\S+")
STILL = re.compile(r"(?<![\w:/.-])(?<!^a )(?<!\sa )(?<!\sthe )still(?![\w:/-])")
PRONOUN = re.compile(r"(?<![\w:/.-])(it|its|they|them|their|he|him|his|she|her)(?![\w:/-])")
PREFIX = re.compile(r"(?<![\w:/.-])([a-z][a-z0-9_-]*:)(?=[^\s:])")
TERM_PREFIX = re.compile(r"[a-z][a-z0-9_-]*:")


@dataclass
class Step:
    phase: str
    text: str
    table: list[list[str]] = field(default_factory=list)
    doc_string: list[str] = field(default_factory=list)

    def states(self, text: str, other: "Step") -> bool:
        return (text, self.table, self.doc_string) == (other.text, other.table, other.doc_string)


def cells_of(row: str) -> list[str]:
    return [cell.strip() for cell in CELL_BORDER.split(row.strip())[1:-1]]


def read_steps(text: str) -> tuple[list[Step], list[list[str]]]:
    """The steps of one scenario or background, with And and But under the phase they continue, and its example rows."""
    steps, examples = [], []
    phase, fence, in_examples = "Given", None, False
    for line in text.splitlines()[1:]:
        mark = DOC_STRING.match(line)
        if fence:
            if mark and mark[1] == fence:
                fence = None
            elif steps:
                steps[-1].doc_string.append(line.strip())
        elif mark:
            fence = mark[1]
        elif EXAMPLES.match(line):
            in_examples = True
        elif line.lstrip().startswith("|"):
            if in_examples:
                examples.append(cells_of(line))
            elif steps:
                steps[-1].table.append(cells_of(line))
        elif found := STEP.match(line):
            word, sentence = found.groups()
            phase = word if word in ("Given", "When", "Then") else phase
            steps.append(Step(phase, " ".join(sentence.split())))
    return steps, examples


def blank_literals(text: str) -> str:
    """Quoted text, placeholders and web addresses become filler of the same length, so positions still match."""
    for literal in (QUOTED, WEB_ADDRESS):
        text = literal.sub(lambda found: '"' * len(found[0]), text)
    return text


def without_still(step: Step) -> str | None:
    found = STILL.search(blank_literals(step.text))
    return " ".join((step.text[:found.start()] + step.text[found.end():]).split()) if found else None


def outcome_faults(givens: list[Step], steps: list[Step]) -> list[str]:
    thens = [s for s in steps if s.phase == "Then"]
    if not thens:
        return ["has no Then"]
    faults = []
    if all(without_still(then) is not None for then in thens):
        faults.append("has no Then that is a change, so it passes when the When does nothing")
    for then in thens:
        kept = without_still(then)
        if kept is not None and not any(then.states(kept, given) for given in givens):
            faults.append(f"says {then.text!r}, but no Given says {kept!r}" + (" with the same table" if then.table else ""))
        if kept is None and any(then.states(then.text, given) for given in givens):
            faults.append(f"says {then.text!r} in a Given and a Then: mark the Then 'still', or make it a change")
    return faults


def when_faults(steps: list[Step]) -> list[str]:
    whens = sum(s.phase == "When" for s in steps)
    return [f"has {whens} When steps: give each its own scenario"] if whens > 1 else []


def pronoun_faults(steps: list[Step]) -> list[str]:
    first_use = {}
    for step in steps:
        for word in PRONOUN.findall(blank_literals(step.text)):
            first_use.setdefault(word, step.text)
    return [f"uses the pronoun {word!r} in {sentence!r}: name the thing" for word, sentence in first_use.items()]


def prefixes_in(steps: list[Step], examples: list[list[str]]) -> list[str]:
    texts = [text for s in steps for text in (s.text, *chain(*s.table))] + list(chain(*examples))
    return [prefix for text in texts for prefix in PREFIX.findall(blank_literals(text))]


def find_faults(features: list[dict], terms: list[dict]) -> list[str]:
    """One warning per fault. `features` come from board.parse_feature, `terms` from the legend in board.yaml.
    Prefixes are checked only when the legend has terms."""
    faults, first_use = [], {}
    for feature in features:
        backgrounds = {b["rule"]: read_steps(b["text"])[0] for b in feature["backgrounds"]}
        blocks = [("Background", steps, [], pronoun_faults(steps)) for steps in backgrounds.values()]
        for group in feature["groups"]:
            shared = backgrounds.get("", []) + (backgrounds.get(group["title"], []) if group["title"] else [])
            for scenario in group["scenarios"]:
                steps, examples = read_steps(scenario["text"])
                givens = [s for s in shared + steps if s.phase == "Given"]
                found = outcome_faults(givens, steps) + when_faults(steps) + pronoun_faults(steps)
                blocks.append((scenario["title"], steps, examples, found))
        for title, steps, examples, found in blocks:
            place = f"{feature['file']}: {title!r}"
            faults += [f"{place} {fault}" for fault in found]
            for prefix in prefixes_in(steps, examples):
                first_use.setdefault(prefix, place)
    explained = {prefix for t in terms for prefix in TERM_PREFIX.findall(str(t["term"]))}
    if terms:
        faults += [f"{place} uses {prefix!r}, which is not in the legend's terms"
                   for prefix, place in first_use.items() if prefix not in explained]
    return faults
