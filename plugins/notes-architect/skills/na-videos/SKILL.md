---
name: na-videos
description: "Make animated explainer videos in code, as programmatic motion graphics with no AI video model: a JSON beat script of captioned scenes (diagrams, code, lists, comparisons, statements) builds into one self-contained HTML file that plays itself, local Chatterbox narrates it, Whisper checks every spoken line, and it exports to MP4. Turns a notes-architect tutorial into an audited video series, with a video page per domain and a playlist inside the notes. Use whenever the user asks for a video, an animated walkthrough, a video tutorial, a narrated explainer of a system, concept or set of notes, or videos for a tutorial."
argument-hint: "[project-root]"
---

# na-videos

The video is drawn by code. A JSON script lists scenes, and each scene is a run of beats:
one caption, one spoken line, and what the picture does as they appear.
`video/engine/player.html` draws any moment of a script as a pure function of time
(`seek(t)`), so the same script always gives the same video. Playback calls `seek` every
animation frame, and the MP4 export captures it frame by frame.

Never use an AI video model. Remotion is the usual library for this kind of video, but its
free licence excludes companies with more than three employees, so this engine replaces it.

P = `${CLAUDE_PLUGIN_ROOT}`. A project works from its own copy of the engine at
`video/engine/`, so the commands below run from the project folder.

## what the user gets

Each video is a folder holding three versions of the same video:

- **`video-narrated.html`**: the player, the script and every clip in one file, 7 to 11 MB
  for a 12 to 20 minute video. Narrated playback runs on one Web Audio clock: each clip is
  scheduled at its beat's start, and the picture reads its time from the audio, so the two
  can't drift. The speed button is hidden here, because speeding speech raises its pitch.
- **`video.html`**: the silent version. Each beat holds for its reading time, and the speed
  button works.
- **`video.mp4`**: the narrated video as an ordinary file, 40 to 60 MB.

Both HTML files have play/pause, a scrubber, ← and → between captions, and space to pause.
Each is self-contained, so it plays from disk and inside a file viewer that sandboxes HTML.
When the user reads files through a viewer (their CLAUDE.md may name one), link each file
through it.

The folder also holds `script.json`, `coverage.md` (the teaching-point map), `audit.md`,
`audio/` (one MP3 per beat, plus `speech-check.json`) and `render.log`.

## before the first video

The machine needs:

- **uv and a CUDA GPU.** `narrate.sh` builds the narration environment the first time, at
  `~/.local/share/chatterbox/venv` (or `$CHATTERBOX_VENV`), about 6 GB: Chatterbox to
  speak, faster-whisper to check.
- **The Chatterbox weights.** Downloaded on first use into the Hugging Face cache. When they
  already sit in a local snapshot folder, set `CHATTERBOX_WEIGHTS` to it (a glob is fine)
  and they load offline.
- **Headless Chromium**: Playwright's headless shell under `~/.cache/ms-playwright`
  (`npx playwright install chromium-headless-shell`), or a binary named by `CHROME`.
- **ffmpeg and ffprobe** on the PATH.

## the tutorial-and-videos pattern

This is the user's favoured way to learn a subject. Offer it when they ask for a tutorial
with videos. It runs in four steps.

1. **The written tutorial.** `/notes-architect:na-build-notes` writes the notes (outline
   approved by the user, one author per page), then an independent audit, then
   `/notes-architect:na-host-docsify` hosts them. Keep the reference material the notes
   drew on, such as a corrections list and shared sample values, in `reference/`; the
   video writers and auditors need it. Where the user reads in Watchtower, also run
   `/notes-architect:na-host-watchtower`.
2. **Set up the project's video folder:**
   ```
   mkdir -p video/episodes
   cp -r $P/video/engine video/engine
   cp $P/video/SCRIPT_FORMAT.md video/
   ```
   Writers, auditors and productions all run this copy, so a plugin update never changes an
   engine under a production in flight.
3. **The videos**, one series following the notes' domains: the workflow below.
4. **Put the videos in the notes:**
   ```
   python3 $P/video/tutorial/gen-video-pages.py notes video/episodes [--link <template>]
   node $P/host/docsify/build.js notes
   node $P/host/docsify/verify-host.js notes
   ```
   This writes a "video walkthroughs" page at the top of each domain and a playlist page
   of every video in teaching order, in its own "all videos" domain first in the sidebar.
   Each video shows its length, the notes pages it teaches (from its `coverage.md`) and
   three buttons: narrated, silent, MP4. It also adds the button styles to
   `css/globals.css`, so re-run it after `init.sh --refresh`. Domain n owns the episode
   folders named `0n-*`.

   Each button links a video file by the `--link` template (default `$NA_VIDEO_LINK`, else
   `file://{abspath}`): `{path}` is the file's absolute path URL-encoded, `{abspath}` the
   path as it is. For a file viewer that takes a path, pass its URL, such as
   `https://host/file?path={path}`. Rebuild `watchtower.html` afterwards when the site has
   one.

Lay the project out as `notes/`, `reference/` and `video/` (`SCRIPT_FORMAT.md`, `engine/`,
`episodes/<nn-section[-part-k]>/`). Don't git it unless asked.

## workflow

