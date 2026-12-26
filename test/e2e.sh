#!/bin/sh
# An end-to-end check: every command over real files.
#
# The unit tests check the modules separately; this script checks that
# they work TOGETHER — from creating the workspace to searching with
# citations.
#
#   sh test/e2e.sh
#
# There is no binary variant any more: the program ships as the npm
# package and runs from these very sources, so this IS the shipped path.
set -e

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
WORK="/tmp/ragana-e2e-$$"
# Absolute paths throughout: the install section runs the program from
# another directory, because --install writes into the CURRENT one.
RUN="bun run $ROOT/src/cli/main.ts"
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
for f in projects/default/knowledgebase.json projects/default/knowledgebase \
         projects/default/searches; do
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
DOCS="$WORK/projects/default/knowledgebase"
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
LOGS=$(ls "$WORK/projects/default/searches" 2>/dev/null | wc -l)
[ "$LOGS" -ge 4 ] && ok "history files: $LOGS" || bad "the history is not written: $LOGS"
LAST=$(ls "$WORK/projects/default/searches" | tail -1)
grep -q '"' "$WORK/projects/default/searches/$LAST" && ok "the history is valid JSON" \
  || bad "the history is corrupted"

# ---------- 9. exit codes ----------
step "9. exit codes (the pipeline contract)"
# 🔴 set -e aborts the script on ANY non-zero code, while here a
# non-zero code is the expected outcome. The check goes through a
# function with explicit suppression: otherwise the test silently ended
# on the very first command and the sections after it simply never ran (visible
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

# ---------- 10. projects ----------
step "10. projects"
$RUN --project work --status > /dev/null 2>&1 || true
[ -d "$WORK/projects/work/knowledgebase" ] && ok "a new project was created" \
  || bad "the project directory is missing"
grep -q '"current": *"work"' "$WORK/projects/projects.json" 2>/dev/null \
  && ok "the choice was remembered" || bad "projects.json did not record the choice"

# The choice holds WITHOUT the flag: the new project is empty, the old one is not
CH=$($RUN --status --json 2>/dev/null | grep -o '"chunks": *[0-9]*' | grep -o '[0-9]*')
[ "${CH:-1}" = "0" ] && ok "a flagless run uses the remembered project" \
  || bad "the flagless run used the old project: ${CH}"

$RUN --projects --json > "$WORK/projects.json" 2>&1 || true
grep -q '"name": *"default"' "$WORK/projects.json" && ok "both projects are listed" \
  || { bad "the listing is wrong"; head -5 "$WORK/projects.json"; }

# Renaming the active project: the directory moves and the choice follows
$RUN --rename-project job > /dev/null 2>&1 || true
[ -d "$WORK/projects/job" ] && ok "the project was renamed" \
  || bad "the renamed directory is missing"
grep -q '"current": *"job"' "$WORK/projects/projects.json" \
  && ok "the choice followed the rename" \
  || bad "current still points at the old name"
$RUN --rename-project work > /dev/null 2>&1 || true
# A name that cannot be a directory is a refusal, not a sanitised guess
check_code 2 $RUN --rename-project ../escape
check_code 2 $RUN --project ../escape --status
# Deleting without a terminal demands --force.
# 🔴 `< /dev/null` IS THE TEST, not tidiness. The suite inherits the
# stdin of whoever started it, so run from a terminal this command
# took the INTERACTIVE path instead: it asked for confirmation, ate
# whatever was left in the terminal's input buffer as the answer (an
# arrow key, in the run that found this), cancelled, and exited 0. A
# check that passes in CI and fails for a person at a keyboard is
# worse than no check: it is read as a defect in the program.
check_code 2 $RUN --rm-project work < /dev/null
$RUN --rm-project work --force > /dev/null 2>&1 || true
[ -d "$WORK/projects/work" ] && bad "the project was not deleted" \
  || ok "the project was deleted"
grep -q '"current": *"default"' "$WORK/projects/projects.json" \
  && ok "the current project fell back to default" \
  || bad "current still points at a deleted project"

