#!/usr/bin/env bash
# Local dev stack in one terminal: static site + Auth emulator + studio.
#
#   scripts/dev.sh          # Ctrl+C stops all three
#
#   http://localhost:8080        site (no caching: -c-1)
#   http://127.0.0.1:4000/auth   emulator UI (accounts, claims)
#   http://127.0.0.1:8787        studio API (generator window backend)
#
# Emulator state persists in .firebase-emulator/ — written on a clean exit,
# which is why Ctrl+C here waits for the emulator to finish exporting.
set -euo pipefail
cd "$(dirname "$0")/.."

[[ -e web/frames ]] || ln -sfn ../output/sets web/frames
[[ -d studio/node_modules ]] || (cd studio && npm install --silent)

cleanup() {
  trap - INT TERM EXIT
  echo
  echo "[dev] stopping…"
  # SIGINT to our whole process group (what Ctrl+C does anyway): the
  # emulator exports its state on it, the others just exit.
  kill -INT 0 2>/dev/null || true
  wait 2>/dev/null || true
  echo "[dev] stopped"
}
trap cleanup INT TERM EXIT

prefix() { sed -u "s/^/[$1] /"; }

(cd web && exec npx --yes http-server -p 8080 -c-1 -s) 2>&1 | prefix web &
firebase emulators:start --only auth --project demo-fractals \
  --import .firebase-emulator --export-on-exit .firebase-emulator 2>&1 | prefix auth &

# The studio verifies tokens against the emulator: wait until it's up.
for _ in $(seq 1 60); do curl -sf http://127.0.0.1:9099/ >/dev/null && break; sleep 0.5; done
node studio/server.js 2>&1 | prefix studio &

echo "[dev] site http://localhost:8080 · emulator UI http://127.0.0.1:4000/auth · studio http://127.0.0.1:8787"
wait
