#!/bin/bash
# Speaks every beat of a script with Chatterbox: narrate.sh <script.json> <audio-dir>
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
VENV="${CHATTERBOX_VENV:-$HOME/.local/share/chatterbox/venv}"
bash "$HERE/setup-chatterbox.sh" >/dev/null
# CHATTERBOX_WEIGHTS names a local snapshot folder (a glob is fine), read offline.
if [ -n "${CHATTERBOX_WEIGHTS:-}" ]; then export HF_HUB_OFFLINE=1; fi
if [ -z "${CUDA_VISIBLE_DEVICES:-}" ] && command -v nvidia-smi >/dev/null; then
  export CUDA_VISIBLE_DEVICES="$(nvidia-smi --query-gpu=index,memory.used --format=csv,noheader,nounits | sort -t, -k2 -n | head -1 | cut -d, -f1)"
fi
"$VENV/bin/python" -I "$HERE/narrate.py" "$@" 2> >(grep -v -E 'Sampling|Warning|warn\(|sdpa|PerthNet|self.gen = ' >&2)
