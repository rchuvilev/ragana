// Indexing resilience: one failing file must not cost all the work.

import { test, expect } from 'bun:test';
import { rm, writeFile } from 'node:fs/promises';
import {
  ensureWorkspace, loadKnowledgeBase, saveKnowledgeBase,
} from '../src/cli/workspace.ts';
import { runIndex } from '../src/cli/indexer.ts';
import { join } from 'node:path';
import type { Embedder } from '../src/cli/types.ts';

const tmp = () => `/tmp/ragana-idx-${Math.random().toString(36).slice(2)}`;

/** A stub embedder: it crashes on exactly the text that is marked. */
function stubEmbedder(poison: string): Embedder {
  return {
    dim: 4,
    async embed(texts: string[]): Promise<Float32Array[]> {
      if (texts.some((t) => t.includes(poison))) {
        // We reproduce the real crash: on a 3.7 MB styles.txt the
        // tokenizer returned exactly this.
        throw new RangeError('Maximum call stack size exceeded.');
      }
      return texts.map(() => Float32Array.from([1, 0, 0, 0]));
    },
  };
}

test('🔴 a crash on one file does not lose what was already processed', async () => {
  const base = tmp();
  const { layout } = await ensureWorkspace(base);
  const doc = (name: string, body: string) =>
    writeFile(join(layout.docsDir, name), body, 'utf8');

  await doc('а-первый.txt', 'Франшиза составляет 300 евро. Выплата за десять дней.');
  await doc('б-сбойный.txt', 'Тут лежит ОТРАВА. И ещё одно предложение рядом.');
  await doc('в-третий.txt', 'Сервисный центр работает по будням. С девяти до шести.');

  const report = await runIndex(layout, stubEmbedder('ОТРАВА'));

  // 1. The indexing RAN TO THE END instead of dying on the second file
  expect(report.warnings.some((w) => w.includes('б-сбойный.txt'))).toBe(true);
  expect(report.chunksAdded).toBeGreaterThan(0);

  // 2. The registry on disk remembers the processed files and does NOT
  //    remember the failing one — so a repeat run takes on only that one
  const registry = (await loadKnowledgeBase(layout.registryFile)).filesProcessed;
  expect(Object.keys(registry)).toContain('а-первый.txt');
  expect(Object.keys(registry)).toContain('в-третий.txt');
  expect(Object.keys(registry)).not.toContain('б-сбойный.txt');

  await rm(base, { recursive: true, force: true });
});

test('🔴 a repeat run takes on only the failing file', async () => {
  const base = tmp();
  const { layout } = await ensureWorkspace(base);
  await writeFile(join(layout.docsDir, 'хороший.txt'), 'Первое. Второе. Третье.', 'utf8');
  await writeFile(join(layout.docsDir, 'плохой.txt'), 'Внутри ОТРАВА. И ещё.', 'utf8');

  await runIndex(layout, stubEmbedder('ОТРАВА'));
  // The second pass with a working embedder: the good file is already in the registry
  const second = await runIndex(layout, stubEmbedder('НИЧЕГО'));

  expect(second.added + second.changed).toBe(1);
  // Only the good one: the README `ensureWorkspace` writes is ours and
  // is not indexed at all (`isOwnReadme`).
  expect(second.same).toBeGreaterThanOrEqual(1);
  expect(second.warnings.length).toBe(0);

  await rm(base, { recursive: true, force: true });
});

test('🟢 the knowledgebase.json rules filter files out', async () => {
  const base = tmp();
  const { layout } = await ensureWorkspace(base);
  const doc = (name: string, body: string) =>
    writeFile(join(layout.docsDir, name), body, 'utf8');

  await doc('договор.txt', 'Франшиза 300 евро. Выплата десять дней. Третье.');
  await doc('стили.css', 'Какой-то стиль. Ещё строка. И третья.');
  // 2 MB on one line — exactly the case the rule exists for
  await doc('выгрузка.txt', 'x'.repeat(2 * 1024 * 1024));

  const kb = await loadKnowledgeBase(layout.registryFile);
  await saveKnowledgeBase(layout.registryFile, {
    ...kb, excludeFileRegex: '\\.css$', excludeFileMoreXMb: 1,
  });

  const report = await runIndex(layout, stubEmbedder('НИЧЕГО'));

  // Two, and only two: our own README is dropped before this count,
  // which is about the user's documents.
  expect(report.skipped).toBe(2);
  // the filtering is VISIBLE, not silent
  expect(report.warnings.some((w) => w.includes('skipped by the knowledgebase.json rules'))).toBe(true);

  const processed = Object.keys(
    (await loadKnowledgeBase(layout.registryFile)).filesProcessed,
  );
  expect(processed).toContain('договор.txt');
  expect(processed).not.toContain('стили.css');
  expect(processed).not.toContain('выгрузка.txt');

  await rm(base, { recursive: true, force: true });
});

