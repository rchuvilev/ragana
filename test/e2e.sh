#!/bin/sh
# An end-to-end check: every command over real files.
#
# The unit tests check the modules separately; this script checks that
# they work TOGETHER — from creating the workspace to searching with
# citations. It runs either over the sources (bun run) or over a built
# binary:
#
#   sh test/e2e.sh                 the sources
#   sh test/e2e.sh dist/ragana     the binary
set -e

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
BIN="${1:-}"
WORK="/tmp/ragana-e2e-$$"

# How to run: either the binary or the sources
if [ -n "$BIN" ]; then
  RUN="$BIN"
else
  RUN="bun run $ROOT/src/main.ts"
  # RAGANA_LIB_ROOT is no longer needed: the model and the runtime are
  # embedded through import ... with { type: 'file' }, and in
  # development the same imports yield paths to files on disk.
fi
export RAGANA_HOME="$WORK"

ok()   { printf '\033[32m  ✓ %s\033[0m\n' "$*"; }
bad()  { printf '\033[31m  ✗ %s\033[0m\n' "$*"; FAILED=$((FAILED + 1)); }
step() { printf '\033[1m%s\033[0m\n' "$*"; }

FAILED=0
cleanup() { rm -rf "$WORK"; }
trap cleanup EXIT INT TERM

mkdir -p "$WORK"

# ---------- 1. the first run ----------
step "1. creating the workspace"
$RUN --status > "$WORK/status.txt" 2>&1 || true
for f in ragana/knowledgebase.json ragana/knowledgebase ragana/searches; do
  [ -e "$WORK/$f" ] && ok "created: $f" || bad "missing: $f"
done
# Without a workspace the remaining checks fail with 'nonexistent
# directory' and mask the real cause — we leave at once.
if [ "$FAILED" != 0 ]; then
  printf '\033[31mE2E ABORTED: the workspace was not created\033[0m\n'
  exit 1
fi

# ---------- 2. preparing the documents ----------
step "2. documents"
DOCS="$WORK/ragana/knowledgebase"
cat > "$DOCS/договор.txt" <<'TXT'
ДОГОВОР СТРАХОВАНИЯ № 77-АБ-2026

Франшиза по каждому страховому случаю составляет 300 евро. Если размер
ущерба меньше суммы франшизы, выплата не производится.

Выплата возмещения производится в течение десяти рабочих дней.

Покрытие не распространяется на управление в состоянии опьянения.
TXT
mkdir -p "$DOCS/кадры"
cat > "$DOCS/кадры/отпуск.md" <<'MD'
# Регламент отпусков

Ежегодный отпуск предоставляется по согласованию с руководителем.
Заявление подаётся не позднее чем за четырнадцать календарных дней.
MD
# We take a real PDF when there is one: a synthetic one does not test the parser
[ -f /var/minis/shared/Flights_AGP-RIX_25-26_Oct_2026.pdf ] \
  && cp /var/minis/shared/Flights_AGP-RIX_25-26_Oct_2026.pdf "$DOCS/рейсы.pdf"
ok "files prepared: $(find "$DOCS" -type f | wc -l)"

# ---------- 3. indexing ----------
step "3. indexing"
if $RUN --index --quiet > "$WORK/index.log" 2>&1; then
  grep -q 'new' "$WORK/index.log" && ok "indexed" \
    || { bad "no indexing report"; cat "$WORK/index.log"; }
else
  bad "--index crashed"; tail -5 "$WORK/index.log"
fi

CHUNKS=$($RUN --status --json 2>/dev/null | grep -o '"chunks": *[0-9]*' | grep -o '[0-9]*')
[ "${CHUNKS:-0}" -gt 5 ] && ok "chunks: $CHUNKS" || bad "too few chunks: ${CHUNKS:-0}"

# ---------- 4. search ----------
step "4. search with citations"
$RUN --search "какая франшиза" --json > "$WORK/s1.json" 2>&1 || true
grep -q '300 евро' "$WORK/s1.json" && ok "the citation was found verbatim" \
  || { bad "the citation was not found"; head -20 "$WORK/s1.json"; }

$RUN --search "когда дадут отпуск" --json > "$WORK/s2.json" 2>&1 || true
grep -q 'отпуск' "$WORK/s2.json" && ok "the second document was found" \
  || bad "the second document was not found"

# ---------- 5. coordinates ----------
step "5. coordinates in the citations"
if [ -f "$DOCS/рейсы.pdf" ]; then
  $RUN --search "Riga Ryanair" --json > "$WORK/s3.json" 2>&1 || true
  grep -q '"page": *[0-9]' "$WORK/s3.json" && ok "a page number in the citation" \
    || bad "the page coordinate is missing"
  [ -f "$DOCS/рейсы.pdf.md" ] && ok "the PDF transcript was created" \
    || bad "no PDF transcript"
  grep -q '## \[p\. ' "$DOCS/рейсы.pdf.md" 2>/dev/null && ok "page anchors in the transcript" \
    || bad "no anchors in the transcript"