1. **Fix the end state.** What should the viewer be able to reason about afterwards? A
   series follows the source's sections. Size each video to its material: 3,000 to 5,000
   words of source gives 12 to 20 minutes, and the user approved that depth. Split a bigger
   section into parts at page or phase boundaries. Estimate a narrated video's length as
   its `say` words ÷ 3.3 + 0.7 s per beat.
2. **Make one test video first** and get the user's reaction before writing the rest.
   The first series' test video was rewritten once, because its back half skimmed. Write
   it yourself to `video/SCRIPT_FORMAT.md`, or with one `notes-architect:video-writer`.
3. **Gather the series' facts** once, for every writer and auditor task: the project
   folder, the subject in a sentence or two, the approved test video's folder, the cast
   (the recurring people, systems, box kinds and positions), the reference material, and a
   scratch folder for stills.
4. **One `notes-architect:video-writer` per section, in parallel**, each writing all of its
   section's parts. Give it the series' facts, its section, the notes pages, and the
   episode folders to write. It maps every teaching point into `coverage.md` before
   writing, reuses the series' cast, and runs the say-line check and the stills before
   reporting.
5. **Audit every script before any audio** with one fresh `notes-architect:video-auditor`
   per section, given the series' facts, the episode and its pages. It lists the teaching
   points from the notes before reading the writer's `coverage.md`, then checks coverage,
   accuracy, teaching order, the `say` lines, the stills and sync, and writes `audit.md`
   with a verdict. Send the findings to the writer, who still has its context
   (SendMessage), then have the auditor verify the fixes. Repeat until "ready". Judge each
   finding against the writer's standard before passing it on: an auditor will invent
   rules, such as a minimum length the standard never set.
6. **Produce:** `bash video/engine/produce.sh <episode-dir> [gpu]`, run in the background
   with its output to a file. It narrates, runs the speech check, retakes failing clips for
   two rounds, builds both HTML files, renders the MP4 into `render.log`, and checks the
   MP4's frame count. It exits 0 when everything passed, 1 when there is no MP4, and 2
   when clips still fail the speech check; those need their `say` reworded, then
   `video/engine/narrate.sh script.json audio/ --retake <scene/beat,...>` and another
   `produce.sh` run, which reuses every cached clip. With two GPUs, run two productions at
   once, one per GPU. A 15 minute video takes about 15 minutes to narrate and 15 more to
   render.
7. **Final sweep of every video:** every clip passes `speech-check.json`, the MP4's length
   matches its audio within about 0.05 s, and the narrated HTML plays where the user will
   watch it. In Watchtower, `na-host-watchtower`'s `viewer-check.mjs --play` plays it
   through the viewer and reports the player's clock.
8. **Stills for checking layout** at any point:
   `node video/engine/render.mjs script.json --stills <scratch dir>` writes one PNG per
   beat. Look at the last beat of every diagram at least.

## narration

- The voice is Chatterbox's built-in voice at exaggeration 0.45. It speaks at about 210
  words a minute; lowering `narration.cfg_weight` from 0.5 to about 0.3 slows it. To clone
  a voice, set `narration.voice_prompt` to a clean 10 to 20 second WAV. `narrate.sh` picks
  the GPU with the least memory in use unless `CUDA_VISIBLE_DEVICES` is set.
- Clips are cached by a hash of their spoken text, so changing one `say` re-renders only
  that clip.
- `narrate.py` refuses a script whose `say` lines break the rules in `SCRIPT_FORMAT.md`
  (digits, symbols, spaced-out letters, length). It prints a "review" line of says that
  mostly repeat their caption; the writer rewrites those so the voice adds something.
- `check-speech.py` (faster-whisper small.en, on the CPU) transcribes each clip and fails
  it for wrong or missing words, a pause mid-sentence, or a long tail. It already treats
  spellings like "P1" and "P one", "sign -in" and "sign-in", and "licence" and "license"
  as the same. When it fails a clip that sounds right, add the pair instead of rewording
  the line: a name of this series goes in the script's `narration.heard_as`, and a general
  English pair in `check-speech.py`'s `SAME_WORD`, `SAME_PHRASE` or `NUMBER_WORDS`.
- A clip that fails twice was misread by the voice: reword it around the word (the known
  ones are in `SCRIPT_FORMAT.md`). Ask the user to listen as well, because Whisper can
  hear a word correctly that still sounds wrong; the user caught "A P ... I" by ear.
- A brand name the voice gets wrong everywhere goes in the script's
  `narration.pronunciations`, such as `["\\bAcmeX\\b", "Acme ex"]`. Keep everything
  about one series (its names, cast, colours and pronunciations) in its scripts and the
  writer and auditor tasks, never in the engine.

## extending the engine

Add a layout in `player.html`: a branch in `buildScene`, its ids in `elementIdsOf`, and
CSS. Keep every visual a function of `t`; a CSS transition or a timer breaks seeking and
the MP4 export. Things that animate must fall inside `animationWindows`, or the exporter
reuses a stale frame. Fix the plugin's `video/engine` as well as the project's copy, so
later projects get the fix.

Bash reads `produce.sh` as it runs, so overwriting it in place breaks every production in
flight. Replace a project's engine files atomically, by writing a new file and renaming it
over the old.
