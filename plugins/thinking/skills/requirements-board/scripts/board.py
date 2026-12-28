"""Build a requirements board from a folder of .feature files, and read the owner's saved answers against them.

    python3 board.py build <spec folder> --out <dir>
    python3 board.py answers <spec folder> <answers.jsonl>
"""
import argparse
import datetime as dt
import hashlib
import html
import json
import re
import sys
from pathlib import Path
from zoneinfo import ZoneInfo

try:
    import yaml
except ImportError:
    sys.exit("board.py needs PyYAML: python3 -m pip install pyyaml")

from spec_faults import DOC_STRING, find_faults

PAGE = Path(__file__).resolve().parent.parent / "assets" / "board.html"
OWNER_TIME = ZoneInfo("America/Boise")
KEYWORD = re.compile(r"^\s*(Feature|Background|Rule|Scenario Outline|Scenario Template|Scenario|Example):\s*(.*?)\s*$")
SCENARIO_WORDS = {"Scenario", "Scenario Outline", "Scenario Template", "Example"}
QUESTION = re.compile(r"^QUESTION (\d+)\.\s*")
LONGEST_SLUG = 120
UNGROUPED = "Not grouped yet"


class SpecError(Exception):
    pass


def slug(text: str) -> str:
    """The id saved answers are filed under: changing how it is made orphans every saved answer."""
    plain = re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")
    loses_letters = any(c.isalnum() and not c.isascii() for c in text) or len(plain) > LONGEST_SLUG
    if not loses_letters:
        return plain
    return f"{plain[:LONGEST_SLUG - 9]}-{hashlib.sha1(text.encode()).hexdigest()[:8]}".strip("-")


def as_written(lines: list[str]) -> str:
    while lines and not lines[-1].strip():
        lines = lines[:-1]
    indent = min(len(line) - len(line.lstrip()) for line in lines if line.strip())
    return "\n".join(line[indent:] for line in lines)


def parse_feature(text: str, file: str) -> dict:
    """The feature's title, description, backgrounds, and rules holding its scenarios. Scenarios outside any
    Rule sit in one untitled rule."""
    title, prose, backgrounds = "", [], []
    rules = [{"title": "", "prose": [], "scenarios": []}]
    block, doc_string = None, None
    for line in text.splitlines():
        fence = DOC_STRING.match(line)
        if fence and block is not None:
            doc_string = None if doc_string == fence[1] else doc_string or fence[1]
        found = None if doc_string or fence else KEYWORD.match(line)
        if found:
            word, name = found.groups()
            block = None
            if word == "Feature":
                title = name
            elif word == "Rule":
                rules.append({"title": name, "prose": [], "scenarios": []})
            else:
                block = [line]
                if word in SCENARIO_WORDS:
                    rules[-1]["scenarios"].append({"title": name, "lines": block})
                else:
                    backgrounds.append({"rule": rules[-1]["title"], "lines": block})
        elif not doc_string and not fence and line.lstrip().startswith(("#", "@")):
            continue
        elif block is not None:
            block.append(line)
        elif line.strip():
            (rules[-1]["prose"] if rules[-1]["title"] else prose).append(line.strip())
    if not title:
        raise SpecError(f"{file}: no 'Feature:' line with a title")

    base = slug(file)
    description = [" ".join(prose)] + [f"{r['title']}: {' '.join(r['prose'])}" for r in rules if r["prose"]]
    return {
        "file": file,
        "title": title,
        "description": {"id": f"{base}--description", "text": "\n".join(filter(None, description))},
        "backgrounds": [{"id": f"{base}--background" + (f"--{slug(b['rule'])}" if b["rule"] else ""),
                         "rule": b["rule"], "text": as_written(b["lines"])} for b in backgrounds],
        "groups": [{"title": r["title"],
                    "scenarios": [{"id": f"{base}--{slug(s['title'])}", "title": s["title"], "text": as_written(s["lines"])}
                                  for s in r["scenarios"]]} for r in rules if r["scenarios"]],
    }