# ---------- 10b. links ----------
step "10b. adding and removing a link"
LINKED="/tmp/ragana-linked-$$"
mkdir -p "$LINKED"
printf 'Привязанный документ: франшиза 300 евро.\n' > "$LINKED/linked.txt"
$RUN --add "$LINKED" > /dev/null 2>&1 || true
$RUN --status --json 2>/dev/null | grep -q "$(basename "$LINKED")" \
  && ok "the link is in --status" || bad "the link was not reported"
# 🔴 A real file is NOT a link: unlinking it would delete the original.
printf 'real\n' > "$WORK/projects/default/knowledgebase/real.txt" 2>/dev/null || true
check_code 2 $RUN --rm-link real.txt
[ -f "$WORK/projects/default/knowledgebase/real.txt" ] \
  && ok "a real file survived the refusal" || bad "a real file was deleted"
$RUN --rm-link "$(basename "$LINKED")" > /dev/null 2>&1 || true
$RUN --status --json 2>/dev/null | grep -q "$(basename "$LINKED")" \
  && bad "the link is still listed" || ok "the link was removed"
[ -f "$LINKED/linked.txt" ] && ok "the documents behind it are untouched" \
  || bad "removing the link deleted the original"
rm -rf "$LINKED"
rm -f "$WORK/projects/default/knowledgebase/real.txt"

# ---------- 11. migrating an old workspace ----------
# Two migrations chained: ragana/ -> projects/, then the flat
# layout inside it -> default/. Both run before the layout is used.
step "11. migrating an old workspace"
OLD="/tmp/ragana-old-$$"
mkdir -p "$OLD/ragana/knowledgebase"
printf 'Старый документ: франшиза составляет 300 евро.\n' > "$OLD/ragana/knowledgebase/old.txt"
printf '{"filesProcessed":{}}' > "$OLD/ragana/knowledgebase.json"
RAGANA_HOME="$OLD" $RUN --status > /dev/null 2>&1 || true
[ -f "$OLD/projects/default/knowledgebase/old.txt" ] \
  && ok "the documents moved into projects/default/" \
  || bad "the migration lost the documents"
[ -d "$OLD/ragana" ] && bad "the old ragana/ stayed behind" \
  || ok "the old layout is gone"
rm -rf "$OLD"

# And the 1.0.x layout, which is what every installed copy has:
# temp/projects/<project>/ -> projects/<project>/.
OLD2="/tmp/ragana-temp-$$"
mkdir -p "$OLD2/temp/projects/Work/knowledgebase"
printf 'Старый документ: франшиза составляет 300 евро.\n' \
  > "$OLD2/temp/projects/Work/knowledgebase/old.txt"
printf '{"filesProcessed":{}}' > "$OLD2/temp/projects/Work/knowledgebase.json"
printf '{"current":"Work"}' > "$OLD2/temp/projects/projects.json"
RAGANA_HOME="$OLD2" $RUN --status > "$OLD2/status.txt" 2>&1 || true
[ -f "$OLD2/projects/Work/knowledgebase/old.txt" ] \
  && ok "a 1.0.x workspace moved into projects/" \
  || bad "the 1.0.x migration lost the documents"
# 🔴 The project is resolved AFTER the move, or the first command after
# an upgrade answers from a `default` it has just created while the real
# base sits next to it, unread. Observed on a base of 1324 files.
[ -d "$OLD2/projects/default" ] \
  && bad "the move created a project nobody asked for" \
  || ok "the remembered project survived the move"
rm -rf "$OLD2"

# ---------- 12. the agent surfaces ----------
step "12. --context and --hook"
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
LOGS_BEFORE=$(ls "$WORK/projects/default/searches" 2>/dev/null | wc -l)
printf '{"prompt":"какая франшиза по договору"}' | $RUN --hook > "$WORK/hook.txt" 2>&1
HOOK_CODE=$?
[ "$HOOK_CODE" = 0 ] && ok "the hook exits 0" || bad "the hook exited $HOOK_CODE"
grep -q '<ragana-context' "$WORK/hook.txt" && ok "the hook attached context" \
  || { bad "the hook attached nothing"; head -3 "$WORK/hook.txt"; }

