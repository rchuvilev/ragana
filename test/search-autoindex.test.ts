// A search picks up documents added since the last index.
//
// 🔴 MEASURED BEFORE WIRING IT IN, because "it only takes seconds" is
// exactly the kind of claim that turns out to cost a user 5 s per
// query. On the real 82-file corpus:
//
//   nothing changed      1.0 s
//   one file changed     1.4 s
//   one new small file   2.1 s
//
// against a search that already costs ~10.5 s end to end — the model
// load dominates, and the indexing rides along on a model the session
// has to load anyway. Comparing the hook with and without it came out
// at -0.7 s, i.e. inside run-to-run noise.
//
// ⚠️ `touch` DOES NOT trigger reindexing: ragana keys on a content
// hash, not mtime. A first version of the probe measured `touch` and
// concluded "0.7 s, basically free" while nothing had been indexed at
// all.

import { describe, expect, test } from 'bun:test';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ensureWorkspace } from '../src/cli/workspace.ts';
import { runIndex } from '../src/cli/indexer.ts';
import {
  autoIndex, searchIndexOptions, searchIndexBudgetMs, HOOK_INDEX_BUDGET_MS,
} from '../src/cli/autoindex.ts';
import { stubEmbedder } from './fixtures.ts';

async function workspace() {
  const home = await mkdtemp(join(tmpdir(), 'ragana-search-ai-'));
  // ensureWorkspace returns { layout, created } — the layout is nested,
  // and taking the whole result left docsDir undefined.
  const { layout } = await ensureWorkspace(home, 'default');
  return { home, layout };
}

describe('auto-indexing on an explicit search', () => {
  test('🔴 a document added after the last index is searchable', async () => {
    const { layout } = await workspace();
    const emb = stubEmbedder();

    await writeFile(join(layout.docsDir, 'first.md'), 'первый документ про деплой');
    await runIndex(layout, emb, { media: 'skip' });

    // Added behind the index's back, the way a user drops a file in.
    await writeFile(join(layout.docsDir, 'second.md'), 'второй документ про откат');

    const res = await autoIndex(layout, emb, {
      budgetMs: searchIndexBudgetMs({}),
      index: searchIndexOptions(),
    });
    expect(res.ran).toBe(true);
    expect(res.report?.added ?? 0).toBeGreaterThan(0);
  });

  test('🔴 an unchanged corpus is not re-embedded', async () => {
    // The cost that makes this acceptable on every search: with nothing
    // new, the pass is a hash scan and adds nothing.
    const { layout } = await workspace();
    const emb = stubEmbedder();
    await writeFile(join(layout.docsDir, 'only.md'), 'единственный документ');
    await runIndex(layout, emb, { media: 'skip' });

    const res = await autoIndex(layout, emb, {
      budgetMs: searchIndexBudgetMs({}),
      index: searchIndexOptions(),
    });
    expect(res.ran).toBe(true);
    expect(res.report?.added ?? 0).toBe(0);
  });

  test('🔴 a search gets a LARGER budget than the hook', () => {
    // The hook runs on every prompt nobody asked for, so it is capped
    // tight. A search is a thing the user is waiting for on purpose.
    expect(searchIndexBudgetMs({})).toBeGreaterThan(HOOK_INDEX_BUDGET_MS);
  });

  test('media stays skipped: a search must not wait on OCR or whisper', () => {
    expect(searchIndexOptions().media).toBe('skip');
  });
});
