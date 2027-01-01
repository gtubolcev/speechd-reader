#!/usr/bin/env bash
# Prints the upstream version of speechd-reader-host for the committed HEAD:
# <version in extension/manifest.json> when the host is as tagged v<version>,
# <version>~git<UTC date and time>.<commit> before that tag exists (so that
# the release is newer), <version>+git... for a host changed after it. The
# date and commit are of the last commit that changed what the package holds.
set -euo pipefail
cd "$(dirname "$0")/.."
SOURCES=(LICENSE host tests/test_host.py)
VERSION=$(git show HEAD:extension/manifest.json | python3 -I -c 'import json, sys; print(json.load(sys.stdin)["version"])')
CODE=$(git log -1 --format=%H -- "${SOURCES[@]}")
GIT=git$(TZ=UTC0 git log -1 --date=format-local:%Y%m%d%H%M%S --format=%cd "$CODE").$(git rev-parse --short=7 "$CODE")
if ! git rev-parse -q --verify "refs/tags/v$VERSION" >/dev/null; then
  echo "$VERSION~$GIT"
elif git diff --quiet "v$VERSION" HEAD -- "${SOURCES[@]}"; then
  echo "$VERSION"
else
  echo "$VERSION+$GIT"
fi
