import { test, expect } from 'bun:test';
import { rm, mkdir, writeFile, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import {
  layoutOf, ensureWorkspace, loadKnowledgeBase, saveKnowledgeBase,
  diffRegistry, describeDiff, hasWork, searchFileName,
  writeSearchLog, scanDocs, hashFile, addLink, listLinks,
  applyExclusions, DEFAULT_KB,
} from '../src/workspace.ts';
import { parseArgs } from '../src/main.ts';
import { transcriptPath } from '../src/extract.ts';
import { missingAssets, assetStatus } from '../src/setup.ts';

const tmp = () => `/tmp/ragana-ws-${Math.random().toString(36).slice(2)}`;

test('раскладка строится рядом с указанным каталогом', () => {
  const l = layoutOf('/opt/app');
  expect(l.root).toBe('/opt/app/ragana');
  expect(l.dbFile).toBe('/opt/app/ragana/ragana-db.sqlite');
  expect(l.docsDir).toBe('/opt/app/ragana/knowledgebase');
  expect(l.registryFile).toBe('/opt/app/ragana/knowledgebase.json');
  expect(l.searchesDir).toBe('/opt/app/ragana/searches');
});

test('🟢 первый запуск создаёт всё необходимое', async () => {
  const base = tmp();
  const { layout, created } = await ensureWorkspace(base);
  expect(created).toBe(true);
  expect(await Bun.file(layout.registryFile).exists()).toBe(true);
  // подсказка внутри папки — пользователь откроет её через --open
  expect(await Bun.file(join(layout.docsDir, 'ПРОЧТИ-МЕНЯ.md')).exists()).toBe(true);
  // Файл создаётся С ПРАВИЛАМИ по умолчанию, а не пустым {}: иначе о
  // существовании правил можно узнать только из документации.
  expect(await loadKnowledgeBase(layout.registryFile)).toEqual({
    excludeFileRegex: '',
    excludeFileMoreXMb: 1.5,
    filesProcessed: {},
  });
  await rm(base, { recursive: true, force: true });
});

test('повторный запуск ничего не перезаписывает', async () => {
  const base = tmp();
  const { layout } = await ensureWorkspace(base);
  await saveKnowledgeBase(layout.registryFile, {
    ...DEFAULT_KB, filesProcessed: { 'a.txt': 'HASH' },
  });

  const again = await ensureWorkspace(base);
  expect(again.created).toBe(false);
  // реестр обязан уцелеть, иначе каждый запуск = полная переиндексация
  expect((await loadKnowledgeBase(layout.registryFile)).filesProcessed)
    .toEqual({ 'a.txt': 'HASH' });
  await rm(base, { recursive: true, force: true });
});

test('повреждённый реестр читается как пустой, а не падает', async () => {
  const base = tmp();
  const { layout } = await ensureWorkspace(base);
  await writeFile(layout.registryFile, '{это не json', 'utf8');
  // Пустой реестр = полная переиндексация: медленно, но корректно.
  // Файл создаётся С ПРАВИЛАМИ по умолчанию, а не пустым {}: иначе о
  // существовании правил можно узнать только из документации.
  expect(await loadKnowledgeBase(layout.registryFile)).toEqual({
    excludeFileRegex: '',
    excludeFileMoreXMb: 1.5,
    filesProcessed: {},
  });
  await rm(base, { recursive: true, force: true });
});

test('реестр сохраняется отсортированным', async () => {
  const base = tmp();
  const { layout } = await ensureWorkspace(base);
  await saveKnowledgeBase(layout.registryFile, {
    ...DEFAULT_KB, filesProcessed: { 'b': '2', 'a': '1', 'c': '3' },
  });
  const raw = await Bun.file(layout.registryFile).text();
  // Отсортированный ключами файл даёт осмысленный diff в git
  expect(Object.keys(JSON.parse(raw).filesProcessed)).toEqual(['a', 'b', 'c']);
  await rm(base, { recursive: true, force: true });
});

test('🔴 diff реестра: новый, изменённый, удалённый, неизменный', () => {
  const current = new Map([
    ['keep.txt', 'H1'],
    ['edit.txt', 'H2new'],
    ['fresh.txt', 'H3'],
  ]);
  const registry = {
    'keep.txt': 'H1',
    'edit.txt': 'H2old',
    'gone.txt': 'H4',
  };
  const d = diffRegistry(current, registry);
  expect(d.same).toEqual(['keep.txt']);
  expect(d.changed).toEqual(['edit.txt']);
  expect(d.added).toEqual(['fresh.txt']);
  expect(d.removed).toEqual(['gone.txt']);
  expect(hasWork(d)).toBe(true);
  expect(describeDiff(d)).toMatch(/новых 1.*изменённых 1.*удалённых 1/);
});

test('diff без изменений — работы нет', () => {
  const d = diffRegistry(new Map([['a', 'H']]), { a: 'H' });
  expect(hasWork(d)).toBe(false);
  expect(describeDiff(d)).toMatch(/всё актуально: 1/);
});

test('🔴 расшифровки НЕ попадают в реестр как документы', async () => {
  // Иначе правка оригинала порождала бы два «изменённых файла», и
  // расшифровка индексировалась бы дважды — сама по себе и как
  // производная.
  const base = tmp();
  const { layout } = await ensureWorkspace(base);
  await writeFile(join(layout.docsDir, 'doc.pdf'), 'fake pdf', 'utf8');
  await writeFile(join(layout.docsDir, 'doc.pdf.md'), '## [с. 1]\n\nтекст', 'utf8');
  await writeFile(join(layout.docsDir, 'заметка.md'), 'обычный markdown', 'utf8');

  const files = await scanDocs(layout.docsDir);
  const names = files.map((f) => f.rel).sort();
  expect(names).toContain('doc.pdf');
  expect(names).toContain('заметка.md');
  expect(names).not.toContain('doc.pdf.md');
  await rm(base, { recursive: true, force: true });
});

test('обход заходит во вложенные папки', async () => {
  const base = tmp();
  const { layout } = await ensureWorkspace(base);
  await mkdir(join(layout.docsDir, 'а/б'), { recursive: true });
  await writeFile(join(layout.docsDir, 'а/б/глубоко.txt'), 'текст', 'utf8');
  const files = await scanDocs(layout.docsDir);
  expect(files.map((f) => f.rel)).toContain('а/б/глубоко.txt');
  await rm(base, { recursive: true, force: true });
});

test('хэш меняется вместе с содержимым', async () => {
  const f = `/tmp/ragana-hash-${Date.now()}.txt`;
  await writeFile(f, 'первая версия', 'utf8');
  const h1 = await hashFile(f);
  await writeFile(f, 'вторая версия', 'utf8');
  const h2 = await hashFile(f);
  expect(h1).not.toBe(h2);
  expect(h1).toMatch(/^[0-9a-f]{64}$/);
  await rm(f, { force: true });
});

test('имя файла истории — формат из требований', () => {
  const name = searchFileName(new Date(2026, 10, 25, 14, 5, 3, 42));
  expect(name).toBe('2026-11-25---14-05-03---042.json');
  // лексическая сортировка обязана совпадать с хронологической
  const later = searchFileName(new Date(2026, 10, 25, 14, 5, 3, 43));
  expect(later > name).toBe(true);
});

test('🟢 история поиска пишется в формате {промпт: {путь: результат}}', async () => {
  const base = tmp();
  const { layout } = await ensureWorkspace(base);
  const file = await writeSearchLog(layout.searchesDir, 'какая франшиза', [
    { path: 'полис.txt (с. 1)', text: 'Франшиза 300 евро' },
    { path: 'правила.pdf (с. 7)', text: 'Условия выплаты' },
  ]);
  const data = JSON.parse(await Bun.file(file).text());
  expect(Object.keys(data)).toEqual(['какая франшиза']);
  expect(data['какая франшиза']['полис.txt (с. 1)']).toBe('Франшиза 300 евро');
  await rm(base, { recursive: true, force: true });
});

test('несколько фрагментов одного файла склеиваются, а не теряются', async () => {
  const base = tmp();
  const { layout } = await ensureWorkspace(base);
  const file = await writeSearchLog(layout.searchesDir, 'вопрос', [
    { path: 'a.txt', text: 'первый' },
    { path: 'a.txt', text: 'второй' },
  ]);
  const data = JSON.parse(await Bun.file(file).text());
  expect(data['вопрос']['a.txt']).toContain('первый');
  expect(data['вопрос']['a.txt']).toContain('второй');
  await rm(base, { recursive: true, force: true });
});

// ---------- разбор аргументов ----------

test('без аргументов — режим gui', () => {
  expect(parseArgs([]).action).toBe('gui');
});

test('🔴 из нескольких флагов-действий работает ТОЛЬКО ПЕРВЫЙ', () => {
  expect(parseArgs(['--index', '--search', 'x']).action).toBe('index');
  expect(parseArgs(['--search', 'x', '--index']).action).toBe('search');
  expect(parseArgs(['--open', '--gui']).action).toBe('open');
});

test('промпт собирается из слов после --search', () => {
  expect(parseArgs(['--search', 'какая', 'франшиза']).prompt).toBe('какая франшиза');
  expect(parseArgs(['--search', 'в кавычках целиком']).prompt).toBe('в кавычках целиком');
});

test('🔴 модификаторы НЕ считаются действием', () => {
  // иначе `--search "..." --json` не смог бы отдать машиночитаемый вывод,
  // а это основной сценарий в пайплайне
  const p = parseArgs(['--search', 'вопрос', '--json', '--k', '3']);
  expect(p.action).toBe('search');
  expect(p.prompt).toBe('вопрос');
  expect(p.flags.json).toBe(true);
  expect(p.flags.k).toBe('3');
});

test('промпт без флага тоже работает', () => {
  const p = parseArgs(['просто', 'вопрос']);
  expect(p.action).toBe('search');
  expect(p.prompt).toBe('просто вопрос');
});

test('--media и --no-expand разбираются как переключатели', () => {
  const p = parseArgs(['--index', '--media', '--lang', 'rus+deu']);
  expect(p.flags.media).toBe(true);
  expect(p.flags.lang).toBe('rus+deu');
});

test('🔴 ОПЕЧАТКА во флаге отвергается, а не уходит в gui', () => {
  // `--serch "вопрос"` раньше молча становился режимом gui и ждал ввода
  // с клавиатуры — выглядело как зависание и подвесило сборку, а затем
  // и всю песочницу. Неизвестный флаг обязан быть виден.
  const p = parseArgs(['--serch', 'вопрос']);
  expect(p.unknown).toEqual(['--serch']);

  // позитивный контроль: правильный флаг НЕ попадает в unknown
  expect(parseArgs(['--search', 'вопрос']).unknown).toEqual([]);
  expect(parseArgs(['--index', '--json']).unknown).toEqual([]);
  expect(parseArgs(['--index', '--lang', 'rus']).unknown).toEqual([]);
});

test('--add берёт РОВНО один аргумент', () => {
  const p = parseArgs(['--add', '/tmp/док']);
  expect(p.action).toBe('add');
  expect(p.prompt).toBe('/tmp/док');

  // Два пути подряд не склеиваются в один несуществующий, как это
  // делает --search со словами промпта
  expect(parseArgs(['--add', '/tmp/a', '/tmp/b']).prompt).toBe('/tmp/a');
  expect(parseArgs(['--add', '/tmp/док', '--json']).flags.json).toBe(true);
});

// ---------- ссылки на внешние папки и файлы ----------

test('🟢 --add создаёт ссылку, и обход ИДЁТ по ней', async () => {
  const base = tmp();
  const { layout } = await ensureWorkspace(base);
  const outside = `${base}-внешняя`;
  await mkdir(join(outside, 'вложенная'), { recursive: true });
  await writeFile(join(outside, 'а.txt'), 'текст про франшизу', 'utf8');
  await writeFile(join(outside, 'вложенная', 'б.txt'), 'ещё текст', 'utf8');

  const link = await addLink(layout.docsDir, outside);
  expect(link.isDir).toBe(true);
  expect(link.already).toBe(false);

  // 🔴 Главное: без обхода по симлинкам ссылка была бы бесполезна —
  // scanDocs не видел её содержимого вовсе (dirent у ссылки не является
  // ни файлом, ни папкой).
  const found = (await scanDocs(layout.docsDir)).map((f) => f.rel);
  expect(found).toContain(`${link.name}/а.txt`);
  expect(found).toContain(`${link.name}/вложенная/б.txt`);

  await rm(base, { recursive: true, force: true });
  await rm(outside, { recursive: true, force: true });
});

test('ссылка на ОДИН файл тоже индексируется', async () => {
  const base = tmp();
  const { layout } = await ensureWorkspace(base);
  const outside = `${base}-внешняя`;
  await mkdir(outside, { recursive: true });
  const file = join(outside, 'договор.txt');
  await writeFile(file, 'франшиза 300 евро', 'utf8');

  const link = await addLink(layout.docsDir, file);
  expect(link.isDir).toBe(false);
  expect(link.name).toBe('договор.txt');

  const found = await scanDocs(layout.docsDir);
  const added = found.find((f) => f.rel === 'договор.txt');
  expect(added).toBeDefined();
  // Размер приходит с настоящего файла, а не со ссылки
  expect(added!.size).toBe(Buffer.byteLength('франшиза 300 евро'));

  await rm(base, { recursive: true, force: true });
  await rm(outside, { recursive: true, force: true });
});

test('повторное добавление того же пути безвредно', async () => {
  const base = tmp();
  const { layout } = await ensureWorkspace(base);
  const outside = `${base}-внешняя`;
  await mkdir(outside, { recursive: true });

  expect((await addLink(layout.docsDir, outside)).already).toBe(false);
  expect((await addLink(layout.docsDir, outside)).already).toBe(true);

  await rm(base, { recursive: true, force: true });
  await rm(outside, { recursive: true, force: true });
});

test('🔴 ЦИКЛ по ссылкам не вешает обход', async () => {
  const base = tmp();
  const { layout } = await ensureWorkspace(base);
  const outside = `${base}-внешняя`;
  await mkdir(outside, { recursive: true });
  await writeFile(join(outside, 'а.txt'), 'текст', 'utf8');
  // ссылка на саму себя внутри себя: видимые пути бесконечны
  await symlink(outside, join(outside, 'сама-на-себя'), 'junction');

  await addLink(layout.docsDir, outside);
  const found = await scanDocs(layout.docsDir);
  // Файл виден один раз, а не бесконечно вглубь
  expect(found.filter((f) => f.rel.endsWith('а.txt')).length).toBe(1);

  await rm(base, { recursive: true, force: true });
  await rm(outside, { recursive: true, force: true });
});

test('🔴 цель ВНУТРИ папки документов отвергается', async () => {
  const base = tmp();
  const { layout } = await ensureWorkspace(base);
  const inside = join(layout.docsDir, 'своя');
  await mkdir(inside, { recursive: true });

  // Иначе документ попал бы в индекс дважды, под двумя путями
  expect(addLink(layout.docsDir, inside)).rejects.toThrow(/внутри папки документов/);
  expect(addLink(layout.docsDir, layout.docsDir)).rejects.toThrow(/внутри папки документов/);

  await rm(base, { recursive: true, force: true });
});

test('занятое имя и несуществующий путь сообщают причину', async () => {
  const base = tmp();
  const { layout } = await ensureWorkspace(base);
  const outside = `${base}-внешняя`;
  await mkdir(join(outside, 'одинаково'), { recursive: true });
  await mkdir(join(layout.docsDir, 'одинаково'), { recursive: true });

  expect(addLink(layout.docsDir, join(outside, 'одинаково')))
    .rejects.toThrow(/имя занято/);
  expect(addLink(layout.docsDir, `${base}/такого-нет`))
    .rejects.toThrow(/нет такого пути/);

  await rm(base, { recursive: true, force: true });
  await rm(outside, { recursive: true, force: true });
});

test('🔴 расшифровки: внутрь папки по ссылке, рядом со ссылкой на файл', async () => {
  const base = tmp();
  const { layout } = await ensureWorkspace(base);
  const outside = `${base}-внешняя`;
  await mkdir(join(outside, 'архив'), { recursive: true });
  await writeFile(join(outside, 'архив', 'скан.pdf'), '%PDF-1.4 ...', 'utf8');
  await writeFile(join(outside, 'одиночный.pdf'), '%PDF-1.4 ...', 'utf8');

  const dirLink = await addLink(layout.docsDir, join(outside, 'архив'));
  const fileLink = await addLink(layout.docsDir, join(outside, 'одиночный.pdf'));

  const byRel = new Map((await scanDocs(layout.docsDir)).map((f) => [f.rel, f]));

  // Индексатор пишет расшифровку по transcriptPath(file.abs) — повторяем
  // ровно этот путь и смотрим, где файл оказался НА САМОМ ДЕЛЕ.
  await writeFile(transcriptPath(byRel.get(`${dirLink.name}/скан.pdf`)!.abs), 'мд', 'utf8');
  await writeFile(transcriptPath(byRel.get(fileLink.name)!.abs), 'мд', 'utf8');

  // папка: рядом с оригиналом, в настоящем каталоге пользователя
  expect(await Bun.file(join(outside, 'архив', 'скан.pdf.md')).exists()).toBe(true);
  // файл: рядом со ссылкой, чужой каталог не засоряется
  expect(await Bun.file(join(layout.docsDir, 'одиночный.pdf.md')).exists()).toBe(true);
  expect(await Bun.file(join(outside, 'одиночный.pdf.md')).exists()).toBe(false);

  await rm(base, { recursive: true, force: true });
  await rm(outside, { recursive: true, force: true });
});

// ---------- подготовка окружения ----------

test('🔴 неподготовленное дерево видно по меткам', async () => {
  // Без этой проверки первая же команда падала сообщением
  // «Cannot find module ...onnx from src/assets.ts» — про модуль, хотя
  // причина в том, что не выполнен npm run setup.
  const empty = tmp();
  await mkdir(empty, { recursive: true });
  const missing = await missingAssets(empty);
  expect(missing.some((m) => m.startsWith('models/'))).toBe(true);
  expect(missing).toContain('vendor/ort-common.mjs');
  expect(missing).toContain('node_modules/@huggingface/transformers/package.json');
  await rm(empty, { recursive: true, force: true });
});

// ---------- правила отбора в knowledgebase.json ----------

test('🔴 СТАРЫЙ плоский формат читается как filesProcessed', async () => {
  const base = tmp();
  const { layout } = await ensureWorkspace(base);
  // Так файл выглядел до появления правил. Потеря его содержимого
  // означала бы для существующих баз полную переиндексацию на ровном месте.
  await writeFile(
    layout.registryFile,
    JSON.stringify({ 'договор.pdf': 'HASH1', 'полис.txt': 'HASH2' }),
    'utf8',
  );
  const kb = await loadKnowledgeBase(layout.registryFile);
  expect(kb.filesProcessed).toEqual({ 'договор.pdf': 'HASH1', 'полис.txt': 'HASH2' });
  expect(kb.excludeFileRegex).toBe('');
  expect(kb.excludeFileMoreXMb).toBe(1.5);
  await rm(base, { recursive: true, force: true });
});

test('мусор в полях правил подменяется значениями по умолчанию', async () => {
  const base = tmp();
  const { layout } = await ensureWorkspace(base);
  await writeFile(layout.registryFile, JSON.stringify({
    excludeFileRegex: 42, excludeFileMoreXMb: -1, filesProcessed: { 'a.txt': 'H' },
  }), 'utf8');
  const kb = await loadKnowledgeBase(layout.registryFile);
  expect(kb.excludeFileRegex).toBe('');
  expect(kb.excludeFileMoreXMb).toBe(1.5);
  expect(kb.filesProcessed).toEqual({ 'a.txt': 'H' });
  await rm(base, { recursive: true, force: true });
});

test('отсев: регэксп по пути, предел размера, ноль = без предела', () => {
  const f = (rel: string, size: number) => ({ rel, abs: `/x/${rel}`, size, mtime: 0 });
  const files = [
    f('договор.txt', 1000),
    f('стили/main.css', 1000),
    f('выгрузка.txt', 6 * 1024 * 1024),
  ];

  const byRegex = applyExclusions(files, { ...DEFAULT_KB, excludeFileRegex: '\\.css$' });
  expect(byRegex.keep.map((x) => x.rel)).toEqual(['договор.txt']);
  expect(byRegex.skipped.map((x) => x.rel)).toEqual(['стили/main.css', 'выгрузка.txt']);

  const noLimit = applyExclusions(files, { ...DEFAULT_KB, excludeFileMoreXMb: 0 });
  expect(noLimit.keep.length).toBe(3);

  // негодный регэксп = правило не применяется, но о нём сообщают
  const broken = applyExclusions(files, { ...DEFAULT_KB, excludeFileRegex: '([' });
  expect(broken.problem).toMatch(/excludeFileRegex/);
  expect(broken.keep.map((x) => x.rel)).toContain('договор.txt');
});

test('🟢 --status видит ссылки и отличает оборванные', async () => {
  const base = tmp();
  const { layout } = await ensureWorkspace(base);
  const outside = `${base}-внешняя`;
  await mkdir(join(outside, 'живая'), { recursive: true });
  await addLink(layout.docsDir, join(outside, 'живая'));
  // ссылка на то, чего нет: цель удалили после добавления
  await symlink(`${outside}/пропавшая`, join(layout.docsDir, 'пропавшая'), 'junction');

  const links = await listLinks(layout.docsDir);
  expect(links.map((l) => l.name)).toEqual(['живая', 'пропавшая']);
  expect(links[0]!.target).toBe(join(outside, 'живая'));
  expect(links[0]!.broken).toBe(false);
  // Оборванная ссылка молча выпадает из индексации — её надо видеть
  expect(links[1]!.broken).toBe(true);

  // обычные файлы ссылками не считаются
  expect(links.some((l) => l.name === 'ПРОЧТИ-МЕНЯ.md')).toBe(false);

  await rm(base, { recursive: true, force: true });
  await rm(outside, { recursive: true, force: true });
});

test('🔴 модели и рантайм показываются наравне с программами', async () => {
  // Раньше их состояние жило только внутри ensureAssets и в отчёт не
  // попадало: человек видел список программ и считал, что это всё.
  const empty = tmp();
  await mkdir(empty, { recursive: true });
  const absent = await assetStatus(empty);
  expect(absent.map((a) => a.name)).toContain('multilingual-e5-small');
  expect(absent.map((a) => a.name)).toContain('florence-2-base');
  expect(absent.every((a) => !a.ok && a.where === 'нет')).toBe(true);

  // Один список на проверку и на показ: метки берутся оттуда же
  const missing = await missingAssets(empty);
  expect(missing.length).toBe(absent.length);

  await rm(empty, { recursive: true, force: true });
});
