#!/bin/sh
# Proves that the binary is self-contained.
#
# 🔴 RUNNING IT WITH node_modules PRESENT PROVES NOTHING: the resolver
# finds the packages on disk, and the external dependencies stay
# invisible. Two defects out of five showed up only after the
# directories were taken away. Hence this exact check: we hide
# everything and see whether it still works.
set -e

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
BIN="${1:-$ROOT/dist/ragana}"
# The daemon outlives the command that starts it; it must not survive
# the workspace this check is about to delete.
WORK="/tmp/ragana-verify-$$"
HIDDEN="/tmp/ragana-hidden-$$"

[ -x "$BIN" ] || { echo "no executable: $BIN"; exit 1; }

say() { printf '\033[1m%s\033[0m\n' "$*"; }
ok()  { printf '\033[32m  ✓ %s\033[0m\n' "$*"; }
bad() { printf '\033[31m  ✗ %s\033[0m\n' "$*"; }

cleanup() {
  pkill -f -- "--serve --project .* --home $WORK" 2>/dev/null || true
  [ -d "$HIDDEN/models" ] && mv "$HIDDEN/models" "$ROOT/models" 2>/dev/null || true
  [ -d "$HIDDEN/node_modules" ] && mv "$HIDDEN/node_modules" "$ROOT/node_modules" 2>/dev/null || true
  rm -rf "$HIDDEN" "$WORK"
}
trap cleanup EXIT INT TERM

mkdir -p "$HIDDEN" "$WORK"

say "hiding the dependencies"
[ -d "$ROOT/models" ] && mv "$ROOT/models" "$HIDDEN/models"
[ -d "$ROOT/node_modules" ] && mv "$ROOT/node_modules" "$HIDDEN/node_modules"
rm -rf "${TMPDIR:-/tmp}/ragana-lib" "${TMPDIR:-/tmp}/ragana-ort"
# Remove the hint pointing at the development directory, otherwise the check is dishonest
unset RAGANA_LIB_ROOT
export RAGANA_HOME="$WORK"
ok "models/ and node_modules/ taken away, caches cleared"

FAILED=0

say "1. creating the workspace"
if "$BIN" --status > /dev/null 2>&1; then
  [ -f "$WORK/ragana/default/knowledgebase.json" ] && ok "the layout was created" \
    || { bad "no knowledgebase.json"; FAILED=1; }
else
  bad "--status did not work"
  # Going further is pointless: without a workspace the remaining
  # checks fail with 'nonexistent directory' and mask the real cause.
  printf '\033[31mCHECK FAILED: the binary does not start\033[0m\n'
  exit 1
fi

say "2. indexing (exercises the whole model)"
printf 'Франшиза составляет 300 евро за каждый страховой случай.\n' \
  > "$WORK/ragana/default/knowledgebase/check.txt"
if "$BIN" --index --quiet > "$WORK/index.log" 2>&1; then
  # We expect 2 files: our check file plus the README.md that is placed
  # when the workspace is created. A strict check for "new 1" failed for
  # exactly that reason — the bug was in the test, not in the code.
  grep -qE 'new [0-9]+' "$WORK/index.log" && ok "files indexed: $(grep -oE 'new [0-9]+' "$WORK/index.log")" \
    || { bad "indexing produced nothing"; cat "$WORK/index.log"; FAILED=1; }
else
  bad "--index crashed"; tail -3 "$WORK/index.log"; FAILED=1
fi

say "3. search"
if "$BIN" --search "какая франшиза" --json > "$WORK/search.json" 2>&1; then
  if grep -q '300 евро' "$WORK/search.json"; then
    ok "citation found"
  else
    bad "citation not found"; head -20 "$WORK/search.json"; FAILED=1
  fi
else
  bad "--search crashed"; tail -3 "$WORK/search.json"; FAILED=1
fi

say "4. the search history"
COUNT=$(ls "$WORK/ragana/default/searches" 2>/dev/null | wc -l)
[ "$COUNT" -ge 1 ] && ok "history records: $COUNT" \
  || { bad "the history is not written"; FAILED=1; }

say "5. an unknown flag is rejected (instead of falling through to the TUI)"
if "$BIN" --nonexistent > "$WORK/bad.log" 2>&1; then
  bad "the unknown flag was accepted"; FAILED=1
else
  grep -q 'unknown flags' "$WORK/bad.log" && ok "refused with a hint" \
    || { bad "an unexpected error"; cat "$WORK/bad.log"; FAILED=1; }
fi

say "6. the daemon spawns itself out of the binary"
# The client re-runs process.execPath — which here is the binary, with
# no node_modules and no models on disk. If that path were wrong the
# agent surfaces would silently return nothing.
if "$BIN" --context "какая франшиза" --k 2 > "$WORK/context.txt" 2>&1; then
  grep -q '300 евро' "$WORK/context.txt" && ok "the context block came back" \
    || { bad "the block has no excerpt"; head -5 "$WORK/context.txt"; FAILED=1; }
else
  bad "--context crashed"; tail -3 "$WORK/context.txt"; FAILED=1
fi

echo
if [ "$FAILED" = 0 ]; then
  printf '\033[32mTHE BINARY IS SELF-CONTAINED\033[0m\n'
else
  printf '\033[31mCHECK FAILED\033[0m\n'
  exit 1
fi
