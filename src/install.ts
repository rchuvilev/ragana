// Wiring ragana into Claude Code's hooks.
//
// The settings file belongs to the user and usually already has
// content, so it is MERGED rather than written: an installer that
// overwrites somebody's settings is remembered for years.
//
// ONE hook. There used to be a second, SessionStart, which started a
// resident daemon so the prompt hook could answer in 8 ms instead of
// 1.4 s. The daemon is gone (src/session.ts records why: the 2.4 GB it
// held is the cost of one search, not of the daemon), so there is
// nothing to warm up and nothing to leave running.

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

interface HookEntry { type: 'command'; command: string; timeout?: number }
interface HookMatcher { matcher?: string; hooks: HookEntry[] }

/**
 * The command line that re-runs this program.
 *
 * An absolute path, never the bare name: a hook runs with the editor's
 * environment, not a login shell's, so a PATH lookup would fail
 * silently — which for a hook means no context and no explanation.
 */
export function selfCommand(): string {
  const exec = process.execPath;
  return /[\\/]bun(\.exe)?$/.test(exec)
    ? `${exec} run ${new URL('./main.ts', import.meta.url).pathname}`
    : exec;
}

export async function installClaude(
  opts: { dir: string; project: string; command: string; home?: string },
): Promise<{ file: string; added: string[] }> {
  const dir = join(opts.dir, '.claude');
  const file = join(dir, 'settings.json');
  await mkdir(dir, { recursive: true });

  let settings: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(await readFile(file, 'utf8')) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      settings = parsed as Record<string, unknown>;
    }
  } catch { /* no file yet, or not ours to understand */ }

  const hooks = (settings.hooks ??= {}) as Record<string, HookMatcher[]>;
  const added: string[] = [];
  const where = opts.home ? ` --home ${opts.home}` : '';

  const add = (event: string, command: string, timeout?: number): void => {
    const list = (hooks[event] ??= []);
    // Idempotent: reinstalling must not stack three copies of the hook,
    // which would triple the block attached to every prompt.
    if (list.some((m) => m.hooks?.some((h) => h.command === command))) return;
    list.push({ hooks: [{ type: 'command', command, ...(timeout ? { timeout } : {}) }] });
    added.push(event);
  };

  // The timeout is in seconds and generous on purpose: the search runs
  // in the hook's own process and takes ~1.4 s on a base of twenty
  // thousand chunks — 5 s would be cutting it fine on a cold
  // filesystem, and a hook killed mid-run just means no context.
  add('UserPromptSubmit', `${opts.command} --hook --project ${opts.project}${where}`, 15);

  await writeFile(file, JSON.stringify(settings, null, 2) + '\n', 'utf8');
  return { file, added };
}
