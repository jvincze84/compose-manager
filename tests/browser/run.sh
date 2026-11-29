#!/usr/bin/env bash
# Headless-Chromium tests for the frontend (Playwright in Docker, nothing installed on the host).
# Usage: tests/browser/run.sh                 # test the working tree
#        TERM_JS=/path/to/other/term.js tests/browser/run.sh   # test another version of term.js
# The Playwright image is ~2 GB (pulled once). `npm install playwright` needs network
# (cached in /tmp/cm-playwright-npm); the tests themselves only use 127.0.0.1.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
IMAGE="mcr.microsoft.com/playwright:v1.56.0-noble"   # keep in sync with the playwright npm version below
mkdir -p /tmp/cm-playwright-npm
extra=()
if [[ -n "${TERM_JS:-}" ]]; then extra=(-v "$TERM_JS:/tmp/term-under-test.js:ro" -e TERM_JS=/tmp/term-under-test.js); fi
exec docker run --rm --ipc=host --network host -v "$ROOT:/work:ro" -v /tmp/cm-playwright-npm:/npm "${extra[@]}" "$IMAGE" bash -c '
  set -e
  mkdir -p /tmp/t && cd /tmp/t
  cp /work/tests/browser/*.mjs .
  npm install --silent --no-audit --no-fund --cache /npm playwright@1.56.0 >/dev/null
  for f in *.test.mjs; do echo "== $f"; node "$f"; done
'
