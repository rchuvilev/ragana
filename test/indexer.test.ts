// Устойчивость индексации: один сбойный файл не должен стоить всей работы.

import { test, expect } from 'bun:test';
import { rm, writeFile } from 'node:fs/promises';
import {
  ensureWorkspace, loadKnowledgeBase, saveKnowledgeBase,
} from '../src/workspace.ts';
import { runIndex } from '../src/indexer.ts';
import { join } from 'node:path';
import type { Embedder } from '../src/types.ts';

const tmp = () => `/tmp/ragana-idx-${Math.random().toString(36).slice(2)}`;

/** Эмбеддер-заглушка: падает ровно на том тексте, который помечен. */
function stubEmbedder(poison: string): Embedder {
  return {
    dim: 4,
    async embed(texts: string[]): Promise<Float32Array[]> {
      if (texts.some((t) => t.includes(poison))) {
        // Воспроизводим настоящее падение: на styles.txt в 3.7 МБ
        // токенизатор отдавал ровно это.
        throw new RangeError('Maximum call stack size exceeded.');
      }
      return texts.map(() => Float32Array.from([1, 0, 0, 0]));
    },
  };
}

test('🔴 падение на одном файле не теряет уже обработанные', async () => {
  const base = tmp();
  const { layout } = await ensureWorkspace(base);
  const doc = (name: string, body: string) =>
    writeFile(join(layout.docsDir, name), body, 'utf8');

  await doc('а-первый.txt', 'Франшиза составляет 300 евро. Выплата за десять дней.');
  await doc('б-сбойный.txt', 'Тут лежит ОТРАВА. И ещё одно предложение рядом.');
  await doc('в-третий.txt', 'Сервисный центр работает по будням. С девяти до шести.');

  const report = await runIndex(layout, stubEmbedder('ОТРАВА'));

  // 1. Индексация ДОШЛА ДО КОНЦА, а не упала на втором файле
  expect(report.warnings.some((w) => w.includes('б-сбойный.txt'))).toBe(true);
  expect(report.chunksAdded).toBeGreaterThan(0);

  // 2. Реестр на диске помнит обработанные и НЕ помнит сбойный —
  //    значит, повторный запуск возьмётся только за него
  const registry = (await loadKnowledgeBase(layout.registryFile)).filesProcessed;
  expect(Object.keys(registry)).toContain('а-первый.txt');
  expect(Object.keys(registry)).toContain('в-третий.txt');
  expect(Object.keys(registry)).not.toContain('б-сбойный.txt');

  await rm(base, { recursive: true, force: true });
});

test('🔴 повторный запуск берётся только за сбойный файл', async () => {
  const base = tmp();
  const { layout } = await ensureWorkspace(base);
  await writeFile(join(layout.docsDir, 'хороший.txt'), 'Первое. Второе. Третье.', 'utf8');
  await writeFile(join(layout.docsDir, 'плохой.txt'), 'Внутри ОТРАВА. И ещё.', 'utf8');

  await runIndex(layout, stubEmbedder('ОТРАВА'));
  // Второй проход с исправным эмбеддером: хороший файл уже в реестре
  const second = await runIndex(layout, stubEmbedder('НИЧЕГО'));

  expect(second.added + second.changed).toBe(1);
  expect(second.same).toBeGreaterThanOrEqual(2);  // хороший + ПРОЧТИ-МЕНЯ
  expect(second.warnings.length).toBe(0);

  await rm(base, { recursive: true, force: true });
});

test('🟢 правила из knowledgebase.json отсеивают файлы', async () => {
  const base = tmp();
  const { layout } = await ensureWorkspace(base);
  const doc = (name: string, body: string) =>
    writeFile(join(layout.docsDir, name), body, 'utf8');

  await doc('договор.txt', 'Франшиза 300 евро. Выплата десять дней. Третье.');
  await doc('стили.css', 'Какой-то стиль. Ещё строка. И третья.');
  // 2 МБ одной строкой — ровно тот случай, ради которого правило и нужно
  await doc('выгрузка.txt', 'x'.repeat(2 * 1024 * 1024));

  const kb = await loadKnowledgeBase(layout.registryFile);
  await saveKnowledgeBase(layout.registryFile, {
    ...kb, excludeFileRegex: '\\.css$', excludeFileMoreXMb: 1,
  });

  const report = await runIndex(layout, stubEmbedder('НИЧЕГО'));

  expect(report.skipped).toBe(2);
  // отсев ВИДЕН, а не молчалив
  expect(report.warnings.some((w) => w.includes('пропущено по правилам'))).toBe(true);

  const processed = Object.keys(
    (await loadKnowledgeBase(layout.registryFile)).filesProcessed,
  );
  expect(processed).toContain('договор.txt');
  expect(processed).not.toContain('стили.css');
  expect(processed).not.toContain('выгрузка.txt');

  await rm(base, { recursive: true, force: true });
});

test('🔴 правило, добавленное ПОСЛЕ индексации, убирает уже проиндексированное', async () => {
  const base = tmp();
  const { layout } = await ensureWorkspace(base);
  // Предложения длиннее 20 символов: более короткие фрагменты
  // индексатор отбрасывает, и удалять было бы нечего.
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

  // Отсеянный файл выглядит как исчезнувший, поэтому его фрагменты
  // уходят из базы обычным путём удаления — правило работает задним числом.
  const second = await runIndex(layout, stubEmbedder('НИЧЕГО'));
  expect(second.removed).toBe(1);
  expect(second.chunksRemoved).toBeGreaterThan(0);
  expect(Object.keys((await loadKnowledgeBase(layout.registryFile)).filesProcessed))
    .not.toContain('лишний.css');

  await rm(base, { recursive: true, force: true });
});

test('негодный регэксп не роняет индексацию, а сообщает о себе', async () => {
  const base = tmp();
  const { layout } = await ensureWorkspace(base);
  await writeFile(join(layout.docsDir, 'док.txt'), 'Первое. Второе. Третье.', 'utf8');
  const kb = await loadKnowledgeBase(layout.registryFile);
  await saveKnowledgeBase(layout.registryFile, { ...kb, excludeFileRegex: '([' });

  // Опечатка в одной строке файла не должна лишать человека индексации
  const report = await runIndex(layout, stubEmbedder('НИЧЕГО'));
  expect(report.warnings.some((w) => w.includes('excludeFileRegex'))).toBe(true);
  expect(report.skipped).toBe(0);
  expect(report.chunksAdded).toBeGreaterThan(0);

  await rm(base, { recursive: true, force: true });
});
