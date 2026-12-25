// Symlinks INSIDE a linked folder, to any depth.
//
// WHY THIS IS A GUARD AND NOT A FIX. The behaviour was measured
// working on 2026-12-25 — level 1, 2 and 3 all indexed and all
// citable — so nothing here changes the walk. It is written because
// the support is one line deep and silently losable: `scanDocs` asks
// `stat` for the entry type instead of the dirent, and the moment
// somebody "optimises" that back to `dirent.isDirectory()` every
// nested link disappears from the index WITHOUT AN ERROR. A knowledge
// base that quietly holds fewer documents than the user believes is
// the worst failure this program has, because the answer still looks
// like an answer.
//
// 🔴 A SYMLINKED FOLDER IS THE NORMAL CASE HERE, NOT AN EDGE ONE:
// `--add` makes one for every path a user adds, so "a link inside a
// link" is just a user whose own folders contain links — which on a
// machine with a Dropbox, an external drive or a dotfiles repo is
// most of them.
import { test, expect } from 'bun:test';
import { mkdtemp, mkdir, writeFile, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scanDocs } from '../src/cli/workspace.ts';

/**
 * outside/a            <- what --add links to (level 1)
 *   real.md
 *   broken             -> outside/nope          (dangling)
 *   to-b               -> outside/b             (level 2)
 * outside/b
 *   inner.md
 *   deep/deeper.md
 *   file-link.md       -> outside/c/third.md    (a FILE link, inside a link)
 *   to-c               -> outside/c             (level 3)
 * outside/c
 *   third.md
 *   cycle              -> outside/a             (a cycle, two links deep)
 */
async function tree() {
  const root = await mkdtemp(join(tmpdir(), 'ragana-nested-'));
  const docs = join(root, 'knowledgebase');
  const out = join(root, 'outside');
  await mkdir(docs, { recursive: true });
  await mkdir(join(out, 'a'), { recursive: true });
  await mkdir(join(out, 'b', 'deep'), { recursive: true });
  await mkdir(join(out, 'c'), { recursive: true });
  await writeFile(join(out, 'a', 'real.md'), '# a\nalpha\n');
  await writeFile(join(out, 'b', 'inner.md'), '# b\nbravo\n');
  await writeFile(join(out, 'b', 'deep', 'deeper.md'), '# deep\ncharlie\n');
  await writeFile(join(out, 'c', 'third.md'), '# c\ndelta\n');
  await symlink(join(out, 'b'), join(out, 'a', 'to-b'), 'dir');
  await symlink(join(out, 'c'), join(out, 'b', 'to-c'), 'dir');
  await symlink(join(out, 'c', 'third.md'), join(out, 'b', 'file-link.md'), 'file');
  await symlink(join(out, 'a'), join(out, 'c', 'cycle'), 'dir');
  await symlink(join(out, 'nope'), join(out, 'a', 'broken'), 'dir');
  await symlink(join(out, 'a'), join(docs, 'a'), 'dir');
  return { docs };
}

test('a symlink inside a symlinked folder is walked', async () => {
  const { docs } = await tree();
  const rels = (await scanDocs(docs)).map((f) => f.rel);
  expect(rels).toContain('a/real.md');            // level 1
  expect(rels).toContain('a/to-b/inner.md');      // level 2
  expect(rels).toContain('a/to-b/deep/deeper.md');
});

test('nesting is not capped at two — level 3 is reached', async () => {
  const { docs } = await tree();
  const rels = (await scanDocs(docs)).map((f) => f.rel);
  expect(rels).toContain('a/to-b/to-c/third.md');
});

test('a FILE symlink inside a linked folder is indexed', async () => {
  // stat() vs dirent again, and for files the mistake is easier to
  // make because the entry looks like a plain name.
  const { docs } = await tree();
  const rels = (await scanDocs(docs)).map((f) => f.rel);
  expect(rels).toContain('a/to-b/file-link.md');
});

test('a cycle two links deep terminates, and does not duplicate', async () => {
  const { docs } = await tree();
  const files = await scanDocs(docs);
  const rels = files.map((f) => f.rel);
  // The cycle must not reappear as a/to-b/to-c/cycle/real.md …
  expect(rels.filter((r) => r.endsWith('real.md')).length).toBe(1);
  expect(new Set(rels).size).toBe(rels.length);
});

test('a dangling link is skipped rather than throwing', async () => {
  const { docs } = await tree();
  const rels = (await scanDocs(docs)).map((f) => f.rel);
  expect(rels.some((r) => r.includes('broken'))).toBe(false);
  expect(rels.length).toBeGreaterThan(0);
});

test('the positive control: without following links there would be nothing', async () => {
  // Proves the tests above are not passing because the fixture leaks
  // real directories: EVERY file found is behind at least one link.
  const { docs } = await tree();
  const rels = (await scanDocs(docs)).map((f) => f.rel);
  expect(rels.length).toBe(5);
  expect(rels.every((r) => r.startsWith('a/'))).toBe(true);
});
