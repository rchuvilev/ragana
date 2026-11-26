// Indexing resilience: one failing file must not cost all the work.

import { test, expect } from 'bun:test';
import { rm, writeFile } from 'node:fs/promises';
import {
  ensureWorkspace, loadKnowledgeBase, saveKnowledgeBase,
} from '../src/workspace.ts';
import { runIndex } from '../src/indexer.ts';
import { join } from 'node:path';
import type { Embedder } from '../src/types.ts';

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
  expect(second.same).toBeGreaterThanOrEqual(2);  // the good one + README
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
