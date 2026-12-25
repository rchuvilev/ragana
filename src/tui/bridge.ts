// The shell's half of the contract: Bun spawns the CLI.
//
// Arguments go out as an ARRAY, never as a command string — a question
// mark or a quote in a query is then just a character. The window that
// used to live here had to quote a string because Neutralino took one,
// and that quoting is gone with it.
//
// 🔴 RAGANA_PLAIN_PROGRESS=1 is not optional. The child only emits
// progress lines when it believes it is writing to a terminal, and a
// pipe is not one — without this the progress never arrives and a
// forty-minute index looks frozen.

import type { CliResult } from '../app/bridge/bridge.d';
import { makeCollector } from '../app/bridge/bridge.logic';

/**
 * The command that re-runs this program as a child process.
 *
 * Always bun plus the entry script: the program ships as sources and
 * runs through bun both from the repository and from the npm package.
 */
function selfCommand(): string[] {
  return [process.execPath, 'run', new URL('../cli/main.ts', import.meta.url).pathname];
}

/**
 * The child that is running right now, if any.
 *
 * 🔴 Esc has to reach it. SIGTERM and not SIGKILL: cmdIndex catches it
 * and stops at the nearest safe point — between files and between
 * embedding batches — so the answer comes in seconds instead of
 * minutes, and a half-indexed file is never written.
 */
let child: ReturnType<typeof Bun.spawn> | null = null;

export function cancelRunning(): boolean {
  if (!child) return false;
  child.kill('SIGTERM');
  return true;
}

async function pump(
  stream: ReadableStream<Uint8Array> | null,
  sink: (chunk: string) => void,
): Promise<void> {
  if (!stream) return;
  const decoder = new TextDecoder();
  for await (const chunk of stream as unknown as AsyncIterable<Uint8Array>) {
    sink(decoder.decode(chunk, { stream: true }));
  }
}

export async function run(
  args: string[],
  onProgress?: ((line: string) => void) | null,
): Promise<CliResult> {
  const collect = makeCollector(onProgress);
  const proc = Bun.spawn([...selfCommand(), ...args], {
    stdout: 'pipe',
    stderr: 'pipe',
    env: { ...process.env, RAGANA_PLAIN_PROGRESS: '1' },
  });
  child = proc;
  try {
    await Promise.all([
      pump(proc.stdout as ReadableStream<Uint8Array>, collect.out),
      pump(proc.stderr as ReadableStream<Uint8Array>, collect.err),
    ]);
    return collect.done(await proc.exited);
  } finally {
    child = null;
  }
}
