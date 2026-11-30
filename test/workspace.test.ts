import { test, expect } from 'bun:test';
import { rm, mkdir, writeFile, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import {
  layoutOf, ensureWorkspace, loadKnowledgeBase, saveKnowledgeBase,
  diffRegistry, describeDiff, hasWork, searchFileName,
  writeSearchLog, scanDocs, hashFile, addLink, listLinks,
  applyExclusions, DEFAULT_KB,
} from '../src/workspace.ts';
import { DEFAULT_PROJECT, listProjects } from '../src/projects.ts';
import { parseArgs } from '../src/main.ts';
import { transcriptPath } from '../src/extract.ts';
import { missingAssets, assetStatus, assetReady } from '../src/setup.ts';

const tmp = () => `/tmp/ragana-ws-${Math.random().toString(36).slice(2)}`;

test('the layout is built next to the given directory, inside the default project', () => {
  const l = layoutOf('/opt/app');
  expect(l.project).toBe(DEFAULT_PROJECT);
  expect(l.base).toBe('/opt/app');
  expect(l.raganaDir).toBe('/opt/app/ragana');
  expect(l.root).toBe('/opt/app/ragana/default');
  expect(l.dbFile).toBe('/opt/app/ragana/default/ragana-db.sqlite');
  expect(l.docsDir).toBe('/opt/app/ragana/default/knowledgebase');
  expect(l.registryFile).toBe('/opt/app/ragana/default/knowledgebase.json');
  expect(l.searchesDir).toBe('/opt/app/ragana/default/searches');
});

test('a named project gets its own directory, ragana/ stays shared', () => {
  const l = layoutOf('/opt/app', 'work');
  expect(l.project).toBe('work');
  expect(l.raganaDir).toBe('/opt/app/ragana');
  expect(l.root).toBe('/opt/app/ragana/work');
  expect(l.dbFile).toBe('/opt/app/ragana/work/ragana-db.sqlite');
});

test('ensureWorkspace creates the project directory', async () => {
  const base = tmp();
  const { layout, created } = await ensureWorkspace(base, 'work');
  expect(created).toBe(true);
  expect(layout.project).toBe('work');
  expect(await Bun.file(layout.registryFile).exists()).toBe(true);
  expect(layout.root.endsWith('/ragana/work')).toBe(true);
  // A second project in the same workspace is independent of the first
  const other = await ensureWorkspace(base, 'home');
  expect(other.created).toBe(true);
  expect(await listProjects(base)).toEqual(['home', 'work']);
  await rm(base, { recursive: true, force: true });
});

test('ensureWorkspace migrates a flat workspace on the way in', async () => {
  const base = tmp();
  await mkdir(join(base, 'ragana', 'knowledgebase'), { recursive: true });
  await writeFile(join(base, 'ragana', 'knowledgebase', 'old.txt'), 'старый документ', 'utf8');
  await writeFile(join(base, 'ragana', 'knowledgebase.json'), '{"filesProcessed":{}}', 'utf8');

  const { layout } = await ensureWorkspace(base);
  // 🔴 WITHOUT THE MIGRATION the old database would sit next to the new
  // project directory and the user would silently get an empty index.
  expect(await Bun.file(join(layout.docsDir, 'old.txt')).exists()).toBe(true);
  expect(await Bun.file(join(base, 'ragana', 'knowledgebase.json')).exists()).toBe(false);
  await rm(base, { recursive: true, force: true });
});

test('🟢 the first run creates everything needed', async () => {
  const base = tmp();
  const { layout, created } = await ensureWorkspace(base);
  expect(created).toBe(true);
  expect(await Bun.file(layout.registryFile).exists()).toBe(true);
  // a hint inside the folder — the user opens it through --open
  expect(await Bun.file(join(layout.docsDir, 'README.md')).exists()).toBe(true);
  // The file is created WITH THE DEFAULT RULES and not as an empty {}:
  // otherwise the rules could only be learnt from the documentation.
  expect(await loadKnowledgeBase(layout.registryFile)).toEqual({
    excludeFileRegex: '',
    excludeFileMoreXMb: 1.5,
    filesProcessed: {},
  });
  await rm(base, { recursive: true, force: true });
});

test('a repeat run overwrites nothing', async () => {
  const base = tmp();
  const { layout } = await ensureWorkspace(base);
  await saveKnowledgeBase(layout.registryFile, {
    ...DEFAULT_KB, filesProcessed: { 'a.txt': 'HASH' },
  });

  const again = await ensureWorkspace(base);
  expect(again.created).toBe(false);
  // the registry has to survive, otherwise every run is a full reindex
  expect((await loadKnowledgeBase(layout.registryFile)).filesProcessed)
    .toEqual({ 'a.txt': 'HASH' });
  await rm(base, { recursive: true, force: true });
});

test('a corrupted registry reads as empty instead of crashing', async () => {
  const base = tmp();
  const { layout } = await ensureWorkspace(base);
  await writeFile(layout.registryFile, '{this is not json', 'utf8');
  // An empty registry means a full reindex: slow but correct.
  // The rules keep their defaults: a corrupted file must not silently
  // turn off the filtering.
  expect(await loadKnowledgeBase(layout.registryFile)).toEqual({
    excludeFileRegex: '',
    excludeFileMoreXMb: 1.5,
    filesProcessed: {},
  });
  await rm(base, { recursive: true, force: true });
});

test('the registry is saved sorted', async () => {
  const base = tmp();
  const { layout } = await ensureWorkspace(base);
  await saveKnowledgeBase(layout.registryFile, {
    ...DEFAULT_KB, filesProcessed: { 'b': '2', 'a': '1', 'c': '3' },
  });
  const raw = await Bun.file(layout.registryFile).text();
  // A file sorted by key gives a meaningful diff in git
  expect(Object.keys(JSON.parse(raw).filesProcessed)).toEqual(['a', 'b', 'c']);
  await rm(base, { recursive: true, force: true });
});

test('🔴 registry diff: new, changed, removed, unchanged', () => {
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
  expect(describeDiff(d)).toMatch(/new 1.*changed 1.*removed 1/);
});

test('a diff with no changes means no work', () => {
  const d = diffRegistry(new Map([['a', 'H']]), { a: 'H' });
  expect(hasWork(d)).toBe(false);
  expect(describeDiff(d)).toMatch(/everything is up to date: 1/);
});

test('🔴 transcripts do NOT enter the registry as documents', async () => {
  // Otherwise editing an original would produce two "changed files",
  // and the transcript would be indexed twice — on its own and as a
  // derivative.
  const base = tmp();
  const { layout } = await ensureWorkspace(base);
  await writeFile(join(layout.docsDir, 'doc.pdf'), 'fake pdf', 'utf8');
  await writeFile(join(layout.docsDir, 'doc.pdf.md'), '## [p. 1]\n\ntext', 'utf8');
  await writeFile(join(layout.docsDir, 'заметка.md'), 'ordinary markdown', 'utf8');

  const files = await scanDocs(layout.docsDir);
  const names = files.map((f) => f.rel).sort();
  expect(names).toContain('doc.pdf');
  expect(names).toContain('заметка.md');
  expect(names).not.toContain('doc.pdf.md');
  await rm(base, { recursive: true, force: true });
});

test('the walk descends into nested folders', async () => {
  const base = tmp();
  const { layout } = await ensureWorkspace(base);
  await mkdir(join(layout.docsDir, 'а/б'), { recursive: true });
  await writeFile(join(layout.docsDir, 'а/б/глубоко.txt'), 'текст', 'utf8');
  const files = await scanDocs(layout.docsDir);
  expect(files.map((f) => f.rel)).toContain('а/б/глубоко.txt');
  await rm(base, { recursive: true, force: true });
});

test('the hash changes together with the content', async () => {
  const f = `/tmp/ragana-hash-${Date.now()}.txt`;
  await writeFile(f, 'first version', 'utf8');
  const h1 = await hashFile(f);
  await writeFile(f, 'second version', 'utf8');
  const h2 = await hashFile(f);
  expect(h1).not.toBe(h2);
  expect(h1).toMatch(/^[0-9a-f]{64}$/);
  await rm(f, { force: true });
});

test('the history file name follows the required format', () => {
  const name = searchFileName(new Date(2026, 10, 25, 14, 5, 3, 42));
  expect(name).toBe('2026-11-25---14-05-03---042.json');
  // lexicographic sorting has to match chronological order
  const later = searchFileName(new Date(2026, 10, 25, 14, 5, 3, 43));
  expect(later > name).toBe(true);
});

test('🟢 the search history is written as {prompt: {path: result}}', async () => {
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

test('several chunks of one file are joined instead of being lost', async () => {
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

// ---------- argument parsing ----------

test('with no arguments the mode is gui', () => {
  expect(parseArgs([]).action).toBe('gui');
});

test('🔴 of several action flags ONLY THE FIRST one works', () => {
  expect(parseArgs(['--index', '--search', 'x']).action).toBe('index');
  expect(parseArgs(['--search', 'x', '--index']).action).toBe('search');
  expect(parseArgs(['--open', '--gui']).action).toBe('open');
});

test('the prompt is assembled from the words after --search', () => {
  expect(parseArgs(['--search', 'какая', 'франшиза']).prompt).toBe('какая франшиза');
  expect(parseArgs(['--search', 'в кавычках целиком']).prompt).toBe('в кавычках целиком');
});

test('🔴 modifiers do NOT count as an action', () => {
  // otherwise `--search "..." --json` could not produce machine-readable
  // output, and that is the main pipeline scenario
  const p = parseArgs(['--search', 'вопрос', '--json', '--k', '3']);
  expect(p.action).toBe('search');
  expect(p.prompt).toBe('вопрос');
  expect(p.flags.json).toBe(true);
  expect(p.flags.k).toBe('3');
});

test('a prompt with no flag works too', () => {
  const p = parseArgs(['просто', 'вопрос']);
  expect(p.action).toBe('search');
  expect(p.prompt).toBe('просто вопрос');
});

test('--media and --no-expand parse as switches', () => {
  const p = parseArgs(['--index', '--media', '--lang', 'rus+deu']);
  expect(p.flags.media).toBe(true);
  expect(p.flags.lang).toBe('rus+deu');
});

test('🔴 A TYPO in a flag is rejected instead of falling through to gui', () => {
  // `--serch "question"` used to silently become gui mode and wait for
  // keyboard input — it looked like a hang, and it hung the build and
  // then the whole sandbox. An unknown flag has to be visible.
  const p = parseArgs(['--serch', 'вопрос']);
  expect(p.unknown).toEqual(['--serch']);

  // positive control: a correct flag does NOT land in unknown
  expect(parseArgs(['--search', 'вопрос']).unknown).toEqual([]);
  expect(parseArgs(['--index', '--json']).unknown).toEqual([]);
  expect(parseArgs(['--index', '--lang', 'rus']).unknown).toEqual([]);
});

test('--add takes EXACTLY one argument', () => {
  const p = parseArgs(['--add', '/tmp/док']);
  expect(p.action).toBe('add');
  expect(p.prompt).toBe('/tmp/док');

  // Two paths in a row are not glued into one that does not exist,
  // the way --search does with the words of a prompt
  expect(parseArgs(['--add', '/tmp/a', '/tmp/b']).prompt).toBe('/tmp/a');
  expect(parseArgs(['--add', '/tmp/док', '--json']).flags.json).toBe(true);
});

// ---------- links to outside folders and files ----------

test('🟢 --add creates a link, and the walk FOLLOWS it', async () => {
  const base = tmp();
  const { layout } = await ensureWorkspace(base);
  const outside = `${base}-внешняя`;
  await mkdir(join(outside, 'вложенная'), { recursive: true });
  await writeFile(join(outside, 'а.txt'), 'текст про франшизу', 'utf8');
  await writeFile(join(outside, 'вложенная', 'б.txt'), 'ещё текст', 'utf8');

  const link = await addLink(layout.docsDir, outside);
  expect(link.isDir).toBe(true);
  expect(link.already).toBe(false);

  // 🔴 The main point: without following symlinks the link would be
  // useless — scanDocs did not see its content at all (a link's dirent
  // is neither a file nor a directory).
  const found = (await scanDocs(layout.docsDir)).map((f) => f.rel);
  expect(found).toContain(`${link.name}/а.txt`);
  expect(found).toContain(`${link.name}/вложенная/б.txt`);

  await rm(base, { recursive: true, force: true });
  await rm(outside, { recursive: true, force: true });
});

test('a link to ONE file is indexed too', async () => {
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
  // The size comes from the real file, not from the link
  expect(added!.size).toBe(Buffer.byteLength('франшиза 300 евро'));

  await rm(base, { recursive: true, force: true });
  await rm(outside, { recursive: true, force: true });
});

test('adding the same path again is harmless', async () => {
  const base = tmp();
  const { layout } = await ensureWorkspace(base);
  const outside = `${base}-внешняя`;
  await mkdir(outside, { recursive: true });

  expect((await addLink(layout.docsDir, outside)).already).toBe(false);
  expect((await addLink(layout.docsDir, outside)).already).toBe(true);

  await rm(base, { recursive: true, force: true });
  await rm(outside, { recursive: true, force: true });
});

test('🔴 a CYCLE of links does not hang the walk', async () => {
  const base = tmp();
  const { layout } = await ensureWorkspace(base);
  const outside = `${base}-внешняя`;
  await mkdir(outside, { recursive: true });
  await writeFile(join(outside, 'а.txt'), 'текст', 'utf8');
  // a link to itself inside itself: the visible paths are endless
  await symlink(outside, join(outside, 'сама-на-себя'), 'junction');

  await addLink(layout.docsDir, outside);
  const found = await scanDocs(layout.docsDir);
  // The file is seen once, not infinitely deep
  expect(found.filter((f) => f.rel.endsWith('а.txt')).length).toBe(1);

  await rm(base, { recursive: true, force: true });
  await rm(outside, { recursive: true, force: true });
});

test('🔴 a target INSIDE the documents folder is rejected', async () => {
  const base = tmp();
  const { layout } = await ensureWorkspace(base);
  const inside = join(layout.docsDir, 'своя');
  await mkdir(inside, { recursive: true });

  // Otherwise the document would enter the index twice, under two paths
  expect(addLink(layout.docsDir, inside)).rejects.toThrow(/inside the documents folder/);
  expect(addLink(layout.docsDir, layout.docsDir)).rejects.toThrow(/inside the documents folder/);

  await rm(base, { recursive: true, force: true });
});

test('a taken name and a missing path state the reason', async () => {
  const base = tmp();
  const { layout } = await ensureWorkspace(base);
  const outside = `${base}-внешняя`;
  await mkdir(join(outside, 'одинаково'), { recursive: true });
  await mkdir(join(layout.docsDir, 'одинаково'), { recursive: true });

  expect(addLink(layout.docsDir, join(outside, 'одинаково')))
    .rejects.toThrow(/the name is taken/);
  expect(addLink(layout.docsDir, `${base}/такого-нет`))
    .rejects.toThrow(/no such path/);

  await rm(base, { recursive: true, force: true });
  await rm(outside, { recursive: true, force: true });
});

test('🔴 transcripts: inside the folder through a link, next to a file link', async () => {
  const base = tmp();
  const { layout } = await ensureWorkspace(base);
  const outside = `${base}-внешняя`;
  await mkdir(join(outside, 'архив'), { recursive: true });
  await writeFile(join(outside, 'архив', 'скан.pdf'), '%PDF-1.4 ...', 'utf8');
  await writeFile(join(outside, 'одиночный.pdf'), '%PDF-1.4 ...', 'utf8');

  const dirLink = await addLink(layout.docsDir, join(outside, 'архив'));
  const fileLink = await addLink(layout.docsDir, join(outside, 'одиночный.pdf'));

  const byRel = new Map((await scanDocs(layout.docsDir)).map((f) => [f.rel, f]));

  // The indexer writes the transcript to transcriptPath(file.abs) — we
  // repeat exactly that path and look at where the file ACTUALLY landed.
  await writeFile(transcriptPath(byRel.get(`${dirLink.name}/скан.pdf`)!.abs), 'мд', 'utf8');
  await writeFile(transcriptPath(byRel.get(fileLink.name)!.abs), 'мд', 'utf8');

  // folder: next to the original, in the user's real directory
  expect(await Bun.file(join(outside, 'архив', 'скан.pdf.md')).exists()).toBe(true);
  // file: next to the link, somebody else's directory is not littered
  expect(await Bun.file(join(layout.docsDir, 'одиночный.pdf.md')).exists()).toBe(true);
  expect(await Bun.file(join(outside, 'одиночный.pdf.md')).exists()).toBe(false);

  await rm(base, { recursive: true, force: true });
  await rm(outside, { recursive: true, force: true });
});

// ---------- preparing the environment ----------

test('🔴 an unprepared tree is visible through the markers', async () => {
  // Without this check the very first command failed with
  // "Cannot find module ...onnx from src/assets.ts" — about a module,
  // while the cause was that npm run setup had not been run.
  const empty = tmp();
  await mkdir(empty, { recursive: true });
  const missing = await missingAssets(empty);
  expect(missing.some((m) => m.startsWith('models/'))).toBe(true);
  expect(missing).toContain('vendor/ort-common.mjs');
  expect(missing).toContain('node_modules/@huggingface/transformers/package.json');
  await rm(empty, { recursive: true, force: true });
});

// ---------- the filtering rules in knowledgebase.json ----------

test('🔴 THE OLD flat format reads as filesProcessed', async () => {
  const base = tmp();
  const { layout } = await ensureWorkspace(base);
  // This is what the file looked like before the rules appeared. Losing
  // its content would mean a full reindex for existing bases out of nowhere.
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

test('junk in the rule fields is replaced by the defaults', async () => {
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

test('filtering: regexp over the path, a size limit, zero = no limit', () => {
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

  // a bad regexp means the rule is not applied, but it is reported
  const broken = applyExclusions(files, { ...DEFAULT_KB, excludeFileRegex: '([' });
  expect(broken.problem).toMatch(/excludeFileRegex/);
  expect(broken.keep.map((x) => x.rel)).toContain('договор.txt');
});

test('🟢 --status sees the links and tells the broken ones apart', async () => {
  const base = tmp();
  const { layout } = await ensureWorkspace(base);
  const outside = `${base}-внешняя`;
  await mkdir(join(outside, 'живая'), { recursive: true });
  await addLink(layout.docsDir, join(outside, 'живая'));
  // a link to something that does not exist: the target was deleted after adding
  await symlink(`${outside}/пропавшая`, join(layout.docsDir, 'пропавшая'), 'junction');

  const links = await listLinks(layout.docsDir);
  expect(links.map((l) => l.name)).toEqual(['живая', 'пропавшая']);
  expect(links[0]!.target).toBe(join(outside, 'живая'));
  expect(links[0]!.broken).toBe(false);
  // A broken link silently drops out of indexing — it has to be seen
  expect(links[1]!.broken).toBe(true);

  // ordinary files do not count as links
  expect(links.some((l) => l.name === 'README.md')).toBe(false);

  await rm(base, { recursive: true, force: true });
  await rm(outside, { recursive: true, force: true });
});

test('🔴 models and the runtime are shown alongside the programs', async () => {
  // Their state used to live only inside ensureAssets and never reached
  // the report: a person saw the list of programs and took it for all.
  const empty = tmp();
  await mkdir(empty, { recursive: true });
  const absent = await assetStatus(empty);
  expect(absent.map((a) => a.name)).toContain('multilingual-e5-small');
  expect(absent.map((a) => a.name)).toContain('florence-2-base');
  expect(absent.every((a) => !a.ok && a.where === 'missing')).toBe(true);

  // One list for the check and for the display: the markers come from
  // there too. The check skips the OPTIONAL ones — Florence is 275 MB
  // that only an image description needs, and demanding it from
  // everyone who wants to search would be a tax on the wrong people.
  const missing = await missingAssets(empty);
  const required = absent.filter((a) => !a.optional);
  expect(missing.length).toBe(required.length);
  expect(missing.some((m) => m.includes('florence'))).toBe(false);
  expect(missing.some((m) => m.includes('multilingual-e5-small'))).toBe(true);

  // Optional and absent is not the same as ready: the feature that
  // needs it has to be able to refuse with a message naming it.
  expect(await assetReady('florence-2-base', empty)).toBe(false);
  expect(await assetReady('multilingual-e5-small', empty)).toBe(false);

  await rm(empty, { recursive: true, force: true });
});

test('🔴 the search history is capped', async () => {
  // The prompt hook searches on nearly every message, so an unbounded
  // directory is not a theoretical leak: a day of work left 111 files
  // and 3.5 MB on a real machine.
  const base = tmp();
  const { layout } = await ensureWorkspace(base);
  // 505 writes, a millisecond apart so the names stay ordered
  for (let i = 0; i < 505; i++) {
    await writeSearchLog(layout.searchesDir, `query ${i}`,
      [{ path: 'a.txt', text: `result ${i}` }],
      new Date(2026, 0, 1, 0, 0, 0, 0 + i));
  }
  const { readdir } = await import('node:fs/promises');
  const left = (await readdir(layout.searchesDir)).sort();
  expect(left.length).toBe(500);
  // The OLDEST go: a log is read while it is fresh
  const newest = await Bun.file(join(layout.searchesDir, left[left.length - 1]!)).json();
  expect(Object.keys(newest)[0]).toBe('query 504');
  await rm(base, { recursive: true, force: true });
});

test('the history cap leaves other files alone', async () => {
  const base = tmp();
  const { layout } = await ensureWorkspace(base);
  await writeFile(join(layout.searchesDir, 'notes.md'), 'mine', 'utf8');
  for (let i = 0; i < 505; i++) {
    await writeSearchLog(layout.searchesDir, `q${i}`,
      [{ path: 'a.txt', text: 'x' }], new Date(2026, 0, 1, 0, 0, 0, i));
  }
  expect(await Bun.file(join(layout.searchesDir, 'notes.md')).text()).toBe('mine');
  await rm(base, { recursive: true, force: true });
});
