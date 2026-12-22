#!/usr/bin/env bash
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$SCRIPT_DIR"
if [ "$#" -gt 0 ]; then
  exec node "$SCRIPT_DIR/tools/download-voice-models.mjs" "$@"
fi
exec node "$SCRIPT_DIR/tools/download-voice-models.mjs" --interactive
