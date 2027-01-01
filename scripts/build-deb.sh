#!/usr/bin/env bash
# Builds the speechd-reader-host .deb from the committed HEAD into _build/deb/
# (what a GitHub release carries; the PPA builds its own, see upload-ppa.sh).
# Needs devscripts and debhelper.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
export DEBFULLNAME=${DEBFULLNAME:-"Grigory Tuboltsev"}
export DEBEMAIL=${DEBEMAIL:-"gtubolcev@gmail.com"}
UPSTREAM=$("$ROOT/scripts/version.sh")

WORK=$ROOT/_build/deb
rm -rf "$WORK"
mkdir -p "$WORK/src"
git -C "$ROOT" archive --format=tar HEAD -- LICENSE host tests/test_host.py debian | tar -x -C "$WORK/src"
cd "$WORK/src"
dch -b --newversion "$UPSTREAM-1" --distribution unstable --force-distribution \
  "Build of $(git -C "$ROOT" rev-parse --short=7 HEAD)."
dpkg-buildpackage -us -uc -b
ls -l "$WORK"/*.deb
