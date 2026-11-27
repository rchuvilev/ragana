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

import type { Layout } from './workspace.ts';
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
        lastLines.push(clean);
        if (lastLines.length > 2000) lastLines.shift();
        onLine(clean);
      }
    }
    if (buf.trim()) {
      const clean = buf.replace(/\x1b\[[0-9;]*m/g, '').trim();
      lastLines.push(clean);
      onLine(clean);
    }
  };

  await Promise.all([pump(proc.stdout), pump(proc.stderr)]);
  const code = await proc.exited;
  return { code, lastLines };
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
    `  ${C.dim('folder')}    ${layout.docsDir}`,
    `  ${C.dim('files')}     ${store.files}` +
    `   ${C.dim('chunks')} ${store.chunks}`,
    `  ${C.dim('programs')}  ${toolsLine}`,
    `  ${C.dim('models')}    ${assetsLine(assets)}`,
    '',
  ].join('\n');
}

/** Models and the runtime are the same kind of dependency as the programs. */
function assetsLine(assets: { name: string; ok: boolean; where: string }[]): string {
  const absent = assets.filter((a) => !a.ok).map((a) => a.name);
  if (absent.length > 0) {
    return C.r(`missing: ${absent.join(', ')}`) + C.dim('  — npm run setup');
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

async function pumpStdin(): Promise<void> {
  if (pumping) return;
  pumping = true;
  for await (const chunk of process.stdin) {
    stdinBuffer += decoder.decode(chunk as Uint8Array, { stream: true });
    let idx: number;
    while ((idx = stdinBuffer.indexOf('\n')) >= 0) {
      const line = stdinBuffer.slice(0, idx).replace(/\r$/, '');
      stdinBuffer = stdinBuffer.slice(idx + 1);
      const waiter = waiting.shift();
      if (waiter) waiter(line);
      else readyLines.push(line);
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

export async function runTui(layout: Layout): Promise<number> {
  for (;;) {
    clear();
    const stats = readStats(layout);
    console.log(header(layout, stats, await assetStatus()));
    for (const m of MENU) {
      console.log(`  ${C.inv(` ${m.key} `)}  ${m.label}`);
    }
    console.log();

    const choice = (await ask('  choice: ')).trim().toLowerCase();
    // An empty answer on a closed stdin means end of stream: without
    // leaving, the loop would spin forever and eat the processor.
    if (choice === '' && !process.stdin.isTTY) {
      closeReader();
      return 0;
    }
    const item = MENU.find((m) => m.key === choice);
    if (!item) continue;
    if (item.action === 'quit') {
      closeReader();
      clear();
      return 0;
    }

    if (item.action === 'status') continue;

    clear();
    console.log(C.b(`  ${item.label}`));
    console.log();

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
      args = ['--search', ...prompt.split(/\s+/)];
    } else if (item.action === 'add') {
      console.log(C.dim('  path to a folder or file outside the knowledge base'));
      console.log();
      // Quotes are stripped: the terminal adds them when a file is
      // dragged into the window, and a path with them does not exist.
      const path = (await ask('  path: ')).trim().replace(/^['"]|['"]$/g, '');
      if (!path) continue;
      args = ['--add', path];
    } else {
      args = [`--${item.action}`];
    }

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

    const { code, lastLines } = await runChild(args, onLine);
    process.stdout.write('\r\x1b[2K');

    // 🔴 FOR A SEARCH THE OUTPUT IS THE RESULT, not a summary, so it is
    // shown WHOLE. The fixed tail of 14 lines left exactly one citation
    // on the screen out of the five found — and the "5 citations in
    // 48 ms" line underneath made it look as if the search itself had
    // failed to find them.
    //
    // For the other commands the tail stays: indexing prints hundreds
    // of progress lines, and only the summary at the end matters.
    const shown = item.action === 'search' ? lastLines : lastLines.slice(-14);
    for (const l of shown) console.log(`  ${l}`);
    console.log();
    console.log(code === 0
      ? C.g(`  done in ${humanEta(Math.round((Date.now() - started) / 1000))}`)
      : C.r(`  exited with code ${code}`));
    console.log();
    await ask(C.dim('  Enter — back to the menu '));
  }
}
