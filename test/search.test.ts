// Searching a real corpus: is the right document first, is junk
// nothing, and can what a PDF, a scan or a recording SAID be found.
//
// 🔴 WHAT THIS COVERS THAT NOTHING ELSE DID. `extract.test.ts` proves
// the three non-text formats become text under a coordinate, and
// `indexer.test.ts` proves indexing survives a crashing file — with a
// stub embedder of four dimensions, which can rank nothing. Between
// the two sat the question this program exists to answer: can what was
// SAID in a recording be FOUND, and does the citation say where to
// listen. Nothing asserted that a scan or a recording was reachable
// through search at all.
//
// The quality half had no gate either. `test/eval.ts` measures it, but
// it needs somebody's base and somebody's labels — on a clone it has
// nothing to say. This file carries its own corpus, so it answers
// everywhere, and it answers about the SHIPPING PATH: the same
// `runIndex`, the same `createCachedEmbedder`, the same `Searcher`
// the CLI builds, with the defaults the CLI uses.
//
// ⚠️ SLOW ON PURPOSE, ~20 s: tesseract and whisper run for real. A
// faster version of this test would be a version that proves nothing —
// that is the hole `test/fixtures.ts` was written to close.

import { test, expect } from 'bun:test';
import { cp, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ensureWorkspace } from '../src/cli/workspace.ts';
import { runIndex } from '../src/cli/indexer.ts';
import { createCachedEmbedder } from '../src/cli/embedder.ts';
import { RagStore } from '../src/cli/store.ts';
import { Searcher, sourceOf } from '../src/cli/search.ts';
import type { Citation } from '../src/cli/types.ts';
import { sample } from './fixtures.ts';

/** Enough text to become several chunks, which is what `perFile` is about. */
const REVIEW = [
  '# Регламент код-ревью',
  '',
  'Каждый пулл-реквест получает два аппрува, и один из них от владельца',
  'затронутой области. Ревью начинается с требований, а не с диффа:',
  'сначала проверяется, что описана задача и что к ней есть приёмка.',
  '',
  '## Что проверяется в первую очередь',
  '',
  'Границы доверия: валидация входа, права доступа, всё, что уходит в лог.',
  'Дальше идут тесты — на каждую ветку логики должен быть излом, то есть',
  'проверка, которая падает, если логику сломать. Автор прикладывает',
  'доказательства прогона, а не утверждение о нём.',
  '',
  '## Когда ревью откладывается',
  '',
  'Если ветка не собирается или гейты красные, ревью не начинается:',
  'читать диффы, которые всё равно изменятся, — это работа дважды.',
  'То же самое с веткой, которую перебазируют во время чтения.',
].join('\n');

/** Built once; the first test pays for it, the rest await the same promise. */
const ready = (async () => {
  const base = await mkdtemp(join(tmpdir(), 'ragana-search-'));
  const { layout } = await ensureWorkspace(base);
  const doc = (name: string, body: string) =>
    writeFile(join(layout.docsDir, name), body, 'utf8');

  await doc('договор.md', [
    '# Договор страхования',
    '',
    'Франшиза по каждому страховому случаю составляет 300 евро.',
    'Если ущерб меньше франшизы, выплата не производится.',
  ].join('\n'));
  await doc('регламент.md', REVIEW);
  await doc('onboarding.md', [
    '# Setting up a new laptop',
    '',
    'Install the toolchain, then ask the team lead for repository access.',
    'A machine is considered ready once the test suite passes locally.',
  ].join('\n'));

  // The three formats a text-only search cannot reach, as real files.
  await cp(await sample('pdf'), join(layout.docsDir, 'basicapi.pdf'));
  await cp(await sample('image'), join(layout.docsDir, 'phototest.tif'));
  await cp(await sample('audio'), join(layout.docsDir, 'jfk.wav'));

  const embedder = await createCachedEmbedder(layout.dbFile);
  // `media: 'transcribe'` is the consent the CLI asks for with --media;
  // `base` is the size --setup installs, so this is what a user gets.
  const report = await runIndex(layout, embedder, {
    media: 'transcribe', asrModel: 'base', ocrLanguages: 'eng',
  });

  const store = new RagStore(layout.dbFile, embedder.dim);
  const searcher = new Searcher(store, embedder);
  searcher.setDocsDir(layout.docsDir);
  return { searcher, report, layout };
})();

/** The paths of the citations, in rank order. */
const paths = (cites: Citation[]): string[] => cites.map((c) => c.chunk.path);