test('🔴 a rule added AFTER indexing removes what was already indexed', async () => {
  const base = tmp();
  const { layout } = await ensureWorkspace(base);
  // Sentences longer than 20 characters: the indexer drops shorter
  // chunks, and there would be nothing to delete.
  await writeFile(join(layout.docsDir, 'лишний.css'),
    'Правило оформления заголовка страницы. Отступы и поля для таблицы. '
    + 'Шрифт основного текста документа.', 'utf8');
  await writeFile(join(layout.docsDir, 'нужный.txt'),
    'Франшиза по каждому случаю составляет триста евро. '
    + 'Выплата производится в течение десяти рабочих дней.', 'utf8');

  const first = await runIndex(layout, stubEmbedder('НИЧЕГО'));
  expect(first.chunksAdded).toBeGreaterThan(0);

  const kb = await loadKnowledgeBase(layout.registryFile);
  await saveKnowledgeBase(layout.registryFile, { ...kb, excludeFileRegex: '\\.css$' });

  // A filtered-out file looks as if it had vanished, so its chunks leave
  // the database through the ordinary deletion path — the rule is retroactive.
  const second = await runIndex(layout, stubEmbedder('НИЧЕГО'));
  expect(second.removed).toBe(1);
  expect(second.chunksRemoved).toBeGreaterThan(0);
  expect(Object.keys((await loadKnowledgeBase(layout.registryFile)).filesProcessed))
    .not.toContain('лишний.css');

  await rm(base, { recursive: true, force: true });
});

test('a bad regexp does not kill indexing but reports itself', async () => {
  const base = tmp();
  const { layout } = await ensureWorkspace(base);
  await writeFile(join(layout.docsDir, 'док.txt'), 'Первое. Второе. Третье.', 'utf8');
  const kb = await loadKnowledgeBase(layout.registryFile);
  await saveKnowledgeBase(layout.registryFile, { ...kb, excludeFileRegex: '([' });

  // A typo in one line of the file must not deprive a person of indexing
  const report = await runIndex(layout, stubEmbedder('НИЧЕГО'));
  expect(report.warnings.some((w) => w.includes('excludeFileRegex'))).toBe(true);
  expect(report.skipped).toBe(0);
  expect(report.chunksAdded).toBeGreaterThan(0);

  await rm(base, { recursive: true, force: true });
});

test('🔴 the section heading survives indexing into the database', async () => {
  // The chunker attaches `heading`, but the indexer REBUILDS every
  // chunk field by field before storing it, and the field was missing
  // from that list once already: the chunker's own test stayed green
  // while every heading in the database was NULL. Only an end-to-end
  // check closes that gap.
  const base = tmp();
  const { layout } = await ensureWorkspace(base);
  await writeFile(join(layout.docsDir, 'guide.md'), [
    '# Внутренний регламент',
    '',
    '## Правило раскладки заметок',
    '',
    'Данные, специфичные для одного репозитория, живут в его подкаталоге и нигде больше.',
    'Каталог общий для всех, поэтому пофайловые настройки доступа туда не попадают.',
  ].join('\n'), 'utf8');

  await runIndex(layout, stubEmbedder('no such text'));

  const { RagStore } = await import('../src/cli/store.ts');
  const store = new RagStore(layout.dbFile, 4);
  const chunks = store.loadChunks().filter((c) => c.path === 'guide.md');
  store.close();

  expect(chunks.length).toBeGreaterThan(0);
  expect(chunks.some((c) => c.heading === 'Правило раскладки заметок')).toBe(true);
  // The quoted text stays a verbatim slice: the heading is metadata and
  // must never be glued into what gets cited.
  for (const c of chunks) {
    expect(c.text.includes('Правило раскладки заметок\nДанные')).toBe(false);
  }

  await rm(base, { recursive: true, force: true });
});

// ---------- stopping a run that takes minutes ----------

test('🔴 a stop between files keeps what was done and nothing half-done', async () => {
  // The requirement: Esc finishes the current embedding batch, writes
  // the registry and reports how many of how many were processed —
  // what was done stays in the index, the rest is picked up next run.
  // Checked through `shouldStop` rather than a real SIGTERM: the
  // signal handler's whole job is to set this flag, and a race on a
  // process is not a test of the contract.
  const base = tmp();
  const { layout } = await ensureWorkspace(base);
  for (const name of ['а.txt', 'б.txt', 'в.txt']) {
    await writeFile(join(layout.docsDir, name), `Первое. Второе. Третье. ${name}`, 'utf8');
  }

  // Counted on the EMBEDDER and not on the calls to shouldStop, which
  // happen between batches as well as between files: the flag turns
  // true once one file's vectors exist, so that file is written and
  // the next one is not.
  let embeds = 0;
  const counting: Embedder = {
    dim: 4,
    async embed(texts: string[]): Promise<Float32Array[]> {
      embeds += 1;
      return texts.map(() => Float32Array.from([1, 0, 0, 0]));
    },
  };
  const first = await runIndex(layout, counting, { shouldStop: () => embeds >= 2 });
  expect(first.interrupted).toBe(true);
  expect(first.warnings.some((w) => w.includes('interrupted'))).toBe(true);

  // 🔴 THE SUMMARY COUNTS WHAT WAS RECORDED, not what was planned.
  // `added` is the diff's figure — the work the run set out to do —
  // and printing it after a stop reads as a lie ("new 3" with one
  // file in the index). The line a person actually sees is this one.
  expect(first.summary).toBe('interrupted: 1 of 3 files processed');

  // 🔴 AND THE REGISTRY HOLDS EXACTLY WHAT THE DATABASE DOES. A file
  // the run never reached must be absent from it, or the next
  // --index skips a document that was never indexed.
  const registry = (await loadKnowledgeBase(layout.registryFile)).filesProcessed;
  expect(Object.keys(registry)).toHaveLength(1);

  // And the next run finishes the job rather than starting over.
  const second = await runIndex(layout, counting);
  expect(second.interrupted).toBeFalsy();
  expect(second.added).toBe(2);
  expect(second.same).toBe(1);

  await rm(base, { recursive: true, force: true });
});

