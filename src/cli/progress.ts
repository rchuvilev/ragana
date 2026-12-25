// Progress rendering in the terminal.
//
// Indexing runs for minutes (measured: 47 s for 3 files, 6 s of that
// being model loading), so silent output looks like a hang. We show the
// phase, the file and an estimate of the time left.

import { basename } from 'node:path';
import type { Progress } from './types.ts';

const PHASE_LABEL: Record<Progress['phase'], string> = {
  scan: 'scanning',
  extract: 'extracting',
  chunk: 'chunking',
  embed: 'embedding',
  store: 'storing',
  model: 'loading the model',
  load: 'loading the index',
  query: 'embedding the query',
  done: 'done',
};

/**
 * A bar instead of a bare percentage.
 *
 * Sixteen cells: wide enough to see movement, narrow enough to leave
 * room for the phase and the file on one line — the TUI cuts the line
 * at 70 characters.
 */
function bar(done: number, total: number): string {
  const width = 16;
  const filled = Math.max(0, Math.min(width, Math.round((done / total) * width)));
  return `[${'#'.repeat(filled)}${'.'.repeat(width - filled)}]`;
}

/** Seconds -> "2 min 15 s". */
export function humanEta(sec: number): string {
  if (sec < 60) return `${sec} s`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return s === 0 ? `${m} min` : `${m} min ${s} s`;
}

export function formatProgress(p: Progress): string {
  const pct = p.total > 0 ? Math.round((p.done / p.total) * 100) : 0;
  // Without a total there is nothing to fill: a bar that pretends to
  // know the progress it does not have is worse than no bar.
  const head = p.total > 0
    ? `${bar(p.done, p.total)} ${String(pct).padStart(3)}%`
    : ' '.repeat(23);
  const phase = PHASE_LABEL[p.phase];
  const file = p.file ? ` ${basename(p.file)}` : '';
  // The note is not printed when it repeats the phase name: that used to
  // produce "scanning scanning folder", which reads as broken output.
  const note = p.note && p.note !== phase && !p.note.startsWith(phase)
    ? ` ${p.note}` : '';
  const eta = p.etaSec !== undefined && p.etaSec > 0
    ? `  ~${humanEta(p.etaSec)} left` : '';
  return `${head} ${phase}${file}${note}${eta}`;
}

const isTty = process.stdout.isTTY === true;
// The TUI runs the binary as a child process, where there is no TTY.
// Without this flag progress would stay silent and the interface would
// show an empty screen for the whole indexing run — that is, look hung.
const plain = process.env.RAGANA_PLAIN_PROGRESS === '1';
/**
 * Marks a progress line in plain mode.
 *
 * 🔴 WITHOUT THE MARKER PROGRESS BECAME PART OF THE RESULT: the TUI
 * collects the child's output and prints it afterwards, so forty
 * "loading the index" lines ended up above the citations and inflated a
 * search result to eleven pages. A control character, because the
 * progress text itself is ordinary prose and cannot be told apart by
 * shape.
 */
const MARK = '\x01';
let lastLength = 0;
let lastPlain = '';

/**
 * Writes progress on a single line.
 *
 * Outside a TTY a carriage return would turn the output into garbage,
 * so there we print ordinary lines — but only when the text changes,
 * otherwise every batch of vectors would cost a new line.
 */
/**
 * One line of somebody else's output, as progress.
 *
 * `--setup` streams two shell scripts, and what they print is already
 * prose: there is nothing to format, only to mark so the interface can
 * tell it from the result. In a terminal it is printed as it comes,
 * because a download that scrolls is a download you can watch.
 */
export function relayProgress(line: string): void {
  const text = line.trim();
  if (!text) return;
  if (plain) process.stdout.write(MARK + text + '\n');
  else process.stdout.write(`\x1b[2m${text}\x1b[0m\n`);
}

export function renderProgress(p: Progress): void {
  if (plain) {
    if (p.phase === 'done') return;
    const line = formatProgress(p).trim();
    if (line !== lastPlain) {
      lastPlain = line;
      process.stdout.write(MARK + line + '\n');
    }
    return;
  }
  if (!isTty) return;
  if (p.phase === 'done') {
    process.stdout.write(`\r${' '.repeat(lastLength)}\r`);
    lastLength = 0;
    return;
  }
  const line = formatProgress(p);
  const pad = Math.max(0, lastLength - line.length);
  process.stdout.write(`\r\x1b[2m${line}\x1b[0m${' '.repeat(pad)}`);
  lastLength = line.length;
}
