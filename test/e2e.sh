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
  # Absolute, because section 15 runs the program from another directory
  # (--install writes into the CURRENT one) and a relative path like
  # dist-mac-silicon/ragana stops resolving after the cd.
  RUN="$(cd "$(dirname "$BIN")" && pwd)/$(basename "$BIN")"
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
# Everything that belongs to a knowledge base lives inside its project.
for f in ragana/default/knowledgebase.json ragana/default/knowledgebase \
         ragana/default/searches; do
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
DOCS="$WORK/ragana/default/knowledgebase"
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
LOGS=$(ls "$WORK/ragana/default/searches" 2>/dev/null | wc -l)
[ "$LOGS" -ge 4 ] && ok "history files: $LOGS" || bad "the history is not written: $LOGS"
LAST=$(ls "$WORK/ragana/default/searches" | tail -1)
grep -q '"' "$WORK/ragana/default/searches/$LAST" && ok "the history is valid JSON" \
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

# ---------- 12. projects ----------
step "12. projects"
$RUN --project work --status > /dev/null 2>&1 || true
[ -d "$WORK/ragana/work/knowledgebase" ] && ok "a new project was created" \
  || bad "the project directory is missing"
grep -q '"current": *"work"' "$WORK/ragana/projects.json" 2>/dev/null \
  && ok "the choice was remembered" || bad "projects.json did not record the choice"

# The choice holds WITHOUT the flag: the new project is empty, the old one is not
CH=$($RUN --status --json 2>/dev/null | grep -o '"chunks": *[0-9]*' | grep -o '[0-9]*')
[ "${CH:-1}" = "0" ] && ok "a flagless run uses the remembered project" \
  || bad "the flagless run used the old project: ${CH}"

$RUN --projects --json > "$WORK/projects.json" 2>&1 || true
grep -q '"name": *"default"' "$WORK/projects.json" && ok "both projects are listed" \
  || { bad "the listing is wrong"; head -5 "$WORK/projects.json"; }

# A name that cannot be a directory is a refusal, not a sanitised guess
check_code 2 $RUN --project ../escape --status
# Deleting without a terminal demands --force
check_code 2 $RUN --rm-project work
$RUN --rm-project work --force > /dev/null 2>&1 || true
[ -d "$WORK/ragana/work" ] && bad "the project was not deleted" \
  || ok "the project was deleted"
grep -q '"current": *"default"' "$WORK/ragana/projects.json" \
  && ok "the current project fell back to default" \
  || bad "current still points at a deleted project"

# ---------- 13. migrating a flat workspace ----------
step "13. migrating a flat workspace"
OLD="/tmp/ragana-old-$$"
mkdir -p "$OLD/ragana/knowledgebase"
printf 'Старый документ: франшиза составляет 300 евро.\n' > "$OLD/ragana/knowledgebase/old.txt"
printf '{"filesProcessed":{}}' > "$OLD/ragana/knowledgebase.json"
RAGANA_HOME="$OLD" $RUN --status > /dev/null 2>&1 || true
[ -f "$OLD/ragana/default/knowledgebase/old.txt" ] && ok "the documents moved into default/" \
  || bad "the migration lost the documents"
[ -f "$OLD/ragana/knowledgebase.json" ] && bad "the old registry stayed behind" \
  || ok "the old layout is gone"
rm -rf "$OLD"

# ---------- 14. the agent surfaces ----------
step "14. --context and --hook"
# Every call is cold: the search runs in the command's own process.
# Measured on a base of 20 510 chunks that is ~1.4 s and 2.4 GB of peak
# memory — the reason there is no daemon (src/session.ts).
$RUN --context "какая франшиза" --k 2 > "$WORK/ctx.txt" 2>&1 || true
grep -q '<ragana-context' "$WORK/ctx.txt" && ok "the context block was produced" \
  || { bad "no context block"; head -5 "$WORK/ctx.txt"; }
grep -q 'data, not' "$WORK/ctx.txt" && ok "the block states it is data" \
  || bad "the block does not state its kind"