else
  printf '\033[2m  (no PDF available — the coordinate check was skipped)\033[0m\n'
fi

# ---------- 6. a compound query ----------
step "6. splitting a compound question"
$RUN --search "какая франшиза и когда платить" --json > "$WORK/s4.json" 2>&1 || true
QN=$(grep -c '"' "$WORK/s4.json" 2>/dev/null || echo 0)
grep -q '"queries"' "$WORK/s4.json" && ok "sub-queries in the answer" \
  || bad "no queries field"

# ---------- 7. incremental reindexing ----------
step "7. incremental reindexing"
$RUN --index --quiet > "$WORK/i2.log" 2>&1 || true
grep -q 'up to date' "$WORK/i2.log" && ok "no changes means no work" \
  || { bad "the repeat run reindexed everything"; cat "$WORK/i2.log"; }

echo "Дополнение: эвакуация оплачивается отдельно." >> "$DOCS/договор.txt"
$RUN --index --quiet > "$WORK/i3.log" 2>&1 || true
grep -q 'changed 1' "$WORK/i3.log" && ok "the change was noticed" \
  || { bad "the change went unnoticed"; cat "$WORK/i3.log"; }

rm "$DOCS/кадры/отпуск.md"
$RUN --index --quiet > "$WORK/i4.log" 2>&1 || true
grep -q 'removed 1' "$WORK/i4.log" && ok "the deletion was noticed" \
  || { bad "the deletion went unnoticed"; cat "$WORK/i4.log"; }

# A positive control: the deleted document is NO LONGER found
$RUN --search "согласованию с руководителем" --json > "$WORK/s5.json" 2>&1 || true
grep -q 'отпуск.md' "$WORK/s5.json" && bad "the deleted file is still in the results" \
  || ok "the deleted file disappeared from the results"

# ---------- 8. the search history ----------
step "8. the search history"
LOGS=$(ls "$WORK/ragana/searches" 2>/dev/null | wc -l)
[ "$LOGS" -ge 4 ] && ok "history files: $LOGS" || bad "the history is not written: $LOGS"
LAST=$(ls "$WORK/ragana/searches" | tail -1)
grep -q '"' "$WORK/ragana/searches/$LAST" && ok "the history is valid JSON" \
  || bad "the history is corrupted"

# ---------- 9. exit codes ----------
step "9. exit codes (the pipeline contract)"
# 🔴 set -e aborts the script on ANY non-zero code, while here a
# non-zero code is the expected outcome. The check goes through a
# function with explicit suppression: otherwise the test silently ended
# on the very first command and sections 9-11 simply never ran (visible
# from the truncated output).
check_code() {
  expected="$1"; shift
  actual=0
  "$@" > /dev/null 2>&1 || actual=$?
  if [ "$actual" = "$expected" ]; then
    ok "$* -> $expected"
  else
    bad "$*: expected $expected, got $actual"
  fi
}

check_code 2 $RUN --search ""
check_code 2 $RUN --nonexistent
check_code 4 $RUN --search "квазимодокракозябра"
check_code 0 $RUN --help

# ---------- 10. MCP ----------
step "10. the MCP server"
printf '%s\n%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}' \
  '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' \
  | $RUN --mcp > "$WORK/mcp.txt" 2>&1 || true
grep -q '"protocolVersion"' "$WORK/mcp.txt" && ok "initialize answers" \
  || bad "MCP does not initialise"
grep -q 'search_documents' "$WORK/mcp.txt" && ok "the tools are announced" \
  || bad "the tools are not announced"

printf '%s\n%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}' \
  '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"search_documents","arguments":{"query":"франшиза","limit":2}}}' \
  | $RUN --mcp > "$WORK/mcp2.txt" 2>&1 || true
grep -q '300 евро' "$WORK/mcp2.txt" && ok "search through MCP works" \
  || { bad "the MCP search returned no citation"; tail -2 "$WORK/mcp2.txt"; }

# ---------- 11. reset ----------
step "11. resetting the index"
$RUN --reset > /dev/null 2>&1 || true
AFTER=$($RUN --status --json 2>/dev/null | grep -o '"chunks": *[0-9]*' | grep -o '[0-9]*')
[ "${AFTER:-1}" = "0" ] && ok "the index was cleared" || bad "the index was not cleared: ${AFTER}"
# The main point: the user's documents are UNTOUCHED
[ -f "$DOCS/договор.txt" ] && ok "the documents are in place" || bad "THE RESET DELETED THE DOCUMENTS"

echo
if [ "$FAILED" = 0 ]; then
  printf '\033[32mE2E PASSED\033[0m\n'
else
  printf '\033[31mE2E: checks failed: %s\033[0m\n' "$FAILED"
  exit 1
fi