def scenarios_of(feature: dict) -> list[dict]:
    return [s for group in feature["groups"] for s in group["scenarios"]]


def group_by_use_case(feature: dict, use_cases: dict[str, list[str]]) -> tuple[list[dict], list[str]]:
    by_title = {s["title"]: s for s in scenarios_of(feature)}
    listed = [title for titles in use_cases.values() for title in titles]
    unlisted = [title for title in by_title if title not in listed]
    groups = [{"title": name, "scenarios": [by_title[t] for t in titles if t in by_title]} for name, titles in use_cases.items()]
    if unlisted:
        groups.append({"title": UNGROUPED, "scenarios": [by_title[t] for t in unlisted]})
    warnings = [f"{feature['file']}: {t!r} is in no use case" for t in unlisted]
    warnings += [f"{feature['file']}: a use case names {t!r}, which the file doesn't have" for t in listed if t not in by_title]
    warnings += [f"{feature['file']}: {t!r} is in more than one use case" for t in sorted({t for t in listed if listed.count(t) > 1})]
    return groups, warnings


def categories_from_folders(features: dict[str, dict]) -> list[dict]:
    """One category per subfolder; a file at the top is a category of its own, named by its feature."""
    names: dict[str, list[dict]] = {}
    for file, feature in features.items():
        folder = Path(file).parts[0] if len(Path(file).parts) > 1 else ""
        name = folder.replace("-", " ").capitalize() if folder else feature["title"]
        names.setdefault(name, []).append({"file": file})
    return [{"name": name, "features": entries} for name, entries in names.items()]


def read_decision(entry: dict) -> dict:
    asked = QUESTION.match(entry["text"])
    key = f"question-{asked[1]}" if asked else slug(entry["text"])
    return {"id": f"decision--{key}", "question": asked[1] if asked else None, "text": entry["text"],
            "shown": QUESTION.sub("", entry["text"]), "why": entry.get("why", "")}


def answerable(board: dict) -> dict[str, dict]:
    """Every card the owner can answer, by id: its name and the exact text an answer judges."""
    cards = []
    for category in board["categories"]:
        for f in category["features"]:
            if f["description"]["text"]:
                cards.append((f["description"]["id"], f"{f['title']} (description)", f["description"]["text"]))
            cards += [(b["id"], f"{f['title']} (background)", b["text"]) for b in f["backgrounds"]]
            cards += [(s["id"], f"{f['title']} > {s['title']}", s["text"]) for s in scenarios_of(f)]
    cards += [(d["id"], d["text"], d["text"]) for d in board["decisions"]]
    by_id: dict[str, dict] = {}
    for card_id, name, text in cards:
        if card_id in by_id:
            raise SpecError(f"{name!r} and {by_id[card_id]['name']!r} would share the saved answer {card_id!r}; rename one")
        by_id[card_id] = {"name": name, "text": text}
    return by_id


def read_features(folder: Path) -> dict[str, dict]:
    files = {path.relative_to(folder).as_posix(): path for path in sorted(folder.rglob("*.feature"))}
    if not files:
        raise SpecError(f"{folder}: no .feature files")
    return {file: parse_feature(path.read_text(encoding="utf-8"), file) for file, path in files.items()}


