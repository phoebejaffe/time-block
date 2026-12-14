#!/usr/bin/env bash
# Release this worktree's reserved dev-server port. Setup leaves no other
# running state behind — Paradev stops workspace processes itself.
set -euo pipefail
cd "$(dirname "$0")/.."

node .paradev/port.cjs release "$(pwd)" || echo "teardown: could not release port" >&2
