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
NOUN = r'(?:[a-z][a-z0-9_-]*:\S*|"+)'
JOINER = r"(?:(?:and|at|for|from|in|of|on|to|under|with)\s+)?"
SUBJECT_AND_VERB = re.compile(rf"({NOUN}(?:\s+{JOINER}{NOUN})*)\s+([a-z][a-z-]*)")
MODE = re.compile(r"\{[^{}\s]+\}")
MODE_ON_A_VERB = re.compile(r"(?<![\w:/.-])[a-z][a-z-]*(\{[^{}\s]+\})")
MODES_THAT_KEEP_THE_STATE = re.compile(r"\{(?:only|ordered)\}")
EXACTLY = re.compile(r"(?<![\w:/.-])exactly(?![\w:/-])")
ALWAYS_OPENED = "page:"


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


def forms_of(verb: str) -> set[str]:
    """The verb as written and what it could be without its ending, so 'closes' and 'close' share a form."""
    forms = {verb, "has"} if verb == "have" else {verb}
    return forms | {verb.removesuffix(ending) + rest for ending, rest in (("s", ""), ("es", ""), ("ies", "y"))
                    if verb.endswith(ending)}


def verb_of(step: Step) -> str | None:
    found = SUBJECT_AND_VERB.match(blank_literals(step.text))
    return found[2] if found else None


def subjects_of(step: Step) -> list[str]:
    found = SUBJECT_AND_VERB.match(blank_literals(step.text))
    return [word.rstrip(",") for word in step.text[:found.end(1)].split() if ":" in word] if found else []


def opened_by(step: Step) -> str | None:
    if step.phase == "Then" or verb_of(step) not in ("open", "opens"):
        return None
    after_verb = step.text[SUBJECT_AND_VERB.match(blank_literals(step.text)).end():].split()
    return after_verb[0].rstrip(",") if after_verb else None


def type_of(noun: str) -> str:
    return noun.partition(":")[0] + ":"


def unchanged_faults(givens: list[Step], steps: list[Step], reading_verbs: set[str]) -> list[str]:
    """For boards with modes, where a Then that repeats a Given says that nothing about it changed. An action among
    the Givens, such as a removal that the When undoes, may already have changed what the earlier Givens state."""
    thens = [s for s in steps if s.phase == "Then"]
    if not thens:
        return ["has no Then"]
    acts = [verb_of(g) not in reading_verbs and opened_by(g) is None for g in givens]
    since_last_action = givens[len(givens) - acts[::-1].index(True):] if True in acts else givens
    state = lambda step: MODES_THAT_KEEP_THE_STATE.sub("", step.text)
    if all(any(then.table == given.table and then.doc_string == given.doc_string and state(then) == state(given)
               for given in since_last_action) for then in thens):
        return ["has no Then that is a change, so it passes when the When does nothing"]
    return []


def unopened_faults(before: list[Step], steps: list[Step], opened_types: set[str]) -> list[str]:
    opened = {noun for s in before + steps if (noun := opened_by(s))}
    if any("<" in noun for noun in opened):
        return []
    unopened = {noun: s.text for s in steps if s.phase == "Then" and verb_of(s) in ("show", "shows")
                for noun in subjects_of(s) if type_of(noun) in opened_types and noun not in opened}
    return [f"reads {noun!r} in {sentence!r}, but no Given or When opens {noun!r}" for noun, sentence in unopened.items()]


def exactly_faults(steps: list[Step]) -> list[str]:
    return [f"says 'exactly' in {s.text!r}: use a mode such as {{only}} or {{ordered}}"
            for s in steps if EXACTLY.search(blank_literals(s.text))]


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


def missing_from(legend_part: str, first_use: dict[str, str], explained: set[str]) -> list[str]:
    return [f"{place} uses {word!r}, which is not in the legend's {legend_part}"
            for word, place in first_use.items() if word not in explained]


def verbs_in_legend(verbs: list[dict]) -> set[str]:
    return {words[0] for v in verbs for name in str(v["verb"]).split(",") if (words := MODE.sub("", name).split())}


def words_that_are_type_and_verb(types: set[str], verbs: set[str]) -> list[str]:
    verb_forms = {form for verb in verbs for form in forms_of(verb)}
    return [f"{word!r} is both a type and a verb: rename one" for word in sorted(t.rstrip(":") for t in types) if word in verb_forms]


def find_faults(features: list[dict], terms: list[dict], modes: list[dict] = (), verbs: list[dict] = ()) -> list[str]:
    """One warning per fault. `features` come from board.parse_feature, the rest from the legend in board.yaml.
    Prefixes are checked only when the legend has terms. A legend with modes has its steps checked as
    `thing verb{mode} [list]`; without modes, a Then that repeats a Given has to say 'still'."""
    blocks = []
    for feature in features:
        backgrounds = {b["rule"]: read_steps(b["text"])[0] for b in feature["backgrounds"]}
        blocks += [(f"{feature['file']}: 'Background'", [], steps, [], False) for steps in backgrounds.values()]
        for group in feature["groups"]:
            shared = backgrounds.get("", []) + (backgrounds.get(group["title"], []) if group["title"] else [])
            blocks += [(f"{feature['file']}: {scenario['title']!r}", shared, *read_steps(scenario["text"]), True)
                       for scenario in group["scenarios"]]
    opened_types = {ALWAYS_OPENED} | {type_of(noun) for _, _, steps, _, _ in blocks for s in steps if (noun := opened_by(s)) and ":" in noun}

    reading_verbs = {verb_of(s) for _, _, steps, _, _ in blocks for s in steps if s.phase == "Then"}

    faults, prefixes_used, modes_used, verbs_used = [], {}, {}, {}
    for place, shared, steps, examples, is_scenario in blocks:
        found = []
        if is_scenario:
            givens = [s for s in shared + steps if s.phase == "Given"]
            found += (unchanged_faults(givens, steps, reading_verbs) + unopened_faults(shared, steps, opened_types)
                      if modes else outcome_faults(givens, steps)) + when_faults(steps)
        found += pronoun_faults(steps) + (exactly_faults(steps) if modes else [])
        faults += [f"{place} {fault}" for fault in found]
        for prefix in prefixes_in(steps, examples):
            prefixes_used.setdefault(prefix, place)
        for step in steps:
            for mode in MODE_ON_A_VERB.findall(blank_literals(step.text)):
                modes_used.setdefault(mode, place)
            if verb := verb_of(step):
                verbs_used.setdefault(verb, place)

    explained = {prefix for t in terms for prefix in TERM_PREFIX.findall(str(t["term"]))}
    if terms:
        faults += missing_from("terms", prefixes_used, explained)
    if modes:
        listed = verbs_in_legend(verbs)
        listed_forms = {form for verb in listed for form in forms_of(verb)}
        faults += missing_from("modes", modes_used, {mode for m in modes for mode in MODE.findall(str(m["mode"]))})
        faults += missing_from("verbs", verbs_used, {verb for verb in verbs_used if forms_of(verb) & listed_forms})
        faults += words_that_are_type_and_verb(explained | set(prefixes_used), listed | set(verbs_used))
    return faults
