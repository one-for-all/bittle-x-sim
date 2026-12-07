#!/usr/bin/env bash
#
# Build the production bundle into docs/ and publish it -- to staging, or to
# production.
#
# `npm run build` in www/ writes into ../docs, which is tracked on purpose: both
# hosts serve docs/ as it is in the repo, with no build step of their own. So a
# deploy is a build, a commit of docs/ (and nothing else) and a push.
#
#   master   -> https://bittlex-sim.petoi.com        GitHub Pages (production)
#   staging  -> https://bittle-x-sim-staging.pages.dev   Cloudflare Pages (staging)
#
# GitHub Pages serves only one branch, so staging lives on Cloudflare Pages:
# project "bittle-x-sim-staging", GitHub-connected, no build command, output
# directory docs, production branch staging (the same setup as
# quaddle-sim-staging). Production stays on GitHub Pages, which serves
# master:/docs.
#
# The intended flow is staging first, then promote:
#
#   ./deploy.sh --staging [message]   on the staging branch: build, commit
#                                     docs/, push staging. Try it at the URL.
#   ./deploy.sh --promote             move master up to staging (fast-forward
#                                     only), so production serves exactly the
#                                     bytes that were tried on staging -- no
#                                     rebuild, no merge of docs/.
#   ./deploy.sh [message]             direct-to-production deploy, from master.
#                                     Staging then has to take master in before
#                                     its next --staging deploy.
#
# Message defaults to "build".
set -euo pipefail

readonly REMOTE="origin"
readonly STAGING_BRANCH="staging"
readonly PRODUCTION_BRANCH="master"
readonly STAGING_URL="https://bittle-x-sim-staging.pages.dev"
readonly PRODUCTION_URL="https://bittlex-sim.petoi.com"

cd "$(dirname "$0")"

die() {
  echo "deploy: $*" >&2
  exit 1
}

MODE=production
case "${1:-}" in
  --staging) MODE=staging; shift ;;
  --promote) MODE=promote; shift ;;
  --*) die "unknown option: $1" ;;
esac

MESSAGE="${1:-build}"
current_branch="$(git rev-parse --abbrev-ref HEAD)"

require_branch() {
  [[ "$current_branch" == "$1" ]] || die "this deploy runs on '$1'; you are on '$current_branch'"
}

# --- preflight -------------------------------------------------------------

