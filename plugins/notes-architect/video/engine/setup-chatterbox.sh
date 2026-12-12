#!/bin/bash
# Creates this account's narration environment, once: Chatterbox to speak, faster-whisper to check.
set -euo pipefail
VENV="${CHATTERBOX_VENV:-$HOME/.local/share/chatterbox/venv}"
if [ -x "$VENV/bin/python" ] && "$VENV/bin/python" -c "import chatterbox, faster_whisper, soundfile" 2>/dev/null; then
  echo "chatterbox ready: $VENV"; exit 0
fi
mkdir -p "$(dirname "$VENV")"
[ -x "$VENV/bin/python" ] || uv venv -q -p 3.11 "$VENV"
uv pip install -q -p "$VENV/bin/python" chatterbox-tts faster-whisper soundfile 'setuptools<80'
echo "chatterbox installed: $VENV"