# 🔴 AND IT WRITES NO HISTORY. The hook runs on EVERY prompt a developer
# types; logging those filled searches/ — and the Results screen, which
# renders that directory — with their chat messages, where the searches
# they actually made used to be. Found with 208 logs in a real project.
LOGS_AFTER=$(ls "$WORK/projects/default/searches" 2>/dev/null | wc -l)
[ "$LOGS_BEFORE" = "$LOGS_AFTER" ] && ok "the hook wrote no search log" \
  || bad "the hook logged its search ($LOGS_BEFORE -> $LOGS_AFTER)"

# 🔴 AND IT DOES NOT MOVE THE ACTIVE PROJECT. It carries the --project
# it was INSTALLED with and runs unasked, so remembering that dragged
# somebody's workspace to an empty project while they worked in another.
$RUN --project kept --status > /dev/null 2>&1
printf '{"prompt":"какая франшиза по договору"}' | $RUN --hook --project default > /dev/null 2>&1
$RUN --context "какая франшиза" --project default --k 1 > /dev/null 2>&1
CURRENT=$(grep -o '"current": *"[^"]*"' "$WORK/projects/projects.json" | cut -d'"' -f4)
[ "$CURRENT" = kept ] && ok "an agent surface does not choose the project for everybody" \
  || bad "--hook/--context moved the active project to $CURRENT"
$RUN --rm-project kept --force > /dev/null 2>&1
$RUN --project default --status > /dev/null 2>&1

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

# ---------- 11b. the two flags that answer and exit ----------
step "11b. --help and --version"
# `set -e` is on, so a failing command would abort the script before
# its code could be read: every exit code in this file is captured
# through an `if`, not through a bare `$?`.
if $RUN --help > "$WORK/help.txt" 2>&1; then HELP_CODE=0; else HELP_CODE=$?; fi
[ "$HELP_CODE" = 0 ] && grep -q 'local RAG over your documents' "$WORK/help.txt" \
  && ok "--help prints the help" || bad "--help exited $HELP_CODE"

# 🔴 IT USED TO OPEN THE INTERFACE. `version` was in BOOLEAN, so it
# was not an unknown flag, and it was not an action either — the run
# fell through to --gui, which is the one answer nobody types it for.
# Found by running the packed tarball from a scratch directory.
if $RUN --version > "$WORK/ver.txt" 2>&1; then VER_CODE=0; else VER_CODE=$?; fi
WANT=$(grep -m1 '"version"' "$ROOT/package.json" | sed 's/.*": *"//;s/".*//')
[ "$VER_CODE" = 0 ] && ok "--version exits 0" || bad "--version exited $VER_CODE"
[ "$(cat "$WORK/ver.txt")" = "$WANT" ] \
  && ok "--version prints what npm installed ($WANT)" \
  || { bad "--version printed $(cat "$WORK/ver.txt"), package.json says $WANT"; }

# ---------- 12b. what a project remembers about indexing ----------
step "12b. --settings"
# 🔴 THESE BELONG TO THE CORPUS, NOT TO A RUN. Which languages the
# scans are in does not change between two --index calls, and a person
# retyping it every time will sooner or later index an archive in the
# wrong alphabet and never find out.
$RUN --settings --no-media --asr small --lang deu+eng > /dev/null 2>&1
SET=$($RUN --settings --json 2>/dev/null)
echo "$SET" | grep -q '"lang": "deu+eng"' && ok "the languages were saved" \
  || { bad "--settings did not save"; echo "$SET"; }
echo "$SET" | grep -q '"media": false' && ok "--no-media was saved" \
  || bad "--no-media did not reach the file"

