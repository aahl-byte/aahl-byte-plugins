#!/bin/bash
# Produces one video from its script, with quality checks at each step:
#   produce.sh <episode-dir> [gpu-index]
# narrate -> check the speech -> retake failing clips (two rounds) -> build the silent and
# narrated HTML -> render the narrated MP4 -> confirm its frame count and length.
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
EP="$(cd "$1" && pwd)"
VENV="${CHATTERBOX_VENV:-$HOME/.local/share/chatterbox/venv}"
[ -n "${2:-}" ] && export CUDA_VISIBLE_DEVICES="$2"
S="$EP/script.json" A="$EP/audio"
log() { echo "[$(date -u +%H:%M:%S)] $(basename "$EP"): $*"; }

log "narrating"
bash "$HERE/narrate.sh" "$S" "$A" | tail -1 || { log "narration failed"; exit 1; }

for round in 1 2 3; do
  log "speech check, round $round"
  result="$("$VENV/bin/python" -I "$HERE/check-speech.py" "$S" "$A" --json "$A/speech-check.json" 2>/dev/null)"
  echo "$result" | grep -v '^    ' | tail -12
  retake="$(echo "$result" | tail -1 | sed -n 's/.*retake: //p')"
  [ -z "$retake" ] && break
  [ "$round" = 3 ] && { unfixed="$retake"; log "still failing after two retakes: $retake"; break; }
  log "retaking $retake"
  bash "$HERE/narrate.sh" "$S" "$A" --retake "$retake" | tail -1
done

log "building HTML"
node "$HERE/build-episode.mjs" "$S" "$EP/video.html" >/dev/null
node "$HERE/build-episode.mjs" "$S" "$EP/video-narrated.html" --narration "$A" >/dev/null

log "rendering MP4"
rm -f "$EP/video.mp4"
node "$HERE/render.mjs" "$S" "$EP/video.mp4" --narration "$A" > "$EP/render.log" 2>&1 || true
tail -1 "$EP/render.log"
[ -s "$EP/video.mp4" ] || { log "MP4 FAILED; see render.log"; exit 1; }
read -r frames duration < <(ffprobe -v error -select_streams v -count_frames -show_entries stream=nb_read_frames,duration -of csv=p=0 "$EP/video.mp4" | tr ',' ' ' | awk '{print $2, $1}')
log "MP4 has $frames frames, ${duration}s"
[ -n "${unfixed:-}" ] && { log "done, but these clips still fail the speech check: $unfixed"; exit 2; }
log "done"
