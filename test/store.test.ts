// The database: what must survive and what must be droppable.

import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RagStore } from '../src/cli/store.ts';
import type { Chunk } from '../src/cli/types.ts';

const dbPath = async () =>
  join(await mkdtemp(join(tmpdir(), 'ragana-store-')), 'ragana-db.sqlite');

const chunk = (rel: string, text: string): Chunk => ({
  id: `${rel}#0`, path: rel, ord: 0, text, start: 0, end: text.length,
});

test('the legacy vocabulary is dropped and the index survives it', async () => {
  // 🔴 cooc held 44.7 million rows on a real base — 3.7 GB of a 3.77 GB
  // database, for a query expansion that is gone now. The point of the
  // migration is that everything else in the file survives it.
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
  again.dropLegacyVocabulary();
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

test('🔴 a VACUUM that cannot run does not take the drop with it', async () => {
  // VACUUM writes a second copy of the file before replacing the
  // original, so a full disk throws — after the drops have committed.
  // Letting that escape would mean a machine low on space could no
  // longer index at all. Forced here by pointing SQLite's temporary
  // directory at a file, which is the cheapest way to make it fail.
  const file = await dbPath();
  const store = new RagStore(file, 4);
  store.putChunks('doc.txt', [chunk('doc.txt', 'the deductible is 300 euro')],
    [new Float32Array([1, 0, 0, 0])]);
  store.close();

  const raw = new Database(file);
  raw.exec('CREATE TABLE cooc (k TEXT, v TEXT)');
  raw.close();

  const again = new RagStore(file, 4);
  // SQLite refuses to VACUUM from inside a transaction, which is the
  // one way to make it fail on demand. A full disk is the reason this
  // guard exists; the failure it has to survive is the same either way.
  const raw2 = (again as unknown as { db: Database }).db;
  raw2.exec('BEGIN');
  expect(() => again.dropLegacyVocabulary()).not.toThrow();
  raw2.exec('COMMIT');
  expect(again.chunkCount()).toBe(1);
  again.close();

  const check = new Database(file);
  const tables = check.query<{ name: string }, []>(
    "SELECT name FROM sqlite_master WHERE type = 'table'",
  ).all().map((r) => r.name);
  check.close();
  expect(tables).not.toContain('cooc');
});

test('dropping a vocabulary that was never built is harmless', async () => {
  // An index built since the feature was removed has no such tables,
  // and the migration runs on EVERY --index: it must cost nothing and
  // must not reach the VACUUM.
  const store = new RagStore(await dbPath(), 4);
  store.dropLegacyVocabulary();
  store.dropLegacyVocabulary();
  expect(store.chunkCount()).toBe(0);
  store.close();
});

test('🔴 a second writer waits for the lock instead of being refused', async () => {
  // bun:sqlite leaves busy_timeout at 0, and WAL allows one writer. The
  // embedding cache writes the query's vector on EVERY search, on the
  // same file an indexing run is writing chunks to — so a prompt
  // arriving mid-index used to get SQLITE_BUSY on the spot. The hook
  // swallows its errors by design, which is how this would have been
  // invisible.
  //
  // THE LOCK IS HELD BY A SEPARATE PROCESS on purpose: bun:sqlite is
  // synchronous, so a transaction held inside this one would block the
  // only thread and deadlock the test instead of exercising the wait.
  const file = await dbPath();
  new RagStore(file, 4).close();
  const marker = `${file}.locked`;

  const holder = Bun.spawn([process.execPath, '-e', `
    import { Database } from 'bun:sqlite';
    const db = new Database(${JSON.stringify(file)});
    db.exec('PRAGMA journal_mode = WAL');
    db.exec('BEGIN IMMEDIATE');
    await Bun.write(${JSON.stringify(marker)}, 'x');
    await Bun.sleep(700);
    db.exec('COMMIT');
  `]);
  for (let i = 0; i < 300 && !(await Bun.file(marker).exists()); i++) {
    await Bun.sleep(10);
  }
  expect(await Bun.file(marker).exists()).toBe(true);

  const store = new RagStore(file, 4);
  store.putChunks('doc.txt', [chunk('doc.txt', 'waited it out')],
    [new Float32Array([1, 0, 0, 0])]);
  expect(store.chunkCount()).toBe(1);
  store.close();
  await holder.exited;
});

test('🔴 opening a FRESH database while another process is creating it', async () => {
  // The ordering defect the terminal shell found: `PRAGMA journal_mode
  // = WAL` takes a lock of its own, so a busy_timeout set on the NEXT
  // line never applies to it — the switch itself failed with "database
  // is locked" from a connection that had just been told to wait.
  //
  // It needs a database that does NOT exist yet: once the file is there
  // and already in WAL, the switch is a no-op and nothing contends.
  const file = await dbPath();
  const marker = `${file}.locked`;

  const holder = Bun.spawn([process.execPath, '-e', `
    import { Database } from 'bun:sqlite';
    const db = new Database(${JSON.stringify(file)}, { create: true });
    // Deliberately NOT in WAL: once the file is already in WAL the
    // switch is a no-op and takes no lock, which is why the first
    // version of this test passed with the defect still in place.
    db.exec('BEGIN IMMEDIATE');
    db.exec('CREATE TABLE IF NOT EXISTS probe (x TEXT)');
    await Bun.write(${JSON.stringify(marker)}, 'x');
    await Bun.sleep(700);
    db.exec('COMMIT');
  `]);
  for (let i = 0; i < 300 && !(await Bun.file(marker).exists()); i++) {
    await Bun.sleep(10);
  }

  const store = new RagStore(file, 4);
  expect(store.chunkCount()).toBe(0);
  store.close();
  await holder.exited;
});
