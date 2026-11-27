// Terminal interface.
//
// Actions run THE BINARY ITSELF as a child process instead of doing the
// work inline. Reasons:
//   - indexing takes minutes and must be interruptible without killing
//     the interface
//   - a parser crash (a broken PDF, an exotic codec) stays in the child
//     process instead of killing the session
//   - the progress is honest: it comes from the same code that runs in
//     the CLI, not from a separate branch that could drift from reality

import { ensureWorkspace, layoutOf, type Layout } from './workspace.ts';
import {
  listProjects, loadProjects, saveProjects, validateProjectName,
} from './projects.ts';
import { RagStore } from './store.ts';
import { humanEta } from './progress.ts';
import { toolStatus } from './tools.ts';
import { assetStatus } from './setup.ts';
import { C } from './colors.ts';


/** Path to our own executable, for launching a child process. */
function selfCommand(): string[] {
  const exec = process.execPath;
  const isBun = /[\\/]bun(\.exe)?$/.test(exec);
  // In development (bun run src/main.ts) the script has to be passed
  // as well; in a compiled binary, only the binary itself.
  return isBun ? [exec, 'run', new URL('./main.ts', import.meta.url).pathname] : [exec];
}

interface RunOutcome {
  code: number;
  lastLines: string[];
  /** Esc was pressed: the child was asked to stop. */
  cancelled: boolean;
}

/**
 * Runs ourselves with the given arguments and shows the progress.
 *
 * The child's progress comes through stderr/stdout line by line; we
 * display the last line so the screen is not flooded.
 */
