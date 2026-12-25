// What talking to the CLI requires, written once.
//
// 🔴 NO SECOND IMPLEMENTATION OF ANYTHING. A screen never reads the
// database, never embeds a query and never decides what is relevant —
// it runs `ragana --json` and renders what comes back. That is the same
// rule the skill and the prompt hook follow, and it is why the
// interface cannot drift from the command line. What the shell owns is
// HOW it starts a process; everything else is here.

import type { CliResult, JsonResult } from './bridge.d';
import { ANSI, EMPTY_INDEX_MESSAGE, EXIT, PROGRESS_MARK } from './bridge.consts';

export const plain = (s: unknown): string => String(s).replace(ANSI, '');

/**
 * A query reaches the CLI as SEPARATE arguments.
 *
 * 🔴 That is what lets trailing flags parse: `--search` takes every
 * word up to the next flag, so one glued string would swallow `--k 5`
 * into the question.
 */
export const words = (query: string): string[] => query.trim().split(/\s+/);

/** The output protocol: marked lines are progress, the rest is the result. */
export function makeCollector(onProgress?: ((line: string) => void) | null) {
  let stdout = '';
  let stderr = '';
  return {
    out(data: unknown): void {
      for (const line of String(data).split('\n')) {
        if (line.startsWith(PROGRESS_MARK)) onProgress?.(plain(line.slice(1)).trim());
        else stdout += plain(line) + '\n';
      }
    },
    err(data: unknown): void {
      stderr += plain(data);
    },
    done(code: number): CliResult {
      return { code, stdout, stderr };
    },
  };
}

/**
 * A call with the JSON parsed.
 *
 * Exit codes are the CLI's contract and they are kept, not flattened:
 * 4 means nothing was found and 3 means the index is empty — both are
 * answers, not failures, and a screen says so differently.
 */
export async function parseJson<T>(result: CliResult): Promise<JsonResult<T>> {
  const { code, stdout, stderr } = result;
  if (code === EXIT.emptyIndex) return { code, data: null, message: EMPTY_INDEX_MESSAGE };
  let data: T | null = null;
  try {
    data = JSON.parse(stdout) as T;
  } catch {
    if (code !== 0 && code !== EXIT.notFound) {
      return { code, data: null, message: stderr.trim() || `exited with code ${code}` };
    }
  }
  return { code, data, message: '' };
}
