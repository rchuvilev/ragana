// The database: what must survive and what must be droppable.

import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RagStore } from '../src/store.ts';
import type { Chunk } from '../src/types.ts';

const dbPath = async () =>
  join(await mkdtemp(join(tmpdir(), 'ragana-store-')), 'ragana-db.sqlite');

const chunk = (rel: string, text: string): Chunk => ({
  id: `${rel}#0`, path: rel, ord: 0, text, start: 0, end: text.length,
});

test('dropCooccurrence removes the vocabulary and keeps the index', async () => {
  // 🔴 cooc held 44.7 million rows on a real base — 3.7 GB of a 3.77 GB
  // database, for a feature that is off by default. The point of this
  // command is that the index survives it.
  const file = await dbPath();
  const store = new RagStore(file, 4);
  store.putChunks('doc.txt', [chunk('doc.txt', 'the deductible is 300 euro')],
    [new Float32Array([1, 0, 0, 0])]);
  store.close();

  const raw = new Database(file);
  raw.exec('CREATE TABLE cooc (k TEXT, v TEXT)');
  raw.exec('CREATE TABLE term_freq (term TEXT, count INTEGER)');
  raw.run("INSERT INTO cooc VALUES ('a', 'b')");
  raw.close();

  const again = new RagStore(file, 4);
  again.dropCooccurrence();
  expect(again.chunkCount()).toBe(1);
  again.close();

  const check = new Database(file, { readonly: true });
  const tables = check.query<{ name: string }, []>(
    "SELECT name FROM sqlite_master WHERE type = 'table'",
  ).all().map((r) => r.name);
  check.close();
  expect(tables).not.toContain('cooc');
  expect(tables).not.toContain('term_freq');
  expect(tables).toContain('chunks');
});

test('dropping a vocabulary that was never built is harmless', async () => {
  const store = new RagStore(await dbPath(), 4);
  store.dropCooccurrence();
  store.dropCooccurrence();
  expect(store.chunkCount()).toBe(0);
  store.close();
});

test('the generation a long-lived process watches survives a reopen', async () => {
  // src/session.ts keys its freshness on this value, so it has to be a
  // plain persisted string and nothing cleverer.
  const file = await dbPath();
  const store = new RagStore(file, 4);
  expect(store.getMeta('generation')).toBeNull();
  store.setMeta('generation', '1764250000000');
  store.close();

  const again = new RagStore(file, 4);
  expect(again.getMeta('generation')).toBe('1764250000000');
  again.close();
});
