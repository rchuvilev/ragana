// What actually ships.
//
// 🔴 WHY THIS EXISTS. 1.2.1 was published with `src/mcp-server/` MISSING:
// `files` in package.json is a WHITELIST, the new directory was not in it,
// and every check passed — the unit tests import from the repository, the
// e2e script runs the repository, and `npm pack --dry-run` reported "123
// files" without anybody asking WHICH. The published `--mcp` died with
// "Cannot find module '../mcp-server/control.ts'" on the first real npx
// run. A count is not a check.
//
// This walks the imports the CLI entry actually reaches and asserts each
// resolved source file is inside a shipped directory.

import { test, expect } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname;

const shipped = async (): Promise<string[]> => {
  const pkg = JSON.parse(await readFile(join(ROOT, 'package.json'), 'utf8')) as { files?: string[] };
  return pkg.files ?? [];
};

/** Every local import reachable from the entry point, transitively. */
async function reachable(entry: string): Promise<Set<string>> {
  const seen = new Set<string>();
  const queue = [resolve(ROOT, entry)];

  while (queue.length > 0) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);

    let text: string;
    try {
      text = await readFile(file, 'utf8');
    } catch { continue; }

    // Static and dynamic, both: the CLI imports heavy modules lazily and
    // those are exactly the ones a whitelist forgets.
    const re = /(?:from\s+|import\s*\(\s*)['"](\.[^'"]+)['"]/g;
    for (const m of text.matchAll(re)) {
      const spec = m[1]!;
      if (!spec.endsWith('.ts') && !spec.endsWith('.tsx') && !spec.endsWith('.js')
          && !spec.endsWith('.mjs') && !spec.endsWith('.json')) continue;
      queue.push(resolve(dirname(file), spec));
    }
  }
  return seen;
}

test('🔴 every file the CLI imports is inside a shipped directory', async () => {
  const files = await shipped();
  const reached = await reachable('src/cli/main.ts');
  expect(reached.size).toBeGreaterThan(20);   // the positive control: it walked something

  const missing: string[] = [];
  for (const abs of reached) {
    const rel = relative(ROOT, abs);
    if (rel.startsWith('..')) continue;                       // outside the repo
    if (rel === 'package.json') continue;                     // always published
    const covered = files.some((f) => (f.endsWith('/') ? rel.startsWith(f) : rel === f));
    if (!covered) missing.push(rel);
  }

  expect(missing).toEqual([]);
});

test('the entry named in `bin` is shipped too', async () => {
  const pkg = JSON.parse(await readFile(join(ROOT, 'package.json'), 'utf8')) as {
    bin?: Record<string, string>; files?: string[];
  };
  const files = pkg.files ?? [];
  for (const target of Object.values(pkg.bin ?? {})) {
    const rel = target.replace(/^\.\//, '');
    const covered = files.some((f) => (f.endsWith('/') ? rel.startsWith(f) : rel === f));
    expect({ bin: rel, covered }).toEqual({ bin: rel, covered: true });
  }
});
