// The hook indexes before it searches — but only as far as a time
// budget allows.
//
// 🔴 WHY A BUDGET AND NOT JUST `runIndex`. Measured on the 71-document
// bench corpus on 2026-12-26:
//
//   hook, no indexing          5.3–5.6 s
//   --index, nothing changed   5.4–6.3 s  (4.5 s of it loading the model,
//                                          0.3 s actually scanning)
//   --index, ONE new 18 KB doc 62.7 s     (57.1 s embedding 41 chunks)
//
// The scan is cheap because the hook has already paid for the model it
// needs to search. The EMBEDDING is not: one ordinary document costs a
// minute, and the installed hook has a 15 s timeout, so an unconditional
// `runIndex` would be killed mid-run on the first prompt after a drop of
// new files — and a killed hook attaches no context and says nothing.
// That is the hook's only failure mode, which is exactly why it must not
// be allowed to happen on a schedule the user never chose.
//
// So: always scan (cheap, keeps deletions and edits honest), embed only
// while there is budget left, and leave the rest for `--index`.

import { test, expect, describe } from 'bun:test';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ensureWorkspace } from '../src/cli/workspace.ts';
import { autoIndex } from '../src/cli/autoindex.ts';
import { stubEmbedder } from './fixtures.ts';

const docs = async (): Promise<{ layout: Awaited<ReturnType<typeof ensureWorkspace>>['layout']; dir: string }> => {
  const dir = await mkdtemp(join(tmpdir(), 'ragana-hookidx-'));
  const { layout } = await ensureWorkspace(dir, 'default');
  return { layout, dir };
};

describe('autoIndex', () => {
  test('a new file is picked up, so the hook can cite it on the same prompt', async () => {
    const { layout } = await docs();
    await writeFile(join(layout.docsDir, 'note.md'),
      '# Release QUASAR-7731\n\nThe staging cutover is owned by the platform team.\n');

    const r = await autoIndex(layout, stubEmbedder(), { budgetMs: 60_000 });
    expect(r.ran).toBe(true);
    expect(r.report?.added).toBe(1);
  });

  test('🔴 nothing to do costs no embedding work at all', async () => {
    // The common case by far: the hook fires on every prompt and the
    // corpus has not moved. It must not pay to discover that.
    const { layout } = await docs();
    await writeFile(join(layout.docsDir, 'note.md'), '# Stable\n\nUnchanged between prompts.\n');
    const e = stubEmbedder();
    await autoIndex(layout, e, { budgetMs: 60_000 });
    const before = e.calls;

    const r = await autoIndex(layout, e, { budgetMs: 60_000 });
    expect(r.ran).toBe(true);
    expect(r.report?.added).toBe(0);
    expect(e.calls).toBe(before);
  });

  test('🔴 an exhausted budget stops the run instead of overrunning the hook timeout', async () => {
    // budgetMs 0 is the degenerate case of "no time left", and it must
    // behave like the real one: stop at the nearest safe point and let
    // the search go ahead with whatever is already indexed. A hook that
    // blocks here is a hook that gets killed and attaches nothing.
    const { layout } = await docs();
    for (let i = 0; i < 5; i += 1) {
      await writeFile(join(layout.docsDir, `doc-${i}.md`), `# Doc ${i}\n\n${'word '.repeat(400)}\n`);
    }

    const r = await autoIndex(layout, stubEmbedder(), { budgetMs: 0 });
    expect(r.ran).toBe(true);
    expect(r.partial).toBe(true);
    expect(r.report?.interrupted).toBe(true);
    // 🔴 `processed`, NOT `added`. This assertion was written against
    // `added` first and failed with "5" while nothing had been indexed:
    // `added` is the size of the scan's diff — the PLAN — and an
    // interrupted run still reports the whole plan. `summary` had
    // already been fixed to say "0 of 5 files processed" in words, so
    // only numeric readers were being misled, and the budgeted hook is
    // a numeric reader that stops runs on purpose. The report now
    // carries what was actually written.
    expect(r.report?.processed).toBe(0);
    expect(r.report?.added).toBe(5);     // the plan, kept and now unambiguous
  });

  test('🔴 a failure is swallowed: no index is never a reason to lose the search', async () => {
    // The hook's contract is that it never breaks the prompt. Indexing
    // is strictly an improvement on top of that, so it inherits the
    // contract rather than weakening it.
    //
    // A DELETED docs folder is deliberately NOT the failure used here:
    // `scanDocs` answers "no files" for it on purpose, which keeps a
    // broken symlink from killing an hour-long run. An unreadable
    // database is a real failure, and it must still not throw.
    const { layout } = await docs();
    await rm(layout.dbFile, { force: true });
    await writeFile(layout.dbFile, 'this is not a database at all');

    const r = await autoIndex(layout, stubEmbedder(), { budgetMs: 60_000 });
    expect(r.ran).toBe(false);
    expect(r.error).toBeTruthy();
  });

  test('a missing docs folder is zero files, not a crash', async () => {
    const { layout } = await docs();
    await rm(layout.docsDir, { recursive: true, force: true });

    const r = await autoIndex(layout, stubEmbedder(), { budgetMs: 60_000 });
    expect(r.ran).toBe(true);
    expect(r.report?.processed).toBe(0);
  });

  test('disabled by budgetMs <= 0 being absent is not a thing: off is explicit', async () => {
    const { layout } = await docs();
    await writeFile(join(layout.docsDir, 'note.md'), '# A\n\ntext\n');
    const r = await autoIndex(layout, stubEmbedder(), { enabled: false, budgetMs: 60_000 });
    expect(r.ran).toBe(false);
  });
});