/** A stub that crashes on nothing — the shape of an ordinary run. */
const plainEmbedder = (dim = 4): Embedder => ({
  dim,
  async embed(texts: string[]): Promise<Float32Array[]> {
    return texts.map(() => Float32Array.from(Array.from({ length: dim }, (_, i) => (i === 0 ? 1 : 0))));
  },
});

test('🔴 a registry ahead of the database is corrected, not believed', async () => {
  // The registry and the index are two separate files, and only one of
  // them can go missing: a workspace copied without the sqlite, a
  // database removed by hand or by somebody else's test run. The
  // registry then claimed every file was processed while the database
  // held nothing — and the two commands pointed at each other:
  // `--index` said "everything is up to date: 3 files" and `--search`
  // said "the index is empty — run --index first". Observed on a real
  // base of 1333 files, and reproduced in four commands.
  const base = tmp();
  const { layout } = await ensureWorkspace(base);
  await writeFile(join(layout.docsDir, 'первый.txt'), 'Франшиза триста евро. Выплата.', 'utf8');
  await writeFile(join(layout.docsDir, 'второй.txt'), 'Ревью требует двух аппрувов.', 'utf8');

  expect((await runIndex(layout, plainEmbedder())).added).toBe(2);

  // The database goes; the registry stays, as it would on disk.
  for (const f of [layout.dbFile, `${layout.dbFile}-wal`, `${layout.dbFile}-shm`]) {
    await rm(f, { force: true });
  }
  expect(Object.keys((await loadKnowledgeBase(layout.registryFile)).filesProcessed)).toHaveLength(2);

  const again = await runIndex(layout, plainEmbedder());
  expect(again.added).toBe(2);          // not "everything is up to date"
  expect(again.same).toBe(0);
  expect(again.chunksAdded).toBeGreaterThan(0);
  expect(again.warnings.some((w) => w.includes('database'))).toBe(true);

  await rm(base, { recursive: true, force: true });
});

test('🔴 changing the model REBUILDS, where it only said so', async () => {
  // `store.clear()` runs before the registry is read, so the run that
  // announced "the model changed, the index was rebuilt from scratch"
  // then diffed against a registry listing every file, found nothing
  // to do and left the index empty — with a warning saying the
  // opposite. The same divergence as above, reachable with no outside
  // interference at all.
  const base = tmp();
  const { layout } = await ensureWorkspace(base);
  await writeFile(join(layout.docsDir, 'документ.txt'), 'Франшиза триста евро.', 'utf8');
  expect((await runIndex(layout, plainEmbedder(4))).added).toBe(1);

  const bigger = await runIndex(layout, plainEmbedder(8));
  expect(bigger.warnings.some((w) => w.includes('the model changed'))).toBe(true);
  expect(bigger.added).toBe(1);
  expect(bigger.chunksAdded).toBeGreaterThan(0);

  await rm(base, { recursive: true, force: true });
});

test('🔴 a file that yields nothing is not re-extracted on every run', async () => {
  // The reconciliation above trusts the database for what has been
  // processed — and this branch deliberately remembered a file in the
  // REGISTRY ONLY, because transcribing it again costs ffmpeg or
  // tesseract per run. Reconciled against a table that never held it,
  // every run would have skipped it again, warned again, and paid the
  // extraction again. Found by an independent review pass, confirmed
  // here: the fix is that "processed" is recorded in one place.
  const base = tmp();
  const { layout } = await ensureWorkspace(base);
  await writeFile(join(layout.docsDir, 'запись.mp3'), 'not really audio', 'utf8');
  await writeFile(join(layout.docsDir, 'текст.txt'), 'Франшиза триста евро.', 'utf8');

  // `media: 'skip'` is the default: the recording is remembered and
  // yields nothing to index.
  const first = await runIndex(layout, plainEmbedder());
  expect(first.added).toBe(2);
  expect(Object.keys((await loadKnowledgeBase(layout.registryFile)).filesProcessed))
    .toContain('запись.mp3');

  const second = await runIndex(layout, plainEmbedder());
  expect(second.added).toBe(0);          // nothing is extracted a second time
  expect(second.same).toBe(2);
  expect(second.warnings.some((w) => w.includes('registry claimed'))).toBe(false);

  await rm(base, { recursive: true, force: true });
});