test('🟢 every format in the corpus reached the index', async () => {
  const { report } = await ready;
  expect(report.warnings).toEqual([]);
  // Three text documents, a PDF, a scan and a recording — the whole
  // coordinate table, in one index.
  expect(report.added).toBe(6);
  expect(report.chunksAdded).toBeGreaterThan(6);
}, 300_000);

test('🟢 QUALITY: the document that answers is first, and both arms agree', async () => {
  const { searcher } = await ready;
  const { citations } = await searcher.search('какая франшиза по договору');
  expect(citations.length).toBeGreaterThan(0);
  expect(citations[0]!.chunk.path).toBe('договор.md');
  // 🔴 `hybrid` is what the hook injects — a hit only one arm found is
  // dropped from an agent's prompt, so "found it" is not enough.
  expect(citations[0]!.via).toBe('hybrid');
  expect(citations[0]!.chunk.text).toContain('300 евро');
}, 60_000);

test('🔴 QUALITY: junk gives the hook nothing to attach', async () => {
  const { searcher } = await ready;
  // Nonsense, and an instruction made of real corpus words — the two
  // kinds the junk half of `test/eval.ts` is built from.
  for (const junk of ['квазимодокракозябра', 'zzzqqq wobble frobnicate']) {
    const { citations } = await searcher.search(junk);
    const injected = citations.filter((c) => c.via === 'hybrid');
    expect(injected, `${junk} -> ${paths(injected).join(', ')}`).toEqual([]);
  }
}, 60_000);

test('🔴 QUALITY: one document takes ONE slot, whatever it has to say', async () => {
  const { searcher } = await ready;
  // The regulation answers this from several of its sections at once,
  // so it is the case `perFile` exists for — measured on 25 513
  // chunks, one file took six of twenty slots. The knob is compared
  // against itself here: the same query with the cap off.
  const q = 'что проверяется на ревью: тесты, права доступа, аппрувы';
  // ⚠️ `merge: false` IN BOTH PROBES, or the knob has nothing to cap:
  // the regulation's six chunks are adjacent, and `mergeAdjacent`
  // runs BEFORE the cap (link wide, merge, cap, cut) — so it hands
  // the cap one long citation instead of several. Turning merge off
  // in both is what isolates `perFile` from it.
  const uncapped = await searcher.search(q, { perFile: 0, merge: false });
  const capped = await searcher.search(q, { merge: false });

  const from = (c: Citation[]) => paths(c).filter((p) => p === 'регламент.md').length;
  expect(from(uncapped.citations)).toBeGreaterThan(1);   // it has more to say…
  expect(from(capped.citations)).toBe(1);                // …and gets one slot

  // And on the path a user actually takes, no document repeats.
  const shipped = await searcher.search(q);
  expect(new Set(paths(shipped.citations)).size).toBe(shipped.citations.length);
}, 60_000);

test('🟢 MULTIMODAL: a PDF is searchable and the citation carries its page', async () => {
  const { searcher } = await ready;
  const { citations } = await searcher.search('Powered by TCPDF');
  const hit = citations[0]!;
  expect(hit.chunk.path).toBe('basicapi.pdf');
  // The coordinate is the whole point: a citation an agent cannot
  // refer back to is a quote without a source.
  expect(hit.chunk.page).toBeGreaterThanOrEqual(1);
  expect(sourceOf(hit.chunk)).toMatch(/^basicapi\.pdf \(p\. \d\)$/);
}, 60_000);

test('🟢 MULTIMODAL: text recognised in a scan is searchable', async () => {
  const { searcher } = await ready;
  const { citations } = await searcher.search('the quick brown dog jumped over the lazy fox');
  const hit = citations[0]!;
  expect(hit.chunk.path).toBe('phototest.tif');
  expect(hit.chunk.text).toContain('quick brown dog');
  expect(sourceOf(hit.chunk)).toBe('phototest.tif (p. 1)');
}, 60_000);

test('🟢 MULTIMODAL: speech is searchable, and the citation says WHEN', async () => {
  const { searcher } = await ready;
  const { citations } = await searcher.search('ask not what your country can do for you');
  const hit = citations[0]!;
  expect(hit.chunk.path).toBe('jfk.wav');
  // A quote from a recording without a timecode does not say where to
  // listen — the requirement the coordinate table states for audio.
  expect(hit.chunk.startSec).toBe(0);
  expect(hit.chunk.endSec).toBeGreaterThan(5);
  expect(sourceOf(hit.chunk)).toMatch(/^jfk\.wav \(\d\d:\d\d–\d\d:\d\d\)$/);
}, 60_000);
