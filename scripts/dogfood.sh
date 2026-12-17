#!/usr/bin/env bash
# Run Claude Code interactively through `costslip run` in the Fireworks Nexus sandbox HOME.
# Same recipe as ~/fireworks-uf/nx-claude.sh (no Claude login, no secrets in this file).
# Usage: scripts/dogfood.sh [claude args...]     e.g. scripts/dogfood.sh -p "pong" --output-format json
set -euo pipefail
SB=/root/fireworks-uf/tahap0/sandbox-home
WORK=/root/fireworks-uf/costslip
cd "$WORK"
exec env -i \
  HOME="$SB" \
  PATH="$WORK/bin:$SB/.local/bin:/usr/local/bin:/usr/bin:/bin" \
  USER="${USER:-root}" SHELL=/bin/bash \
  TERM="${TERM:-xterm-256color}" LANG="${LANG:-C.UTF-8}" \
  NEXUS_CLAUDE_KEY_HELPER=always \
  costslip run -- claude "$@"