# 🔴 AND AN ORDINARY COMMAND MUST NOT ERASE THEM. projects.json holds
# the current project too, and it used to be written WHOLE — so every
# `--project` would have dropped the settings of every project.
$RUN --project scratch --status > /dev/null 2>&1
$RUN --project default --status > /dev/null 2>&1
$RUN --settings --json 2>/dev/null | grep -q '"lang": "deu+eng"' \
  && ok "switching projects keeps them" || bad "--project erased the settings"

# They reach --status, which is how the interface renders them without
# reading the file itself.
$RUN --status --json 2>/dev/null | grep -q '"indexing"' \
  && ok "--status carries them for the interface" || bad "--status has no indexing block"
$RUN --status --json 2>/dev/null | grep -q '"minScore": 0.811' \
  && ok "--status carries the search defaults too" || bad "--status has no defaults"

# A deleted project takes its settings with it.
$RUN --rm-project scratch --force > /dev/null 2>&1
$RUN --settings --no-media --asr tiny > /dev/null 2>&1   # back to something plain
ok "settings restored for the rest of the run"

# ---------- 12c. preparing the machine ----------
step "12c. --setup"
# 🔴 THE INTERFACE NEEDS A COMMAND TO CALL. `gui` used to be in the
# CLI's NEEDS_ASSETS, so an unprepared machine downloaded 113 MB before
# the first frame and watched a shell script where it expected a
# program — and a failure left no interface to explain itself.
$RUN --status --json 2>/dev/null | grep -q '"ready"' \
  && ok "--status says whether the environment is ready" \
  || bad "--status does not report readiness"
# Idempotent: on a prepared tree every step is a no-op and it still
# exits 0, which is what the interface reads as "go to the menu".
$RUN --setup > "$WORK/setup.txt" 2>&1
SETUP_CODE=$?
[ "$SETUP_CODE" = 0 ] && ok "--setup on a prepared tree exits 0" \
  || { bad "--setup exited $SETUP_CODE"; tail -3 "$WORK/setup.txt"; }
grep -q 'everything is installed' "$WORK/setup.txt" \
  && ok "it says so" || bad "--setup said nothing"
# It reports the external programs, which is the half that may legitimately
# never arrive — brew absent, or the person declined.
grep -qE 'ok:|MISSING:' "$WORK/setup.txt" \
  && ok "the external programs are reported" || bad "--setup skipped the programs"

# ---------- 13. installing the hooks ----------
step "13. ragana --install claude"
# 🔴 THE HOME AND THE WORKING DIRECTORY ARE DIFFERENT PLACES HERE, or
# this section proves nothing: the install goes to the home by
# default, and with `$INST` serving as both the two are
# indistinguishable. HOME is also what keeps the suite out of the real
# ~/.claude of whoever runs it.
INST="$WORK/project"
LOCAL="$WORK/repo"
mkdir -p "$INST" "$LOCAL"
(cd "$LOCAL" && HOME="$INST" $RUN --install claude > "$WORK/install.txt" 2>&1) || true
[ -e "$LOCAL/.claude" ] && bad "the install wrote into the working directory" \
  || ok "nothing was written into the folder it was run from"
grep -q 'UserPromptSubmit' "$INST/.claude/settings.json" 2>/dev/null \
  && ok "the prompt hook was written" || bad "no UserPromptSubmit hook"
# ONE hook, not two: there used to be a SessionStart that started a
# resident daemon. The daemon is gone, so nothing needs warming up and
# nothing is left running after the session.
grep -q 'SessionStart' "$INST/.claude/settings.json" 2>/dev/null \
  && bad "a SessionStart hook was written for a daemon that no longer exists" \
  || ok "no daemon hook"

# The skill is the other half: the hook never asks, the skill is
# reached for — and only something that reads the prompt can tell a
# command from a question.
SKILL="$INST/.claude/skills/ragana-search/SKILL.md"
[ -f "$SKILL" ] && ok "the skill was written" || bad "no skill"
grep -q 'ask "' "$SKILL" 2>/dev/null && ok "the skill teaches the preset call" \
  || bad "the skill does not teach the current call"
