#!/bin/bash
# Fast-forward a deployment branch and watch its GitHub Actions deploy.
set -euo pipefail

cd "$(dirname "$0")/.."

usage() {
  cat >&2 <<'USAGE'
Usage:
  scripts/deploy-environment.sh production [--no-wait] [--dry-run]
  scripts/deploy-environment.sh staging [ref] [--no-wait] [--dry-run]

production always deploys origin/main. staging deploys the given ref, or HEAD
when omitted. The deployment branch must be able to fast-forward to the target;
this script never force-pushes shared deployment branches.
USAGE
}

if [[ $# -lt 1 ]]; then
  usage
  exit 1
fi

ENVIRONMENT="$1"
shift

case "$ENVIRONMENT" in
  production)
    BRANCH="production"
    WORKFLOW="deploy.yml"
    TARGET_REF="origin/main"
    ;;
  staging)
    BRANCH="staging"
    WORKFLOW="deploy-staging.yml"
    TARGET_REF="HEAD"
    ;;
  -h|--help)
    usage
    exit 0
    ;;
  *)
    usage
    exit 1
    ;;
esac

WAIT_FOR_DEPLOY=1
DRY_RUN=0
REF_GIVEN=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --no-wait)
      WAIT_FOR_DEPLOY=0
      ;;
    --dry-run)
      DRY_RUN=1
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    --)
      ;;
    -*)
      echo "Unknown option: $1" >&2
      usage
      exit 1
      ;;
    *)
      if [[ "$ENVIRONMENT" == "production" ]]; then
        echo "production deploys origin/main; it does not take a ref argument." >&2
        usage
        exit 1
      fi
      if [[ "$REF_GIVEN" -eq 1 ]]; then
        echo "Only one staging ref may be given." >&2
        usage
        exit 1
      fi
      TARGET_REF="$1"
      REF_GIVEN=1
      ;;
  esac
  shift
done

if [[ $# -gt 0 ]]; then
  echo "Unexpected trailing arguments: $*" >&2
  usage
  exit 1
fi

printf '==> Fetching deployment refs\n'
git fetch origin

if ! TARGET_COMMIT="$(git rev-parse --verify "${TARGET_REF}^{commit}" 2>/dev/null)"; then
  if [[ "$TARGET_REF" != origin/* ]] && TARGET_COMMIT="$(git rev-parse --verify "origin/${TARGET_REF}^{commit}" 2>/dev/null)"; then
    TARGET_REF="origin/$TARGET_REF"
  else
    echo "Could not resolve deploy target ref: $TARGET_REF" >&2
    exit 1
  fi
fi
if ! REMOTE_COMMIT="$(git rev-parse --verify "origin/${BRANCH}^{commit}" 2>/dev/null)"; then
  echo "Could not resolve remote deployment branch: origin/$BRANCH" >&2
  exit 1
fi

TARGET_SHORT="$(git rev-parse --short "$TARGET_COMMIT")"
REMOTE_SHORT="$(git rev-parse --short "$REMOTE_COMMIT")"

if [[ "$REMOTE_COMMIT" == "$TARGET_COMMIT" ]]; then
  echo "origin/$BRANCH already deploys $TARGET_SHORT; nothing to push."
  exit 0
fi

if ! git merge-base --is-ancestor "$REMOTE_COMMIT" "$TARGET_COMMIT"; then
  cat >&2 <<EOF2
origin/$BRANCH ($REMOTE_SHORT) is not an ancestor of $TARGET_REF ($TARGET_SHORT).
This script only fast-forwards shared deployment branches. Rebase/merge the
deployment branch first, or choose a target that contains origin/$BRANCH.
EOF2
  exit 1
fi

if [[ "$DRY_RUN" -eq 1 ]]; then
  echo "Dry run: would push $TARGET_REF ($TARGET_COMMIT) to origin/$BRANCH and watch $WORKFLOW."
  exit 0
fi

printf '==> Deploying %s (%s) to %s\n' "$TARGET_REF" "$TARGET_SHORT" "origin/$BRANCH"
git push origin "${TARGET_COMMIT}:refs/heads/${BRANCH}"

if [[ "$WAIT_FOR_DEPLOY" -eq 0 ]]; then
  echo "Pushed origin/$BRANCH to $TARGET_SHORT. Deploy workflow is running asynchronously."
  exit 0
fi

if ! command -v gh >/dev/null 2>&1; then
  echo "gh is not installed; pushed successfully, but cannot watch the deploy workflow." >&2
  exit 0
fi
if ! gh auth status >/dev/null 2>&1; then
  echo "gh is not authenticated; pushed successfully, but cannot watch the deploy workflow." >&2
  exit 0
fi

printf '==> Waiting for %s run for %s\n' "$WORKFLOW" "$TARGET_SHORT"
RUN_LINE=""
for _ in $(seq 1 20); do
  RUN_LINE="$(gh run list \
    --workflow "$WORKFLOW" \
    --branch "$BRANCH" \
    --limit 10 \
    --json databaseId,headSha,url \
    --jq ".[] | select(.headSha == \"$TARGET_COMMIT\") | [.databaseId, .url] | @tsv" \
    2>/dev/null | head -n 1 || true)"
  if [[ -n "$RUN_LINE" ]]; then
    break
  fi
  sleep 3
done

if [[ -z "$RUN_LINE" ]]; then
  echo "Pushed successfully, but no matching GitHub Actions run appeared within a minute." >&2
  exit 2
fi

RUN_ID="$(printf '%s' "$RUN_LINE" | cut -f1)"
RUN_URL="$(printf '%s' "$RUN_LINE" | cut -f2)"
echo "Deploy workflow: $RUN_URL"

if gh run watch "$RUN_ID" --exit-status; then
  echo "$ENVIRONMENT deploy succeeded at $TARGET_SHORT."
else
  status=$?
  echo "$ENVIRONMENT deploy workflow failed or was cancelled; inspect: $RUN_URL" >&2
  exit "$status"
fi
