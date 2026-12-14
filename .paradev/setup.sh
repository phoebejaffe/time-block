#!/usr/bin/env bash
# Paradev workspace setup: install dependencies, copy gitignored local files
# from the main checkout, and reserve a deterministic dev-server port.
set -euo pipefail
cd "$(dirname "$0")/.."

npm ci

# Browsers for `npm run test:e2e` (shared ~/Library/Caches cache; no-op once
# installed).
npx playwright install chromium webkit

root="${SUPERSET_ROOT_PATH:-${PARADEV_ROOT_PATH:-}}"
if [ -n "$root" ]; then
  # .env* files are gitignored, so fresh worktrees have none (see AGENTS.md).
  for f in "$root"/.env "$root"/.env.*; do
    [ -f "$f" ] || continue
    [ "$(basename "$f")" = ".env.example" ] && continue
    cp "$f" .
  done
  # Machine-local agent notes/config that should follow every worktree.
  for f in AGENTS.local.md .devin/config.local.json; do
    if [ -f "$root/$f" ]; then
      mkdir -p "$(dirname "$f")"
      cp "$root/$f" "$f"
    fi
  done
else
  echo "setup: SUPERSET_ROOT_PATH unset; skipping .env copy" >&2
fi

port="$(node .paradev/port.cjs reserve "$(pwd)")"
echo "setup: reserved dev-server port $port for this workspace"