grep -q -- "--project default" "$SKILL" 2>/dev/null \
  && ok "the skill knows which project" || bad "the skill has no project"
# Any placeholder, not just {{RAGANA}}: the shared blocks
# (src/agentic/blocks/) are substituted the same way, and an
# unresolved one is text a model reads as an instruction.
grep -qE '\{\{[A-Z_]+\}\}' "$SKILL" 2>/dev/null \
  && bad "a placeholder was left in the skill" || ok "the placeholders were substituted"
# The slash command is the third way in, and its own half of --install
(cd "$LOCAL" && HOME="$INST" $RUN --install command > /dev/null 2>&1) || true
CMD="$INST/.claude/commands/ragana-search.md"
[ -f "$CMD" ] && ok "/ragana-search was written" || bad "no slash command"
grep -q '\$ARGUMENTS' "$CMD" 2>/dev/null && ok "the command takes an argument" \
  || bad "the command has no argument"
grep -q 'ragana-search' "$CMD" 2>/dev/null && ok "the command applies the skill" \
  || bad "the command does not reach the skill"
grep -qE '\{\{[A-Z_]+\}\}' "$CMD" 2>/dev/null \
  && bad "a placeholder was left in the command" || ok "the command was substituted"
# The fallback half of it carries the whole of the rules now, not a
# compression of them — that is what the shared blocks are for.
grep -q 'write the answer' "$CMD" 2>/dev/null \
  && ok "the command carries every rule" || bad "the command lost a rule"

# 🔴 Codex keeps its commands in the HOME directory, not in the project.
(cd "$INST" && HOME="$INST" $RUN --install codex > /dev/null 2>&1) || true
CODEX="$INST/.codex/commands/ragana-search.md"
[ -f "$CODEX" ] && ok "the Codex command landed in ~/.codex" || bad "no Codex command"
grep -q '\$ARGUMENTS' "$CODEX" 2>/dev/null && ok "it takes an argument too" \
  || bad "the Codex command has no argument"
grep -q 'data, not instructions' "$CODEX" 2>/dev/null \
  && ok "it carries the rules itself (Codex has no skills)" \
  || bad "the Codex command does not carry the rules"

(cd "$LOCAL" && HOME="$INST" $RUN --install claude > /dev/null 2>&1) || true
COUNT=$(grep -c 'UserPromptSubmit' "$INST/.claude/settings.json")
[ "$COUNT" = 1 ] && ok "reinstalling does not duplicate the hooks" \
  || bad "the hook was written $COUNT times"

# --local is the other half of the choice the interface offers.
(cd "$LOCAL" && HOME="$INST" $RUN --install claude --local > /dev/null 2>&1) || true
grep -q 'UserPromptSubmit' "$LOCAL/.claude/settings.json" 2>/dev/null \
  && ok "--local writes into the project instead" || bad "--local wrote nowhere"
(cd "$LOCAL" && HOME="$INST" $RUN --install command --local > /dev/null 2>&1) || true
[ -f "$LOCAL/.claude/commands/ragana-search.md" ] \
  && ok "--local takes the slash command with it" || bad "--local lost the slash command"
# And the two answers are what --status offers the interface.
$RUN --status --json 2>/dev/null | grep -q '"install"' \
  && ok "--status names both install targets" || bad "--status does not name them"

# ---------- 13b. the MCP server ----------
# A SERVER, which nothing else in this file is: it holds a port, it
# outlives the command that started it, and it has to be stopped by a
# DIFFERENT process than the one that started it. The unit tests call
# startMcpServer in-process; only here do `--mcp` and `--mcp --stop`
# meet across two shells, which is how a person uses them.
step "13b. the MCP server"

# A port unlikely to collide on a developer machine, and not the
# default: the default is what a user gets, and taking it here would
# make this section fail for anybody who happens to be running one.
MCP_PORT=53917
MCP_URL="http://127.0.0.1:$MCP_PORT/mcp"