async function runChild(
  args: string[], onLine: (line: string) => void,
): Promise<RunOutcome> {
  let cancelled = false;
  const proc = Bun.spawn([...selfCommand(), ...args], {
    stdout: 'pipe',
    stderr: 'pipe',
    // The child only writes progress to a TTY; there is none here, so
    // we ask for explicit line-by-line mode
    env: { ...process.env, RAGANA_PLAIN_PROGRESS: '1' },
  });

  // 🔴 THE CAP USED TO BE 200 LINES, and a search over a large base
  // overflowed it: five citations of ~900 characters each are more than
  // a hundred lines, so the beginning — the best-ranked citations — was
  // dropped before anything was printed.
  const lastLines: string[] = [];
  const pump = async (stream: ReadableStream<Uint8Array>) => {
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const parts = buf.split('\n');
      buf = parts.pop() ?? '';
      for (const line of parts) {
        const clean = line.replace(/\x1b\[[0-9;]*m/g, '').trim();
        if (!clean) continue;
        // A progress line (marked with \x01) is shown live and then
        // forgotten: it is not part of the result, and keeping it would
        // push the citations down the screen.
        if (clean.startsWith('\x01')) { onLine(clean.slice(1)); continue; }
        lastLines.push(clean);
        if (lastLines.length > 2000) lastLines.shift();
        onLine(clean);
      }
    }
    if (buf.trim()) {
      const clean = buf.replace(/\x1b\[[0-9;]*m/g, '').trim();
      if (clean.startsWith('\x01')) onLine(clean.slice(1));
      else { lastLines.push(clean); onLine(clean); }
    }
  };

  // 🔴 Esc ONLY WORKS IN RAW MODE. In the terminal's normal (canonical)
  // mode a keystroke reaches us only after Enter, so a lone Esc during a
  // forty-minute indexing run would never arrive.
  //
  // Raw mode is switched on ONLY while the child runs — that is, when
  // nobody is typing a line. At the prompts the terminal keeps its own
  // line editing (backspace, word erase), which we would otherwise have
  // to reimplement.
  //
  // ⚠️ Raw mode also stops the terminal from generating SIGINT, so
  // Ctrl+C has to be handled by hand — otherwise it would simply stop
  // working during the only command long enough to want interrupting.
  const tty = process.stdin.isTTY === true
    && typeof process.stdin.setRawMode === 'function';
  const stopChild = (): void => {
    if (cancelled) return;
    cancelled = true;
    // SIGTERM rather than SIGKILL: indexing catches it, finishes the
    // current embedding batch and writes the registry. A hard kill would
    // cost the last file and leave it unrecorded.
    proc.kill('SIGTERM');
    // If it does not leave in ten seconds, it will not leave at all.
    setTimeout(() => { try { proc.kill('SIGKILL'); } catch { /* already gone */ } }, 10_000);
  };
  if (tty) {
    process.stdin.setRawMode(true);
    cancelKey = stopChild;
  }

  try {
    await Promise.all([pump(proc.stdout), pump(proc.stderr)]);
    const code = await proc.exited;
    return { code, lastLines, cancelled };
  } finally {
    cancelKey = null;
    if (tty) process.stdin.setRawMode(false);
  }
}

function clear(): void {
  process.stdout.write('\x1b[2J\x1b[H');
}

function header(
  layout: Layout,
  store: { files: number; chunks: number },
  assets: { name: string; ok: boolean; where: string }[],
): string {
  // The state of the external programs is visible RIGHT AWAY, at start:
  // without them scans, images and media silently fail to be read, and
  // there is no way to tell that from empty results.
  // One line rather than a table — the menu has to stay readable.
  const tools = toolStatus();
  const absent = tools.filter((t) => !t.ok).map((t) => t.name);
  const toolsLine = absent.length === 0
    ? C.g(`all ${tools.length} present`)
    : C.r(`missing: ${absent.join(', ')}`) + C.dim('  — npm run setup');

  return [
    C.b('  ragana') + C.dim('  — local RAG over your documents'),
    '',
    `  ${C.dim('project')}   ${C.b(layout.project)}`,
    `  ${C.dim('folder')}    ${layout.docsDir}`,
    `  ${C.dim('files')}     ${store.files}` +
    `   ${C.dim('chunks')} ${store.chunks}`,
    `  ${C.dim('programs')}  ${toolsLine}`,
    `  ${C.dim('models')}    ${assetsLine(assets)}`,
    '',
  ].join('\n');
}

/** Models and the runtime are the same kind of dependency as the programs. */
function assetsLine(
  assets: { name: string; ok: boolean; where: string; optional?: boolean }[],
): string {
  // Optional ones are left out of the alarm: their absence stops one
  // feature, not the program, and a red line would send people after a
  // 275 MB download they may never need.
  const absent = assets.filter((a) => !a.ok && !a.optional).map((a) => a.name);
  if (absent.length > 0) {
    return C.r(`missing: ${absent.join(', ')}`) + C.dim('  — npm run setup');
  }
  const skipped = assets.filter((a) => !a.ok && a.optional).map((a) => a.name);
  if (skipped.length > 0) {
    return C.g(`${assets.length - skipped.length} present`)
      + C.dim(`, optional absent: ${skipped.join(', ')}`);
  }
  // Where they come from is visible at once: inside the binary, or on
  // disk during development
  const where = assets[0]?.where ?? 'disk';
  return C.g(`all ${assets.length} present`)
    + C.dim(` (${where}) · whisper for --media comes from a CDN`);
}

const MENU = [
  { key: '1', label: 'Index the changes', action: 'index' },
  { key: '2', label: 'Search the documents', action: 'search' },
  { key: '3', label: 'Add a folder or a file', action: 'add' },
  { key: '4', label: 'Open the documents folder', action: 'open' },
  { key: '5', label: 'Refresh the status', action: 'status' },
  // Letters rather than 6 and 7: the project items are a different kind
  // of action, and a digit next to "Index the changes" invites a misfire.
  { key: 'p', label: 'Switch or create a project', action: 'project' },
  { key: 'd', label: 'Delete a project', action: 'rm-project' },
  { key: 'q', label: 'Quit', action: 'quit' },
] as const;

function readStats(layout: Layout): { files: number; chunks: number } {
  try {
    const store = new RagStore(layout.dbFile, 384);
    try {
      return { files: store.fileCount(), chunks: store.chunkCount() };
    } finally {
      store.close();
    }
  } catch {
    return { files: 0, chunks: 0 };
  }
}

/**
 * Line-by-line reading of stdin.
 *
 * 🔴 INSTEAD OF node:readline, because in Bun it DOES NOT RETURN the
 * second answer from a pipe — it hangs for good. Verified with a
 * separate probe: two consecutive rl.question() calls fed through
 * printf give the first answer and hang on the second.
 *
 * Interactively this goes unnoticed (a human types slower than the
 * processing), but it breaks everything non-interactive: feeding
 * commands from a script, TUI tests, launching from another process.
 *
 * The implementation is simple: accumulate a buffer, cut on newlines,
 * hand lines to whoever is waiting. Lines that arrive early go into a
 * queue — otherwise fast input from a pipe would be lost between
 * questions.
 */
const decoder = new TextDecoder();
let stdinBuffer = '';
/** Lines read before anyone asked for them. */
const readyLines: string[] = [];
/** Those waiting for an answer. */
const waiting: Array<(line: string) => void> = [];
let pumping = false;
let streamEnded = false;

/**
 * Bracketed paste: the terminal wraps pasted text in these markers.
 *
 * 🔴 WITHOUT THIS A MULTI-LINE PASTE FELL APART. A pasted question of
 * ten lines became: the first line as the query, and every remaining
 * line as an answer to the following prompts — so the menu redrew
 * itself a dozen times while the search ran on the first line alone.
 * It looked like a crash, although nothing had crashed.
 *
 * The markers are the deterministic way to tell a paste from typing:
 * no timing heuristics, and a pipe is not affected at all (no terminal
 * means no markers), so feeding the TUI from a script still works line
 * by line.
 */
const PASTE_ON = '\x1b[200~';
const PASTE_OFF = '\x1b[201~';
/** Lines of a paste in progress; null means we are not inside one. */
let pasted: string[] | null = null;
/**
 * Set while a child process runs: keystrokes go here instead of the
 * line queue. One reader for stdin, not two — a second listener on the
 * same stream would steal bytes from this one.
 */
let cancelKey: (() => void) | null = null;

/** One finished input line (a whole paste counts as one). */
function emit(line: string): void {
  const waiter = waiting.shift();
  if (waiter) waiter(line);
  else readyLines.push(line);
}

async function pumpStdin(): Promise<void> {
  if (pumping) return;
  pumping = true;
  for await (const chunk of process.stdin) {
    const bytes = chunk as Uint8Array;

    // While a child runs the terminal is in raw mode and sends single
    // keystrokes. Esc (0x1b) and Ctrl+C (0x03) mean "stop"; everything
    // else is dropped, because there is no prompt to answer right now
    // and a queued keystroke would be read as the next menu choice.
    if (cancelKey) {
      for (const b of bytes) {
        if (b === 0x1b || b === 0x03) { cancelKey(); break; }
      }
      continue;
    }

    stdinBuffer += decoder.decode(bytes, { stream: true });

    // A paste can arrive without a trailing newline, so the markers are
    // handled on the raw buffer rather than line by line.
    for (;;) {
      if (pasted === null) {
        const start = stdinBuffer.indexOf(PASTE_ON);
        const nl = stdinBuffer.indexOf('\n');
        if (start >= 0 && (nl < 0 || start < nl)) {
          stdinBuffer = stdinBuffer.slice(0, start) + stdinBuffer.slice(start + PASTE_ON.length);
          pasted = [];
          continue;
        }
        if (nl < 0) break;
        const line = stdinBuffer.slice(0, nl).replace(/\r$/, '');
        stdinBuffer = stdinBuffer.slice(nl + 1);
        emit(line);
        continue;
      }

      // Inside a paste: collect everything up to the closing marker
      const end = stdinBuffer.indexOf(PASTE_OFF);
      if (end >= 0) {
        pasted.push(stdinBuffer.slice(0, end));
        stdinBuffer = stdinBuffer.slice(end + PASTE_OFF.length);
        // Newlines become spaces: a question is one line, and the
        // leftovers must not turn into menu commands.
        const text = pasted.join('').replace(/\s*\n\s*/g, ' ').trim();
        pasted = null;
        emit(text);
        // The terminal sends its own newline after the paste; it would
        // otherwise read as an empty answer to the next prompt.
        if (stdinBuffer.startsWith('\r')) stdinBuffer = stdinBuffer.slice(1);
        if (stdinBuffer.startsWith('\n')) stdinBuffer = stdinBuffer.slice(1);
        continue;
      }
      pasted.push(stdinBuffer);
      stdinBuffer = '';
      break;
    }
  }
  // The stream closed: release everyone waiting, otherwise the process hangs
  streamEnded = true;
  for (const w of waiting.splice(0)) w('');
}

function ask(question: string): Promise<string> {
  pumpStdin();
  process.stdout.write(question);
  const ready = readyLines.shift();
  if (ready !== undefined) return Promise.resolve(ready);
  if (streamEnded) return Promise.resolve('');
  return new Promise((resolve) => waiting.push(resolve));
}

function closeReader(): void {
  for (const w of waiting.splice(0)) w('');
}

/**
 * Prints the result a page at a time, where a page is CITATIONS and not
 * lines.
 *
 * 🔴 PAGING BY LINES MADE THE TUI LOOK HUNG. Ten citations are about
 * two hundred lines, which at a screenful each demanded seventeen
 * presses of Enter for ONE search — and the prompt sat dim at the
 * bottom, so it read as a freeze rather than a question.
 *
 * A citation is never split across pages: it is the unit being read.
 * The page grows until the screen is full, so a tall terminal shows
 * everything at once and asks nothing.
 */
async function paginate(lines: string[]): Promise<void> {
  // The footer ("10 citations in 16 ms · …", the dangling-reference
  // warning) is cut off first: it must never be trimmed as if it were
  // part of a citation.
  const footerAt = lines.findIndex((l) => /^\d+ citations in /.test(l));
  const body = footerAt >= 0 ? lines.slice(0, footerAt) : lines;
  const footer = footerAt >= 0 ? lines.slice(footerAt) : [];

  // Blocks: everything before the first "[1] file  via score" is the
  // header, then one block per citation.
  const blocks: string[][] = [];
  for (const line of body) {
    if (/^\[\d+\] /.test(line) || blocks.length === 0) blocks.push([]);
    blocks[blocks.length - 1]!.push(line);
  }

  // 🔴 A CITATION IS SHOWN AS A PREVIEW, not in full. Ten citations of
  // some nine hundred characters are two hundred lines, and a terminal
  // of twenty-four rows turns that into ten pages for ONE search —
  // which is exactly what read as the app hanging.
  //
  // Nothing is lost: the whole text of every citation is in the log
  // file named on the last line, and --json gives it to a pipeline.
  const PREVIEW = 8;
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i]!;
    // The label plus PREVIEW lines; trimming one line would be silly.
    if (i === 0 || b.length <= PREVIEW + 2) continue;
    const hidden = b.length - PREVIEW;
    blocks[i] = [...b.slice(0, PREVIEW), `… ${hidden} more lines — full text in the log`];
  }

  // The real height when the terminal reports one; the classic 24 when
  // it does not (a pty without a size gives 0, and a page of eight
  // lines would ask for Enter after every citation).
  const height = process.stdout.rows && process.stdout.rows > 8
    ? process.stdout.rows : 24;
  const rows = height - 4;
  const pages: string[][] = [];
  for (const block of blocks) {
    const last = pages[pages.length - 1];
    // At least one block per page even when it alone is taller than the
    // screen: splitting it would defeat the point.
    if (last && last.length + block.length <= rows) last.push(...block);
    else pages.push([...block]);
  }
  // The footer joins the last page even if it overflows by a line: a
  // separate page holding one summary line is a pointless keypress.
  if (footer.length > 0) {
    if (pages.length === 0) pages.push([]);
    pages[pages.length - 1]!.push(...footer);
  }

  for (let i = 0; i < pages.length; i++) {
    for (const l of pages[i]!) console.log(`  ${l}`);
    if (i === pages.length - 1) break;
    const answer = await ask(
      C.dim(`  — page ${i + 1}/${pages.length} · Enter — more, q — menu `),
    );
    if (answer.trim().toLowerCase() === 'q') {
      console.log(C.dim(`  (${pages.length - i - 1} pages skipped)`));
      break;
    }
  }
}