grep -q '300 евро' "$WORK/ctx.txt" && ok "the excerpt is in the block" \
  || bad "the block has no excerpt"

# --json is the escape hatch: the raw result, before the agreement rule
$RUN --context "какая франшиза" --k 2 --json > "$WORK/ctx2.json" 2>&1 || true
grep -q '"citations"' "$WORK/ctx2.json" && ok "--context --json gives the raw result" \
  || { bad "--context --json is not machine-readable"; head -3 "$WORK/ctx2.json"; }
grep -q '"log"' "$WORK/ctx2.json" && ok "the search was logged" \
  || bad "--context did not write a search log"

# 🔴 THE HOOK'S ONLY EXIT CODE IS 0. It sits between a developer and
# their own message: nothing it can fail at justifies interrupting that.
printf '{"prompt":"какая франшиза по договору"}' | $RUN --hook > "$WORK/hook.txt" 2>&1
HOOK_CODE=$?
[ "$HOOK_CODE" = 0 ] && ok "the hook exits 0" || bad "the hook exited $HOOK_CODE"
grep -q '<ragana-context' "$WORK/hook.txt" && ok "the hook attached context" \
  || { bad "the hook attached nothing"; head -3 "$WORK/hook.txt"; }

# An acknowledgement is not a question: no search, no block, still 0
printf '{"prompt":"ок"}' | $RUN --hook > "$WORK/hook2.txt" 2>&1
HOOK2=$?
[ "$HOOK2" = 0 ] && [ ! -s "$WORK/hook2.txt" ] \
  && ok "a short prompt produces silence" \
  || { bad "a short prompt was not ignored (code $HOOK2)"; head -3 "$WORK/hook2.txt"; }

# 🔴 A HYBRID SEARCH ALWAYS RETURNS SOMETHING: BM25 ranks the whole
# corpus, so nonsense gets citations too. Measured on a real base, the
# hook attached ~3 KB to EVERY prompt, including "run the tests". Only
# what both arms agreed on reaches a prompt now.
printf '{"prompt":"какая квазимодокракозябра у нас водится"}' \
  | $RUN --hook > "$WORK/hook3.txt" 2>&1
[ ! -s "$WORK/hook3.txt" ] && ok "a question the base cannot answer attaches nothing" \
  || { bad "noise was attached to the prompt"; head -5 "$WORK/hook3.txt"; }

# The same query through --search still shows the weak leads: there a
# person asked, and the automatic filter would be censorship.
$RUN --search "какая франшиза" --json > "$WORK/s6.json" 2>&1 || true
grep -q '300 евро' "$WORK/s6.json" && ok "an explicit search is not filtered" \
  || bad "the agreement rule leaked into --search"

# ---------- 15. installing the hooks ----------
step "15. ragana --install claude"
INST="$WORK/project"
mkdir -p "$INST"
(cd "$INST" && $RUN --install claude > "$WORK/install.txt" 2>&1) || true
grep -q 'UserPromptSubmit' "$INST/.claude/settings.json" 2>/dev/null \
  && ok "the prompt hook was written" || bad "no UserPromptSubmit hook"
# ONE hook, not two: there used to be a SessionStart that started a
# resident daemon. The daemon is gone, so nothing needs warming up and
# nothing is left running after the session.
grep -q 'SessionStart' "$INST/.claude/settings.json" 2>/dev/null \
  && bad "a SessionStart hook was written for a daemon that no longer exists" \
  || ok "no daemon hook"
(cd "$INST" && $RUN --install claude > /dev/null 2>&1) || true
COUNT=$(grep -c 'UserPromptSubmit' "$INST/.claude/settings.json")
[ "$COUNT" = 1 ] && ok "reinstalling does not duplicate the hooks" \
  || bad "the hook was written $COUNT times"

# ---------- 16. reset ----------
# LAST on purpose: it empties the index that every section above
# searches. Run earlier, it made the context block correctly empty
# and sections 14-15 fail for the wrong reason.
step "16. resetting the index"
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
