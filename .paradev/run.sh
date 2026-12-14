#!/usr/bin/env bash
# Run the dev server on this workspace's reserved port (vite.config.ts reads
# PORT with strictPort). Falls back to probing for a free port if setup never
# reserved one (e.g. a worktree that predates this config).
set -euo pipefail
cd "$(dirname "$0")/.."

port="$(node .paradev/port.cjs get "$(pwd)")"
if [ -z "$port" ]; then
  port="$(node .paradev/port.cjs free)"
fi

echo "Starting dev server on http://localhost:$port"
exec env PORT="$port" npm run dev
