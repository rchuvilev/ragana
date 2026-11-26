// Opening a folder in the system file manager.
//
// The command depends on the platform, and none of them is universal.
// The EXIT CODE is checked, not the mere fact of launching: on Linux
// without a desktop session xdg-open exists but fails, and silently
// reporting "opened" would be a lie.

import { platform } from 'node:os';

export interface OpenResult {
  ok: boolean;
  command?: string;
  error?: string;
}

/** Candidates in order of preference for the current system. */
function candidates(): string[][] {
  switch (platform()) {
    case 'darwin':
      return [['open']];
    case 'win32':
      return [['explorer']];
    default:
      // xdg-open is the freedesktop standard; the rest in case it is absent
      return [['xdg-open'], ['gio', 'open'], ['nautilus'], ['dolphin'], ['thunar']];
  }
}

export async function openFolder(path: string): Promise<OpenResult> {
  const tried: string[] = [];

  for (const cmd of candidates()) {
    const [bin, ...pre] = cmd as [string, ...string[]];
    // Check that the binary exists, otherwise spawn throws
    const which = Bun.spawnSync(['sh', '-c', `command -v ${bin}`]);
    if (which.exitCode !== 0) {
      tried.push(`${bin} (not found)`);
      continue;
    }

    const proc = Bun.spawnSync([bin, ...pre, path], {
      stdout: 'ignore', stderr: 'pipe',
    });
    if (proc.exitCode === 0) return { ok: true, command: bin };

    const err = proc.stderr?.toString().trim().split('\n')[0]
      ?? `exit code ${proc.exitCode}`;
    tried.push(`${bin}: ${err}`);
  }

  return {
    ok: false,
    error: tried.length > 0
      ? tried.join('; ')
      : 'no open command found',
  };
}