preflight() {
  # The build commit should contain only the build output, so start clean.
  if [[ -n "$(git status --porcelain)" ]]; then
    git status --short >&2
    die "working tree is not clean; commit or stash first"
  fi

  # A dev server (`npm run start` / `npm run prod`) watches the sources and
  # reruns wasm-pack into the same ../pkg the build uses; the two clobber each
  # other and the build can bundle a half-written or stale wasm. Refuse while
  # one is running.
  local project_dir pid cwd
  project_dir="$(pwd -P)"
  for pid in $(pgrep -f 'rspack|wasm-pack' || true); do
    cwd="$(lsof -a -p "$pid" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p')"
    if [[ "$cwd" == "$project_dir" || "$cwd" == "$project_dir"/* ]]; then
      ps -o pid=,command= -p "$pid" >&2
      die "a dev server or wasm-pack build is running in this project; stop it first"
    fi
  done
}

# --- build + commit --------------------------------------------------------

# Sets COMMITTED to 1 if a build commit was made, 0 if docs/ came out
# unchanged. (Not an exit status: calling it in `if` or `||` would turn off
# set -e inside it, and a failed build would carry on.)
COMMITTED=0
build_and_commit() {
  echo "==> building into docs/"
  (cd www && npm run build)

  # The build wipes docs/ and recreates it from www/static; make sure the custom
  # domain survived, or GitHub Pages drops it once this reaches master.
  [[ -f docs/CNAME ]] || die "docs/CNAME missing after build"

  # Anything changed outside docs/ means the build touched source (e.g. a
  # rewritten package-lock.json); stop rather than ship it silently.
  local outside_docs
  outside_docs="$(git status --porcelain -- . ':(exclude)docs')"
  if [[ -n "$outside_docs" ]]; then
    echo "$outside_docs" >&2
    die "build changed files outside docs/; review them before deploying"
  fi

  git add -A docs
  if git diff --cached --quiet; then
    echo "==> build output unchanged"
    return
  fi

  git diff --cached --stat | tail -n 1
  git commit --quiet -m "$MESSAGE"
  COMMITTED=1
}

# --- modes -----------------------------------------------------------------

case "$MODE" in
  staging)
    require_branch "$STAGING_BRANCH"
    preflight
    git fetch --quiet "$REMOTE" "$PRODUCTION_BRANCH"
    # Promotion is a fast-forward of master to staging, so staging must already
    # contain everything production has.
    if ! git merge-base --is-ancestor "$REMOTE/$PRODUCTION_BRANCH" HEAD; then
      die "$REMOTE/$PRODUCTION_BRANCH has commits that $STAGING_BRANCH does not; merge them in first:  git merge $REMOTE/$PRODUCTION_BRANCH"
    fi
    if git fetch --quiet "$REMOTE" "$STAGING_BRANCH" 2>/dev/null \
      && ! git merge-base --is-ancestor "$REMOTE/$STAGING_BRANCH" HEAD; then
      die "local $STAGING_BRANCH is behind $REMOTE/$STAGING_BRANCH; pull first"
    fi
    build_and_commit
    # Push even when the build is unchanged: source commits on staging still
    # need to reach the remote, and a no-op push is harmless.
    echo "==> pushing $STAGING_BRANCH"
    git push --set-upstream "$REMOTE" "$STAGING_BRANCH"
    echo "==> deployed $(git rev-parse --short HEAD) to $REMOTE/$STAGING_BRANCH;"
    echo "    Cloudflare publishes it in a minute or so at $STAGING_URL"
    ;;

  promote)
    git fetch --quiet "$REMOTE" "$STAGING_BRANCH" "$PRODUCTION_BRANCH"
    if ! git merge-base --is-ancestor "$REMOTE/$PRODUCTION_BRANCH" "$REMOTE/$STAGING_BRANCH"; then
      die "$REMOTE/$PRODUCTION_BRANCH is not an ancestor of $REMOTE/$STAGING_BRANCH, so promoting would not be a fast-forward. Merge master into staging, deploy staging again, try it, then promote."
    fi
    echo "==> promoting $(git rev-parse --short "$REMOTE/$STAGING_BRANCH") to $PRODUCTION_BRANCH"
    git push "$REMOTE" "$REMOTE/$STAGING_BRANCH:refs/heads/$PRODUCTION_BRANCH"
    # Keep a local master in step, if it can follow without a merge.
    if git merge-base --is-ancestor "$PRODUCTION_BRANCH" "$REMOTE/$STAGING_BRANCH" 2>/dev/null; then
      if [[ "$current_branch" == "$PRODUCTION_BRANCH" ]]; then
        git merge --quiet --ff-only "$REMOTE/$STAGING_BRANCH"
      else
        git branch --force --no-track "$PRODUCTION_BRANCH" "$REMOTE/$STAGING_BRANCH"
        git branch --quiet --set-upstream-to="$REMOTE/$PRODUCTION_BRANCH" "$PRODUCTION_BRANCH"
      fi
    fi
    echo "==> GitHub Pages serves it in a minute or so at $PRODUCTION_URL"
    ;;

  production)
    require_branch "$PRODUCTION_BRANCH"
    preflight
    git fetch --quiet "$REMOTE" "$PRODUCTION_BRANCH"
    if ! git merge-base --is-ancestor "$REMOTE/$PRODUCTION_BRANCH" HEAD; then
      die "local $PRODUCTION_BRANCH is behind $REMOTE/$PRODUCTION_BRANCH; pull first"
    fi
    build_and_commit
    if [[ "$COMMITTED" == 0 ]]; then
      echo "==> nothing to deploy"
      exit 0
    fi
    git push "$REMOTE" "$PRODUCTION_BRANCH"
    echo "==> deployed $(git rev-parse --short HEAD) to $REMOTE/$PRODUCTION_BRANCH"
    ;;
esac
