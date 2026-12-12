"""Speaks every beat of a video script with Chatterbox and records each clip's length.

    narrate.py <script.json> <audio-dir>
    narrate.py --check <script.json>     (checks the say lines only; needs no GPU)
    narrate.py <script.json> <audio-dir> --retake <scene/beat,...>   (new takes of those clips)

Writes one MP3 per beat into <audio-dir>, named by a hash of what is spoken and how, so
an unchanged beat is never re-rendered, plus <audio-dir>/narration.json mapping
"<scene id>/<beat number>" to {"file", "seconds"}. A beat speaks its `say` field if it
has one, otherwise its caption with the pronunciations applied: the script's own
`narration.pronunciations` first, then the defaults below. The script's own
pronunciations also apply to `say` lines, so a name can be written normally everywhere.

The script's optional `narration` object sets the voice:
  {"voice_prompt": "/abs/path/reference.wav", "exaggeration": 0.45, "cfg_weight": 0.5,
   "temperature": 0.7, "pronunciations": [["\\bKubernetes\\b", "koo-ber-net-eez"]]}

Weights load from $CHATTERBOX_WEIGHTS (a snapshot folder; a glob is fine) when set,
otherwise from the Hugging Face cache, downloading on first use.
"""
import glob
import difflib
import hashlib
import json
import os
import re
import subprocess
import sys

DEFAULT_VOICE = {"exaggeration": 0.45, "cfg_weight": 0.5, "temperature": 0.7}
PLAUSIBLE_SECONDS_PER_WORD = (0.22, 0.8)
TRIES = 3

# Written forms the voice would misread, and how to say them.
PRONUNCIATIONS = [
    (r"\bOAuth\b", "oh-auth"),
    (r"\bPKCE\b", "pixie"),
    (r"\bIdPs\b", "identity providers"),
    (r"\bIdP\b", "identity provider"),
    (r"\bSTS\b", "S T S"),
    (r"\bRBAC\b", "role-based access control"),
    (r"\bGUIDs\b", "unique IDs"),
    (r"\bGUID\b", "unique ID"),
    (r"`?\baud\b`?", "audience"),
    (r"`?\bscp\b`?", "scope"),
    (r"`?\boid\b`?", "object ID"),
    (r"`?\biss\b`?", "issuer"),
    (r"`?\bexp\b`?", "expiry"),
    (r" /", " slash "),
    (r"`", ""),
]


SAY_FORBIDDEN = set('/:;"()[]&<>*→0123456789')
SAY_WORDS = (5, 45)
SAY_MAX_CHARS = 260
SPACED_LETTERS = re.compile(r"\b[A-Z] [A-Z]\b")


def caption_copies(script):
    """Beats whose say mostly repeats its caption and adds little: worth a rewrite, not fatal."""
    def words(text):
        return re.findall(r"[a-z0-9']+", text.lower())
    copies = []
    for scene in script["scenes"]:
        for n, beat in enumerate(scene["beats"], start=1):
            caption, say = words(beat.get("caption", "")), words(beat.get("say") or "")
            if len(caption) < 5 or not say or len(say) > 1.25 * len(caption):
                continue
            match = difflib.SequenceMatcher(None, caption, say, autojunk=False)
            shared = sum(block.size for block in match.get_matching_blocks() if block.size >= 3)
            if shared / len(caption) >= 0.6:
                copies.append(f"{scene['id']}/{n}")
    return copies


def say_problems(script):
    problems = []
    for scene in script["scenes"]:
        for n, beat in enumerate(scene["beats"], start=1):
            say = beat.get("say")
            if say is None:
                continue
            where = f"{scene['id']}/{n}"
            bad = sorted(SAY_FORBIDDEN & set(say))
            words = len(say.split())
            if bad:
                problems.append(f"{where}: says {' '.join(bad)}")
            if not SAY_WORDS[0] <= words <= SAY_WORDS[1]:
                problems.append(f"{where}: {words} words")
            if len(say) > SAY_MAX_CHARS:
                problems.append(f"{where}: {len(say)} characters")
            if SPACED_LETTERS.search(say):
                problems.append(f"{where}: spaced-out letters; write the acronym as one word")
            if not say.rstrip().endswith((".", "?")):
                problems.append(f"{where}: doesn't end in a full stop or question mark")
    return problems


def spoken_text(beat, pronunciations, script_pronunciations):
    if beat.get("say"):
        text = beat["say"]
        for pattern, spoken in script_pronunciations:
            text = re.sub(pattern, spoken, text)
        return text
    text = beat["caption"]
    for pattern, spoken in pronunciations:
        text = re.sub(pattern, spoken, text)
    return text