def read_board(folder: Path) -> tuple[dict, list[str]]:
    features = read_features(folder)

    config_file = folder / "board.yaml"
    config = (yaml.safe_load(config_file.read_text(encoding="utf-8")) or {}) if config_file.exists() else {}
    legend = config.get("legend") or {}
    warnings = find_faults(list(features.values()), legend.get("terms") or [], legend.get("modes") or [],
                           legend.get("verbs") or [])
    placed, categories = set(), []
    for category in config.get("categories") or categories_from_folders(features):
        shown = []
        for entry in category["features"]:
            feature = features.get(entry["file"])
            if feature is None:
                raise SpecError(f"board.yaml names {entry['file']!r}, which {folder} doesn't have")
            placed.add(entry["file"])
            if entry.get("use_cases"):
                feature["groups"], problems = group_by_use_case(feature, entry["use_cases"])
                warnings += problems
            shown.append(feature)
        categories.append({"name": category["name"], "features": shown})
    unplaced = [f for f in features if f not in placed]
    if unplaced:
        categories.append({"name": "Not placed yet", "features": [features[f] for f in unplaced]})
        warnings += [f"{f} is in no category of board.yaml" for f in unplaced]

    now = dt.datetime.now(OWNER_TIME)
    board = {
        "title": config.get("title") or f"{folder.resolve().name.replace('-', ' ').capitalize()} requirements",
        "read": f"{now:%b} {now.day}, {now.year}, {now:%-I:%M %p %Z}",
        "total": sum(len(scenarios_of(f)) for f in features.values()),
        "milestones": config.get("milestones") or [],
        "legend": {part: legend.get(part) or [] for part in ("modes", "terms", "verbs")},
        "categories": categories,
        "decisions": [read_decision(d) for d in config.get("decisions") or []],
    }
    answerable(board)
    return board, warnings


def build(folder: Path, out: Path) -> int:
    board, warnings = read_board(folder)
    out.mkdir(parents=True, exist_ok=True)
    page = PAGE.read_text(encoding="utf-8").replace("{{title}}", html.escape(board["title"]))
    (out / "index.html").write_text(page, encoding="utf-8")
    (out / "specs.json").write_text(json.dumps(board, indent=1, ensure_ascii=False), encoding="utf-8")
    print(f"{board['total']} requirements, {len(answerable(board))} cards to answer, in {out}")
    for warning in warnings:
        print(f"warning: {warning}")
    return 1 if warnings else 0


def answers(folder: Path, saved_file: Path) -> int:
    cards = answerable(read_board(folder)[0])
    lines = saved_file.read_text(encoding="utf-8").splitlines()
    saved = {doc["id"]: doc["data"] for doc in map(json.loads, filter(str.strip, lines))}
    in_force = {i: a for i, a in saved.items() if i in cards and a["text"] == cards[i]["text"]}

    def section(heading: str, entries: list[str]) -> None:
        print(f"{heading}: {len(entries)}")
        for entry in entries:
            print(f"  {entry}")

    def noted(name: str, note: str) -> str:
        return f"{name}: {note}" if note else name

    for verdict, heading in (("accept", "Accepted"), ("changes", "Changes requested"), ("deny", "Denied")):
        section(heading, [noted(cards[i]["name"], a["note"]) for i, a in in_force.items() if a["verdict"] == verdict])
    section("Reworded since the answer, so waiting again",
            [noted(f"{cards[i]['name']} (was {a['verdict']})", a["note"]) for i, a in saved.items() if i in cards and i not in in_force])
    section("No answer yet", [card["name"] for i, card in cards.items() if i not in saved])
    section("Answers to cards that were renamed or removed",
            [noted(f"{a['requirement']} (was {a['verdict']})", a["note"]) for i, a in saved.items() if i not in cards])
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest="command", required=True)
    building = commands.add_parser("build", help="write index.html and specs.json, ready to publish")
    building.add_argument("folder", type=Path)
    building.add_argument("--out", type=Path, required=True)
    reading = commands.add_parser("answers", help="sort saved answers by whether they still judge the current text")
    reading.add_argument("folder", type=Path)
    reading.add_argument("saved", type=Path, help="the verdicts collection, one JSON document per line")
    args = parser.parse_args()
    try:
        return build(args.folder, args.out) if args.command == "build" else answers(args.folder, args.saved)
    except (SpecError, OSError) as problem:
        print(f"board.py: {problem}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
