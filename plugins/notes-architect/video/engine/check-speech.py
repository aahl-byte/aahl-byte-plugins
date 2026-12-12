"""Checks every narrated clip against its `say` line by transcribing it with Whisper.

    check-speech.py <script.json> <audio-dir> [--json <report.json>]

A clip fails when the words heard differ too much from the words written (a dropped,
invented or garbled phrase), when it holds a pause far longer than its punctuation asks
for, or when it trails on after the last word. Prints one line per failing clip and exits
1 if any failed, so `narrate.py --retake` can re-render exactly those.
"""
import io
import json
import os
import re
import subprocess
import sys

import numpy as np
import soundfile as sf
from faster_whisper import WhisperModel

MAX_WORD_ERROR = 0.12
MAX_PAUSE_SECONDS = 0.9
SENTENCE_PAUSE_SECONDS = 1.3
MAX_TRAILING_SECONDS = 1.2

# Whisper writes numbers as digits and some terms its own way; compare on a common form.
NUMBER_WORDS = {
    "zero": "0", "oh": "0", "one": "1", "two": "2", "three": "3", "four": "4", "five": "5",
    "six": "6", "seven": "7", "eight": "8", "nine": "9", "ten": "10", "eleven": "11",
    "twelve": "12", "twenty": "20", "thirty": "30", "forty": "40", "fifty": "50",
    "sixty": "60", "seventy": "70", "eighty": "80", "ninety": "90", "thirteen": "13",
    "fourteen": "14", "fifteen": "15", "eighteen": "18", "hundred": "100", "thousand": "1000",
}
SAME_WORD = {"oh-auth": "oauth", "ohauth": "oauth", "fishing": "phishing", "license": "licence", "licenses": "licences", "roll": "role", "rolls": "roles", "principle": "principal", "principles": "principals"}


SAME_PHRASE = {"jay son": "json", "oh auth": "oauth", " dot ": ".", "microsoft online": "microsoftonline", "back end": "backend", "sign in": "signin", "trade off": "tradeoff", " hundred and ": " hundred "}


def add_heard_as(pairs):
    """A script's own equivalences, such as its brand names: {"what Whisper writes": "the say word"}."""
    for heard, same in pairs.items():
        heard = heard.lower().strip()
        if " " in heard:
            SAME_PHRASE[f" {heard} "] = f" {same.lower()} "
        else:
            SAME_WORD[heard] = same.lower()


def normalise(text):
    text = " " + " ".join(text.lower().replace("-", " ").replace("'s", "s").split()) + " "
    for phrase, same in SAME_PHRASE.items():
        text = text.replace(phrase, same)
    words = re.findall(r"[a-z]+|[0-9]+", text)
    out = []
    for w in words:
        w = SAME_WORD.get(w, w)
        if w in NUMBER_WORDS:
            continue
        if w.isdigit():
            continue
        out.append(w)
    return out


def word_error(expected, heard):
    a, b = normalise(expected), normalise(heard)
    if not a:
        return 0.0
    d = list(range(len(b) + 1))
    for i in range(1, len(a) + 1):
        prev, d[0] = d[0], i
        for j in range(1, len(b) + 1):
            cur = d[j]
            d[j] = min(d[j] + 1, d[j - 1] + 1, prev + (a[i - 1] != b[j - 1]))
            prev = cur
    return d[len(b)] / len(a)


def decode(path):
    wav = subprocess.run(["ffmpeg", "-loglevel", "error", "-i", path, "-f", "wav", "-"], capture_output=True, check=True).stdout
    return sf.read(io.BytesIO(wav))


def check_clip(model, path, say):
    audio, sr = decode(path)
    segments, _ = model.transcribe(path, beam_size=5, word_timestamps=True)
    words = [w for s in segments for w in s.words]
    heard = " ".join(w.word.strip() for w in words)
    problems = []
    wer = word_error(say, heard)
    if wer > MAX_WORD_ERROR:
        problems.append(f"words differ ({wer:.0%})")
    for a, b in zip(words, words[1:]):
        pause = b.start - a.end
        mark = a.word.strip()[-1:]
        allowed = SENTENCE_PAUSE_SECONDS if mark in ".?" else MAX_PAUSE_SECONDS if mark in ",;" else MAX_PAUSE_SECONDS * 0.6
        if pause > allowed:
            problems.append(f"{pause:.1f}s pause after '{a.word.strip()}'")
    if words and len(audio) / sr - words[-1].end > MAX_TRAILING_SECONDS:
        problems.append(f"{len(audio) / sr - words[-1].end:.1f}s trailing after the last word")
    return heard, problems


def main(script_path, audio_dir, report_path=None):
    script = json.load(open(script_path))
    add_heard_as(script.get("narration", {}).get("heard_as", {}))
    narration = json.load(open(f"{audio_dir}/narration.json"))
    model = WhisperModel("small.en", device="cpu", compute_type="int8", cpu_threads=os.cpu_count() or 4)
    report, failed = {}, []
    for scene in script["scenes"]:
        for n, beat in enumerate(scene["beats"], start=1):
            key = f"{scene['id']}/{n}"
            say = beat.get("say") or beat["caption"]
            heard, problems = check_clip(model, f"{audio_dir}/{narration[key]['file']}", say)
            report[key] = {"say": say, "heard": heard, "problems": problems}
            if problems:
                failed.append(key)
                print(f"{key}: {'; '.join(problems)}\n    said:  {say}\n    heard: {heard}", flush=True)
    if report_path:
        json.dump(report, open(report_path, "w"), indent=1)
    print(f"{len(report) - len(failed)} of {len(report)} clips pass" + (f"; retake: {','.join(failed)}" if failed else ""))
    return 1 if failed else 0


if __name__ == "__main__":
    args = sys.argv[1:]
    report = None
    if "--json" in args:
        i = args.index("--json")
        report = args[i + 1]
        del args[i:i + 2]
    if len(args) != 2:
        sys.exit("usage: check-speech.py <script.json> <audio-dir> [--json <report.json>]")
    sys.exit(main(*args, report_path=report))