def voice_settings(script):
    narration = script.get("narration", {})
    voice = {k: narration.get(k, v) for k, v in DEFAULT_VOICE.items()}
    if narration.get("voice_prompt"):
        voice["audio_prompt_path"] = narration["voice_prompt"]
    return voice


def clip_name(text, voice):
    key = json.dumps([text, voice], sort_keys=True).encode()
    return hashlib.sha256(key).hexdigest()[:16] + ".mp3"


def mp3_seconds(path):
    out = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", path],
        check=True, capture_output=True, text=True,
    )
    return float(out.stdout.strip())


def main(script_path, audio_dir, retake=()):
    os.makedirs(audio_dir, exist_ok=True)
    with open(script_path) as f:
        script = json.load(f)
    problems = say_problems(script)
    if problems:
        sys.exit("say lines to fix before narrating:\n  " + "\n  ".join(problems))
    voice = voice_settings(script)
    script_pronunciations = [tuple(p) for p in script.get("narration", {}).get("pronunciations", [])]
    pronunciations = script_pronunciations + PRONUNCIATIONS
    work = []
    for scene in script["scenes"]:
        for n, beat in enumerate(scene["beats"], start=1):
            text = spoken_text(beat, pronunciations, script_pronunciations)
            work.append((f"{scene['id']}/{n}", text, os.path.join(audio_dir, clip_name(text, voice))))

    index_path = os.path.join(audio_dir, "narration.json")
    previous = json.load(open(index_path)) if os.path.exists(index_path) else {}
    takes = {key: previous.get(key, {}).get("take", 1) + (1 if key in retake else 0) for key, _, _ in work}
    missing = [(key, text, path, takes[key]) for key, text, path in work if key in retake or not os.path.exists(path)]
    if missing:
        speak_all(missing, voice)

    narration = {key: {"file": os.path.basename(path), "seconds": round(mp3_seconds(path), 3), "take": takes[key]} for key, _, path in work}
    with open(os.path.join(audio_dir, "narration.json"), "w") as f:
        json.dump(narration, f, indent=1)
    total = sum(v["seconds"] for v in narration.values())
    print(f"{len(work)} clips ({len(missing)} new), {total / 60:.1f} minutes of speech")


def load_model():
    import torch
    from chatterbox.tts import ChatterboxTTS

    device = "cuda" if torch.cuda.is_available() else "cpu"
    weights = os.environ.get("CHATTERBOX_WEIGHTS")
    if weights:
        return ChatterboxTTS.from_local(glob.glob(weights)[0], device=device)
    return ChatterboxTTS.from_pretrained(device=device)


def speak_all(work, voice):
    import torch
    import torchaudio

    model = load_model()
    for i, (key, text, path, take) in enumerate(work, start=1):
        words = max(1, len(text.split()))
        wav = None
        for attempt in range(1, TRIES + 1):
            torch.manual_seed((take - 1) * 100 + attempt)
            wav = model.generate(text, **voice)
            per_word = wav.shape[-1] / model.sr / words
            if PLAUSIBLE_SECONDS_PER_WORD[0] <= per_word <= PLAUSIBLE_SECONDS_PER_WORD[1]:
                break
            print(f"  {key}: {per_word:.2f}s a word, retrying", flush=True)
        wav_path = path[:-4] + ".wav"
        torchaudio.save(wav_path, wav.cpu(), model.sr)
        subprocess.run(
            ["ffmpeg", "-loglevel", "error", "-y", "-i", wav_path, "-af", "silenceremove=start_periods=1:start_threshold=-50dB,areverse,silenceremove=start_periods=1:start_threshold=-50dB,areverse",
             "-ac", "1", "-c:a", "libmp3lame", "-b:a", "64k", path],
            check=True,
        )
        os.remove(wav_path)
        print(f"[{i}/{len(work)}] {key}", flush=True)


def check_only(script_path):
    with open(script_path) as f:
        script = json.load(f)
    problems = say_problems(script)
    missing = [f"{sc['id']}/{n}" for sc in script["scenes"] for n, b in enumerate(sc["beats"], 1) if not b.get("say")]
    if missing:
        problems.append("no say: " + " ".join(missing))
    if problems:
        sys.exit("say lines to fix:\n  " + "\n  ".join(problems))
    print("say lines ok")
    copies = caption_copies(script)
    if copies:
        print(f"review: {len(copies)} say lines mostly repeat their caption: " + " ".join(copies))


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] == "--check":
        check_only(sys.argv[2])
    elif len(sys.argv) == 3:
        main(*sys.argv[1:])
    elif len(sys.argv) == 5 and sys.argv[3] == "--retake":
        main(sys.argv[1], sys.argv[2], retake=set(sys.argv[4].split(",")))
    else:
        sys.exit("usage: narrate.py <script.json> <audio-dir> | narrate.py --check <script.json>")
