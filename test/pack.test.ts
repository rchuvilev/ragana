// What `npm pack` puts in the tarball.
//
// 🔴 THE PACKAGE IS NOT PROVED BY RUNNING FROM THE REPOSITORY, and
// this is the cheapest half of that lesson. `src/core/` once fell out
// of `files` when the core moved under `src/`: every command imports
// it, the repository has it anyway, and nothing noticed until somebody
// ran `npm pack --dry-run | grep src/core`. The other half — really
// installing the tarball into a scratch directory — still belongs to
// a person before a release; this catches the whole class of "the
// file list and the imports have drifted apart".

import { test, expect } from 'bun:test';

const ROOT = new URL('..', import.meta.url).pathname;

interface PackReport { files: Array<{ path: string }> }

/** The file list `npm pack` would produce, without producing it. */
async function packed(): Promise<string[]> {
  const proc = Bun.spawn(['npm', 'pack', '--dry-run', '--json'], {
    cwd: ROOT, stdout: 'pipe', stderr: 'pipe',
  });
  const out = await new Response(proc.stdout).text();
  const code = await proc.exited;
  if (code !== 0) {
    throw new Error(`npm pack --dry-run exited ${code}: ${await new Response(proc.stderr).text()}`);
  }
  // npm prints the JSON array last; anything before it is notices.
  const json = out.slice(out.indexOf('['));
  return (JSON.parse(json) as PackReport[])[0]!.files.map((f) => f.path);
}

test('🔴 everything the program imports at runtime is in the tarball', async () => {
  const files = await packed();
  const has = (p: string) => expect(files, `missing from the package: ${p}`).toContain(p);

  // The entry point and what package.json points `bin` at.
  has('package.json');
  has('src/cli/main.ts');
  has('src/cli/launcher.js');
  // The core — the one that fell out once.
  has('src/core/cite.mjs');
  has('src/core/chunk.mjs');
  has('src/core/fusion.mjs');
  has('src/core/lexical.mjs');
  has('src/core/vector.mjs');
  has('src/core/lang.mjs');
  // The interface, and the state it renders.
  has('src/tui/index.tsx');
  has('src/app/app/app.logic.ts');
  // What `--install` writes, which is located by a STATIC import and
  // therefore has to exist beside the code that imports it.
  has('src/agentic/skill-ragana-search.md');
  has('src/agentic/blocks/rules.md');
  // The scripts `--setup` runs in an installed package.
  has('tools/setup-model.sh');
  has('tools/vendor.sh');
  has('tools/setup-tools.sh');
  has('README.md');
}, 60_000);

test('🔴 and nothing that belongs to this machine', async () => {
  const files = await packed();
  const none = (what: string, re: RegExp) => {
    const hit = files.filter((f) => re.test(f));
    expect(hit, `${what} leaked into the package: ${hit.slice(0, 3).join(', ')}`).toEqual([]);
  };

  // Models, the vendored runtime, somebody's documents and their
  // search history — 500 MB of it, and none of it ours to ship.
  none('the workspace', /^temp\//);
  // The suite, its downloaded samples, and the editor's directory
  // that carries absolute paths to one machine.
  none('the tests', /^test\//);
  none('the editor configuration', /^\.claude\//);
  none('the release tarball', /^dist\//);
  none('the IDE', /^\.idea\//);
  // 🔴 AND NOT A DATABASE, ANYWHERE. Three empty `ragana-db.sqlite`
  // were committed into `src/`, `test/` and `tools/` — the sediment
  // of the migration that briefly made the repository itself the
  // projects directory, which created a workspace in every top-level
  // folder it found. `tools/` is in `files`, so that one shipped in
  // 1.0.2. A prefix rule cannot catch it: the NAME is what gives it
  // away, and it can appear in any directory the program is run from.
  none('a database', /\.sqlite(-wal|-shm)?$/);
}, 60_000);