export async function runTui(layout: Layout): Promise<number> {
  // Bracketed paste: see the comment at PASTE_ON. Only in a terminal —
  // a pipe neither understands nor needs the markers.
  const bracketed = process.stdout.isTTY === true;
  if (bracketed) process.stdout.write('\x1b[?2004h');
  const stopBracketed = () => {
    if (bracketed) process.stdout.write('\x1b[?2004l');
  };

  // The current project can change under us (the menu switches it), and
  // every path in the loop comes from the layout — so it is a variable,
  // not the parameter.
  let current = layout;

  for (;;) {
    clear();
    const stats = readStats(current);
    console.log(header(current, stats, await assetStatus()));
    for (const m of MENU) {
      console.log(`  ${C.inv(` ${m.key} `)}  ${m.label}`);
    }
    console.log();

    const choice = (await ask('  choice: ')).trim().toLowerCase();
    // An empty answer on a closed stdin means end of stream: without
    // leaving, the loop would spin forever and eat the processor.
    if (choice === '' && !process.stdin.isTTY) {
      closeReader();
      stopBracketed();
      return 0;
    }
    const item = MENU.find((m) => m.key === choice);
    if (!item) continue;
    if (item.action === 'quit') {
      closeReader();
      stopBracketed();
      clear();
      return 0;
    }

    if (item.action === 'status') continue;

    clear();
    console.log(C.b(`  ${item.label}`));
    console.log();

    // Switching happens IN PROCESS: it is one line written to
    // projects.json, and running a child for it would only cost a
    // process and lose the new layout on the way back.
    if (item.action === 'project') {
      const names = await listProjects(current.base);
      console.log(C.dim(`  existing: ${names.join(', ') || '—'}`));
      console.log();
      const name = (await ask('  project (a new name creates it): ')).trim();
      if (!name) continue;
      const problem = validateProjectName(name);
      if (problem) {
        console.log(C.r(`  ${problem}`));
        await ask(C.dim('  Enter — back to the menu '));
        continue;
      }
      const { layout: next } = await ensureWorkspace(current.base, name);
      await saveProjects(current.base, { current: name });
      current = next;
      continue;
    }

    let args: string[];
    if (item.action === 'search') {
      console.log(C.dim('  modifiers work right in the line: --k 20, --mode vector, --no-expand'));
      console.log();
      const prompt = (await ask('  query: ')).trim();
      if (!prompt) continue;
      // The words are passed as SEPARATE arguments rather than one
      // string: that is what makes the modifiers work. parseArgs takes
      // the prompt up to the next flag, so a trailing `--k 20` is
      // parsed as a flag. Without this the TUI had no way to ask for
      // more than the default five citations.
      const words = prompt.split(/\s+/);
      // Ten by default rather than the CLI's five: in the TUI the result
      // is read on screen, and five citations turned out to hide real
      // material on a base of twenty thousand chunks. An explicit --k in
      // the line still wins.
      const explicitK = words.includes('--k');
      args = ['--search', ...words, ...(explicitK ? [] : ['--k', '10'])];
    } else if (item.action === 'add') {
      console.log(C.dim('  path to a folder or file outside the knowledge base'));
      console.log();
      // Quotes are stripped: the terminal adds them when a file is
      // dragged into the window, and a path with them does not exist.
      const path = (await ask('  path: ')).trim().replace(/^['"]|['"]$/g, '');
      if (!path) continue;
      args = ['--add', path];
    } else if (item.action === 'rm-project') {
      const names = await listProjects(current.base);
      console.log(C.dim(`  existing: ${names.join(', ') || '—'}`));
      console.log();
      const name = (await ask('  project to delete (everything in it is lost): ')).trim();
      if (!name) continue;
      const confirm = (await ask(`  type "${name}" again to confirm: `)).trim();
      if (confirm !== name) {
        console.log(C.dim('  cancelled'));
        await ask(C.dim('  Enter — back to the menu '));
        continue;
      }
      // --force because the TUI has just asked: the child has no
      // terminal to ask through, and a second unanswerable prompt would
      // hang instead of deleting.
      args = ['--rm-project', name, '--force'];
    } else {
      args = [`--${item.action}`];
    }
    // Every child works in the project and the workspace the interface
    // is showing — it cannot be left to default resolution, because the
    // TUI may have been started with --home.
    args.push('--project', current.project, '--home', current.base);

    if (process.stdin.isTTY) console.log(C.dim('  Esc — cancel'));
    console.log();

    const started = Date.now();
    let spinnerIdx = 0;
    const SPIN = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
    const onLine = (line: string) => {
      const elapsed = Math.round((Date.now() - started) / 1000);
      const spin = SPIN[spinnerIdx++ % SPIN.length]!;
      // The time estimate comes from the progress itself; when there is
      // none we show at least the elapsed time — the user sees work going on
      process.stdout.write(
        `\r\x1b[2K  ${spin} ${line.slice(0, 70)}  ${C.dim(`[${humanEta(elapsed)}]`)}`,
      );
    };

    const { code, lastLines, cancelled } = await runChild(args, onLine);
    process.stdout.write('\r\x1b[2K');

    // 🔴 FOR A SEARCH THE OUTPUT IS THE RESULT, not a summary, so it is
    // shown WHOLE. The fixed tail of 14 lines left exactly one citation
    // on the screen out of the five found — and the "5 citations in
    // 48 ms" line underneath made it look as if the search itself had
    // failed to find them.
    //
    // For the other commands the tail stays: indexing prints hundreds
    // of progress lines, and only the summary at the end matters.
    if (item.action === 'search') {
      await paginate(lastLines);
    } else {
      for (const l of lastLines.slice(-14)) console.log(`  ${l}`);
    }

    // The deleted project may have been the current one, in which case
    // the choice has fallen back to default — re-read it rather than
    // keep showing a directory that no longer exists.
    if (item.action === 'rm-project' && code === 0) {
      const { current: now } = await loadProjects(current.base);
      current = layoutOf(current.base, now);
    }
    console.log();
    console.log(cancelled
      ? C.y(`  cancelled after ${humanEta(Math.round((Date.now() - started) / 1000))}`
        + C.dim(' — what was processed stayed in the index'))
      : code === 0
        ? C.g(`  done in ${humanEta(Math.round((Date.now() - started) / 1000))}`)
        : C.r(`  exited with code ${code}`));
    console.log();
    await ask(C.dim('  Enter — back to the menu '));
  }
}
