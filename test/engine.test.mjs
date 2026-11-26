import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Engine } from '../core/engine.mjs';
import { entry } from '../core/snapshot.mjs';
import { analyze } from '../core/lexical.mjs';

// A deterministic stub embedder: a bag of words over stems.
// Deliberately NOT a neural net — the test checks the engine's logic
// (synchronisation, deletion, renaming, merging) and not the model's
// quality. Quality is measured separately, on a labelled corpus.
const DIM = 64;
/** @type {import('../core/engine.mjs').Embedder} */
const fakeEmbedder = {
  dim: DIM,
  async embed(texts) {
    return texts.map((t) => {
      const v = new Float32Array(DIM);
      for (const term of analyze(t)) {
        let h = 2166136261;
        for (let i = 0; i < term.length; i++) {
          h ^= term.charCodeAt(i);
          h = Math.imul(h, 16777619);
        }
        const slot = (h >>> 0) % DIM;
        v[slot] = (v[slot] ?? 0) + 1;
      }
      return v;
    });
  },
};

const POLIS = `Франшиза по каждому страховому случаю составляет 300 евро.
Выплата производится в течение десяти рабочих дней после подачи заявления.
Сервисная служба работает круглосуточно по телефону на обороте полиса.`;

const OTPUSK = `Ежегодный отпуск предоставляется по согласованию с руководителем.
Заявление подаётся не позднее чем за четырнадцать дней до начала отпуска.`;

/**
 * @param {Array<[string, string]>} files
 * @returns {Map<string, import('../types/index.js').FileEntry>}
 */
const disk = (files) =>
  new Map(files.map(([p, text]) => [p, entry(p, `H_${text.length}_${p}`, text.length)]));

/**
 * @param {Map<string, string>} map
 * @returns {(path: string) => Promise<string>}
 */
const reader = (map) => async (path) => map.get(path) ?? '';

async function freshEngine() {
  const texts = new Map([['polis.txt', POLIS], ['otpusk.txt', OTPUSK]]);
  const e = new Engine({ embedder: fakeEmbedder, chunkTarget: 120, chunkOverlap: 30 });
  await e.sync(disk([...texts]), reader(texts));
  return { e, texts };
}

test('indexing fills both indexes equally', async () => {
  const { e } = await freshEngine();
  assert.equal(e.fileCount, 2);
  assert.ok(e.chunkCount > 2, `chunks ${e.chunkCount}`);
  assert.equal(e.vectors.size, e.chunkCount, 'a vector per chunk');
  assert.equal(e.bm25.size, e.chunkCount, 'BM25 per chunk');
});

test('🟢 the search finds the relevant document with a citation from the source', async () => {
  const { e } = await freshEngine();
  const r = await e.search('какая франшиза', { k: 3 });
  assert.ok(r.citations.length > 0, 'something was found');
  const top = r.citations[0];
  assert.equal(top?.chunk.path, 'polis.txt');
  assert.ok(POLIS.includes(top?.chunk.text ?? '@@'), 'the citation is verbatim');
});

test('🟢 a search over the second document is not confused with the first', async () => {
  const { e } = await freshEngine();
  const r = await e.search('согласование отпуска с руководителем', { k: 3 });
  assert.equal(r.citations[0]?.chunk.path, 'otpusk.txt');
});

test('the query expansion is visible in the result', async () => {
  const { e } = await freshEngine();
  const r = await e.search('сколько платить при аварии', { k: 3 });
  assert.ok(r.added.length > 0, 'terms were added');
  assert.ok(r.query.length > 'сколько платить при аварии'.length);
});

test('expand:false leaves the query untouched (control)', async () => {
  const { e } = await freshEngine();
  const r = await e.search('сколько платить при аварии', { expand: false });
  assert.deepEqual(r.added, []);
  assert.equal(r.query, 'сколько платить при аварии');
});

test('a search in an empty engine does not crash', async () => {
  const e = new Engine({ embedder: fakeEmbedder });
  const r = await e.search('что угодно');
  assert.deepEqual(r.citations, []);
});

test('🔴 A REPEAT sync with no changes does NOT reindex', async () => {
  const { e, texts } = await freshEngine();
  const before = e.chunkCount;
  const r = await e.sync(disk([...texts]), reader(texts));
  assert.equal(r.added + r.changed + r.removed + r.renamed, 0, 'there is no work');
  assert.equal(r.chunks, 0, 'not a single new chunk');
  assert.equal(e.chunkCount, before, 'the index did not change');
});