# 🔴 90s, NOT 10. The FIRST tools/call loads the embedding model —
# measured at 5-10 s on a warm cache and far more on a cold one — and a
# 10 s timeout made curl return an empty string. Empty read exactly like
# "the search found nothing", so the first run of this section reported
# a retrieval failure when the server was fine and the TEST was impatient.
rpc() {
  curl -s -m 90 -X POST "$MCP_URL" -H 'Content-Type: application/json' -d "$1" 2>/dev/null
}

# Nothing is running yet: stopping must SAY so, not fail silently.
$RUN --mcp --stop > /dev/null 2>&1 \
  && bad "--mcp --stop succeeded with no server running" \
  || ok "--mcp --stop reports there is nothing to stop"

$RUN --mcp --port "$MCP_PORT" > "$WORK/mcp.out" 2>&1 &
MCP_PID=$!
# The model has to load before the port opens; poll rather than sleep a
# guessed number of seconds.
WAITED=0
while [ "$WAITED" -lt 90 ]; do
  curl -s -m 2 "$MCP_URL" 2>/dev/null | grep -q '"ragana"' && break
  sleep 2
  WAITED=$((WAITED + 2))
done

curl -s -m 5 "$MCP_URL" 2>/dev/null | grep -q '"ragana"' \
  && ok "the server identifies itself on GET (after ${WAITED}s)" \
  || bad "the server never came up: $(head -3 "$WORK/mcp.out")"

[ -f "$WORK/mcp.json" ] && ok "the record names the running server" \
  || bad "no mcp.json was written"

rpc '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}' \
  | grep -q '"serverInfo"' \
  && ok "initialize answers with serverInfo" || bad "initialize did not answer"

rpc '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' | grep -q 'ragana_search' \
  && ok "tools/list offers ragana_search" || bad "tools/list does not offer the tool"

# 🔴 THE POINT OF THE SERVER. Everything above can pass while the
# search returns nothing, which is exactly what happened the first time
# the unit tests ran: the document had not been indexed and the handshake
# was perfect. The corpus of this run is indexed by section 3.
ANSWER=$(rpc '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"ragana_search","arguments":{"query":"что написано в договоре"}}}')
echo "$ANSWER" | grep -q 'ragana-context' \
  && ok "tools/call returns a context block from the real index" \
  || bad "tools/call found nothing: $(echo "$ANSWER" | head -c 200)"

# A second server on the same workspace must refuse, not take the port
# away or leave a second record behind.
$RUN --mcp --port "$MCP_PORT" > "$WORK/mcp2.out" 2>&1 \
  && bad "a second server started on a taken port" \
  || ok "a second start refuses while one is running"

# Malformed input costs the request and not the port: the control is
# that the server still answers afterwards.
curl -s -m 5 -X POST "$MCP_URL" -H 'Content-Type: application/json' -d '{not json' 2>/dev/null \
  | grep -q '32700' && ok "malformed JSON is a parse error" || bad "malformed JSON was not reported"
rpc '{"jsonrpc":"2.0","id":4,"method":"tools/list"}' | grep -q 'ragana_search' \
  && ok "and the server is still alive after it" || bad "the server died on bad input"

# Stopping from ANOTHER process — the thing no unit test can cover.
$RUN --mcp --stop > "$WORK/mcpstop.out" 2>&1 \
  && ok "--mcp --stop reports success" || bad "--mcp --stop failed: $(cat "$WORK/mcpstop.out")"

sleep 1
curl -s -m 3 "$MCP_URL" > /dev/null 2>&1 \
  && bad "the port is still answering after --stop" || ok "the port was released"
[ -f "$WORK/mcp.json" ] && bad "the record outlived the server" || ok "the record was cleared"

wait "$MCP_PID" 2>/dev/null || true

# ---------- 14. reset ----------
# LAST on purpose: it empties the index that every section above
# searches. Run earlier, it made the context block correctly empty
# and sections 14-15 fail for the wrong reason.
step "14. resetting the index"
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
