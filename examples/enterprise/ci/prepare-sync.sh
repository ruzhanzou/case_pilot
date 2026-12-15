#!/bin/sh
# Run in a full, disposable checkout of the internal repository. Never push here.
set -eu

if [ "$(git rev-parse --is-shallow-repository)" != false ] || [ -n "$(git status --porcelain)" ]; then
    echo "A clean checkout with full history is required" >&2
    exit 1
fi
if [ "$(git remote get-url origin)" = "$(git remote get-url upstream)" ]; then
    echo "Configure the internal origin and a separate, read-only upstream" >&2
    exit 1
fi

git fetch --no-tags origin refs/heads/master:refs/remotes/origin/master
git fetch --no-tags upstream refs/heads/master:refs/remotes/upstream/master
base=refs/remotes/origin/master
source=refs/remotes/upstream/master
if ! git merge-base "$base" "$source" >/dev/null; then
    echo "Repositories have no common history" >&2
    exit 1
fi
if git merge-base --is-ancestor "$source" "$base"; then
    echo "Upstream is already included" >&2
    exit 0
fi

branch="sync/upstream-$(git rev-parse --short=12 "$source")"
if git ls-remote --exit-code --heads origin "refs/heads/$branch" >/dev/null; then
    echo "Already prepared: $branch" >&2
    exit 0
else
    status=$?
    [ "$status" = 2 ] || exit "$status"
fi
git switch --no-track -c "$branch" "$base" >&2
if ! git merge --no-ff --no-edit "$source" >&2; then
    git diff --name-only --diff-filter=U > sync-conflicts.txt
    cat sync-conflicts.txt >&2
    exit 1
fi
printf '%s\n' "$branch"