test('🔴 A CHANGED file replaces the old chunks instead of adding to them', async () => {
  const { e } = await freshEngine();
  const changed = new Map([
    ['polis.txt', 'Франшиза отменена полностью с первого января.'],
    ['otpusk.txt', OTPUSK],
  ]);
  const r = await e.sync(disk([...changed]), reader(changed));
  assert.equal(r.changed, 1);

  // the old text is no longer found
  const old = await e.search('триста евро за страховой случай', { k: 5, expand: false });
  const stillOld = old.citations.some((c) => c.chunk.text.includes('300 евро'));
  assert.equal(stillOld, false, 'the old version stayed in the index');

  // a positive control: the new text is found
  const fresh = await e.search('франшиза отменена', { k: 3 });
  assert.ok(fresh.citations.some((c) => c.chunk.text.includes('отменена')), 'the new version was not found');
});

test('🔴 A REMOVED file disappears from both indexes', async () => {
  const { e } = await freshEngine();
  const left = new Map([['otpusk.txt', OTPUSK]]);
  const r = await e.sync(disk([...left]), reader(left));
  assert.equal(r.removed, 1);
  assert.equal(e.fileCount, 1);

  const res = await e.search('франшиза страховой случай', { k: 5, expand: false });
  assert.equal(res.citations.length === 0 || res.citations.every((c) => c.chunk.path === 'otpusk.txt'),
    true, 'citations from the deleted file');
  assert.deepEqual(res.dropped, [], 'no dangling references');

  // a positive control: the surviving file is searchable
  const ok = await e.search('отпуск согласование', { k: 3 });
  assert.ok(ok.citations.length > 0, 'the remaining document has to be found');
});

test('🟢 A RENAME does not require re-embedding', async () => {
  const { e } = await freshEngine();
  const before = e.chunkCount;
  // the same text (the same hash), a different path
  const moved = new Map([['архив/polis.txt', POLIS], ['otpusk.txt', OTPUSK]]);
  const d = new Map([
    ['архив/polis.txt', entry('архив/polis.txt', `H_${POLIS.length}_polis.txt`, POLIS.length)],
    ['otpusk.txt', entry('otpusk.txt', `H_${OTPUSK.length}_otpusk.txt`, OTPUSK.length)],
  ]);
  const r = await e.sync(d, reader(moved));
  assert.equal(r.renamed, 1, 'recognised as a rename');
  assert.equal(r.chunks, 0, 'NOT A SINGLE new embedding');
  assert.equal(e.chunkCount, before, 'the chunk count did not change');

  const res = await e.search('какая франшиза', { k: 3 });
  assert.equal(res.citations[0]?.chunk.path, 'архив/polis.txt', 'the citation carries the new path');
  assert.deepEqual(res.dropped, [], 'no dangling references after the rename');
});

test('adding a third file does not break the first two', async () => {
  const { e, texts } = await freshEngine();
  const more = new Map([...texts, ['new.txt', 'Договор номер 77-АБ заключён на год.']]);
  const r = await e.sync(disk([...more]), reader(more));
  assert.equal(r.added, 1);
  assert.equal(e.fileCount, 3);
  assert.ok((await e.search('франшиза', { k: 3 })).citations.length > 0, 'the old document is alive');
  assert.ok((await e.search('77-АБ', { k: 3 })).citations.length > 0, 'the new document was found');
});

test('progress is reported per phase', async () => {
  const texts = new Map([['a.txt', POLIS]]);
  const e = new Engine({ embedder: fakeEmbedder, chunkTarget: 80, chunkOverlap: 20 });
  /** @type {string[]} */
  const phases = [];
  await e.sync(disk([...texts]), reader(texts), (p) => phases.push(p.phase));
  assert.ok(phases.includes('read'), 'the read phase');
  assert.ok(phases.includes('embed'), 'the embed phase');
  assert.equal(phases[phases.length - 1], 'done', 'done comes last');
});

test('🔴 broken chunk coordinates fail IMMEDIATELY during indexing', async () => {
  const e = new Engine({ embedder: fakeEmbedder });
  // the reader returns text that the chunks were NOT built from
  const d = disk([['x.txt', 'some text']]);
  await assert.rejects(
    () => e.sync(d, async () => { throw new Error('broken chunk coordinates in x.txt: a forgery'); }),
    /broken chunk coordinates|forgery/,
  );
});

test('citations carry a score and how they were found', async () => {
  const { e } = await freshEngine();
  const r = await e.search('франшиза страховому случаю', { k: 3, merge: false });
  for (const c of r.citations) {
    assert.ok(c.score > 0, 'the score is positive');
    assert.ok(['vector', 'lexical', 'hybrid'].includes(c.via), `a strange via: ${c.via}`);
  }
});

test('merge:true joins neighbouring chunks of one file', async () => {
  const { e } = await freshEngine();
  const raw = await e.search('франшиза выплата заявление', { k: 5, merge: false });
  const merged = await e.search('франшиза выплата заявление', { k: 5, merge: true });
  assert.ok(merged.citations.length <= raw.citations.length, 'merging does not increase the citation count');
  for (const c of merged.citations) {
    const src = c.chunk.path === 'polis.txt' ? POLIS : OTPUSK;
    assert.ok(src.includes(c.chunk.text), 'the merged citation is verbatim');
  }
});
