// Раскладка на диске и реестр файлов.
//
// Всё живёт в каталоге `ragana` РЯДОМ С ИСПОЛНЯЕМЫМ ФАЙЛОМ, а не в
// домашней папке: инструмент переносится вместе со своими данными на
// флешке, и копия бинаря = копия рабочего места. Создаётся при первом
// запуске.
//
//   ragana/
//     ragana-db.sqlite     база RAG (векторы, чанки)
//     knowledgebase/       сюда пользователь кладёт документы
//     knowledgebase.json   реестр: относительный путь -> хэш
//     searches/            история поисков

import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import {
  mkdir, readdir, stat, lstat, readFile, writeFile,
  realpath, symlink, readlink,
} from 'node:fs/promises';

export interface Layout {
  /** Корень `ragana/`. */
  root: string;
  dbFile: string;
  docsDir: string;
  registryFile: string;
  searchesDir: string;
}

/**
 * Каталог, рядом с которым разворачивается раскладка.
 *
 * В скомпилированном бинаре process.execPath указывает на сам бинарь —
 * это и нужно. В режиме разработки (bun run src/...) execPath указывает
 * на интерпретатор bun, что дало бы раскладку в /usr/local/bin, поэтому
 * там берётся рабочий каталог.
 */
export function baseDir(): string {
  const override = process.env.RAGANA_HOME;
  if (override) return override;

  const exec = process.execPath;
  const isBunItself = /[\\/]bun(\.exe)?$/.test(exec);
  return isBunItself ? process.cwd() : dirname(exec);
}

export function layoutOf(base = baseDir()): Layout {
  const root = join(base, 'ragana');
  return {
    root,
    dbFile: join(root, 'ragana-db.sqlite'),
    docsDir: join(root, 'knowledgebase'),
    registryFile: join(root, 'knowledgebase.json'),
    searchesDir: join(root, 'searches'),
  };
}

export interface EnsureResult {
  layout: Layout;
  /** true, если каталога не было и он создан сейчас. */
  created: boolean;
}

/** Создаёт раскладку, если её нет. Идемпотентно. */
export async function ensureWorkspace(base = baseDir()): Promise<EnsureResult> {
  const layout = layoutOf(base);
  const existed = await Bun.file(layout.registryFile).exists();

  await mkdir(layout.docsDir, { recursive: true });
  await mkdir(layout.searchesDir, { recursive: true });

  if (!existed) {
    // Файл создаётся СРАЗУ С ПРАВИЛАМИ и значениями по умолчанию: пустой
    // {} не подсказывал бы, что правила вообще существуют, и человек
    // узнавал бы о них только из документации.
    await saveKnowledgeBase(layout.registryFile, { ...DEFAULT_KB, filesProcessed: {} });
    // Подсказка внутри самой папки: пользователь откроет её через --open
    // и должен сразу понять, что делать.
    await writeFile(
      join(layout.docsDir, 'ПРОЧТИ-МЕНЯ.md'),
      [
        '# Папка документов',
        '',
        'Кладите сюда файлы — вложенные папки поддерживаются.',
        '',
        '| тип | что делает ragana |',
        '|---|---|',
        '| текст, Markdown, CSV, HTML | читает как есть |',
        '| PDF | берёт текстовый слой, для сканов включает OCR |',
        '| изображения, сканы | распознаёт текст (66 языков) |',
        '| аудио, видео | расшифровывает речь по флагу `--media` |',
        '',
        'Рядом с каждым не-текстовым файлом появится `.md` — это',
        'расшифровка с номерами страниц или таймкодами. Её можно читать',
        'и править; при изменении оригинала она пересоздаётся.',
        '',
        'После добавления файлов запустите `ragana --index`.',
        '',
        '## Что не индексировать',
        '',
        'В `../knowledgebase.json` рядом с этой папкой:',
        '',
        '| поле | смысл |',
        '|---|---|',
        '| `excludeFileRegex` | регэксп по пути; совпало — файл пропускается |',
        '| `excludeFileMoreXMb` | предел размера в МБ, `0` — без предела |',
        '',
        'Пример: `"\\\\.(css\\|min\\\\.js)$"` — не трогать стили и сборки.',
        'Правило действует и задним числом: уже проиндексированное,',
        'подпавшее под него, уйдёт из базы при следующем `--index`.',
      ].join('\n'),
      'utf8',
    );
  }

  return { layout, created: !existed };
}

// ---------- knowledgebase.json: правила отбора + реестр ----------

/** Относительный путь -> хэш содержимого. */
export type Registry = Record<string, string>;

/**
 * Содержимое knowledgebase.json.
 *
 * Правила отбора лежат РЯДОМ С РЕЕСТРОМ, а не во флагах запуска: они
 * относятся к базе знаний, а не к конкретному вызову, и должны
 * действовать одинаково из CLI, TUI и MCP. Файл правится руками — он для
 * этого и в JSON.
 */
export interface KnowledgeBase {
  /**
   * Регулярное выражение по относительному пути: совпало — файл не
   * индексируется. Пустая строка = не исключать ничего.
   * Например: "\\.(css|min\\.js)$|^черновики/"
   */
  excludeFileRegex: string;
  /** Файлы крупнее указанного числа мегабайт пропускаются. 0 = без предела. */
  excludeFileMoreXMb: number;
  /** Что уже обработано: относительный путь -> хэш. */
  filesProcessed: Registry;
}

export const DEFAULT_KB: Readonly<KnowledgeBase> = {
  excludeFileRegex: '',
  // 1.5 МБ: текстовый файл такого размера — уже не документ, а выгрузка.
  // Ориентир из настоящего архива: styles.txt на 3.7 МБ давал 4292
  // фрагмента и около сорока минут эмбеддинга, при том что искать в
  // минифицированном CSS нечего. Предел виден и правится в самом файле,
  // а не зашит в код.
  excludeFileMoreXMb: 1.5,
  filesProcessed: {},
};

/**
 * Чтение knowledgebase.json с приведением к текущей форме.
 *
 * СТАРЫЙ ПЛОСКИЙ ФОРМАТ `{ "путь": "хэш" }` читается как filesProcessed:
 * у файла уже есть пользователи, и потеря реестра означала бы для них
 * полную переиндексацию на ровном месте.
 *
 * Повреждённый файл даёт значения по умолчанию, а не падение: полная
 * переиндексация медленна, но корректна.
 */
export async function loadKnowledgeBase(file: string): Promise<KnowledgeBase> {
  let data: unknown;
  try {
    data = JSON.parse(await readFile(file, 'utf8'));
  } catch {
    return { ...DEFAULT_KB, filesProcessed: {} };
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return { ...DEFAULT_KB, filesProcessed: {} };
  }
  const obj = data as Record<string, unknown>;

  const processed = obj.filesProcessed === undefined
    // Старый формат: весь объект — это реестр. Берём только строковые
    // значения, чтобы мусор не попал в сравнение хэшей.
    ? Object.fromEntries(
      Object.entries(obj).filter(([, v]) => typeof v === 'string'),
    ) as Registry
    : (obj.filesProcessed && typeof obj.filesProcessed === 'object'
      ? obj.filesProcessed as Registry
      : {});

  return {
    excludeFileRegex: typeof obj.excludeFileRegex === 'string'
      ? obj.excludeFileRegex : DEFAULT_KB.excludeFileRegex,
    excludeFileMoreXMb: typeof obj.excludeFileMoreXMb === 'number'
      && Number.isFinite(obj.excludeFileMoreXMb) && obj.excludeFileMoreXMb >= 0
      ? obj.excludeFileMoreXMb : DEFAULT_KB.excludeFileMoreXMb,
    filesProcessed: processed,
  };
}

export async function saveKnowledgeBase(file: string, kb: KnowledgeBase): Promise<void> {
  // Реестр сортируется ключами: файл правят руками и смотрят в git,
  // а переставленные строки сделали бы diff нечитаемым.
  const sorted: Registry = {};
  for (const k of Object.keys(kb.filesProcessed).sort()) {
    sorted[k] = kb.filesProcessed[k]!;
  }
  const out: KnowledgeBase = {
    excludeFileRegex: kb.excludeFileRegex,
    excludeFileMoreXMb: kb.excludeFileMoreXMb,
    filesProcessed: sorted,
  };
  await writeFile(file, JSON.stringify(out, null, 2), 'utf8');
}

/** Хэш содержимого файла. */
export async function hashFile(path: string): Promise<string> {
  const hasher = new Bun.CryptoHasher('sha256');
  hasher.update(await Bun.file(path).arrayBuffer());
  return hasher.digest('hex');
}

const SKIP_DIRS = new Set([
  'node_modules', '.git', '.svn', '.hg', '__pycache__',
  '.cache', '.thumbnails', '.trash', 'build', 'dist',
]);

export interface ScannedFile {
  /** Путь относительно knowledgebase, всегда через '/'. */
  rel: string;
  abs: string;
  size: number;
  mtime: number;
}

/**
 * Обход папки документов.
 *
 * Расшифровки (.md рядом с оригиналом) ИСКЛЮЧАЮТСЯ из обхода как
 * самостоятельные файлы: они производные, и включение их в реестр
 * означало бы, что правка оригинала порождает два «изменённых файла».
 *
 * ПО СИМЛИНКАМ ОБХОД ИДЁТ — на этом стоит `--add` (см. addLink). Поэтому
 * тип записи спрашивается у stat, а НЕ у dirent: для ссылки dirent даёт
 * `isSymbolicLink()`, то есть и `isDirectory()`, и `isFile()` ложны, и
 * прежний код молча пропускал всё добавленное ссылкой.
 */
export async function scanDocs(docsDir: string): Promise<ScannedFile[]> {
  const out: ScannedFile[] = [];
  /** Реальные пути уже обойдённых папок — защита от циклов. */
  const seen = new Set<string>();

  async function walk(dir: string): Promise<void> {
    // 🔴 БЕЗ ЭТОЙ ПРОВЕРКИ ссылка на родительскую папку даёт бесконечную
    // рекурсию. Сравниваются РЕАЛЬНЫЕ пути: видимые у цикла всегда
    // разные, они и накручиваются.
    let real: string;
    try {
      real = await realpath(dir);
    } catch {
      return;
    }
    if (seen.has(real)) return;
    seen.add(real);

    let entries;
    try {
      entries = await readdir(dir);
    } catch {
      return;
    }
    for (const name of entries) {
      if (name.startsWith('.')) continue;
      const abs = join(dir, name);

      let st;
      try {
        st = await stat(abs);   // идёт по ссылке; битая — исключение
      } catch {
        continue;
      }

      if (st.isDirectory()) {
        if (SKIP_DIRS.has(name)) continue;
        await walk(abs);
        continue;
      }
      if (!st.isFile()) continue;

      const rel = relative(docsDir, abs).split(sep).join('/');
      // *.<ext>.md — расшифровка, а не документ
      if (/\.[^./]+\.md$/i.test(rel)) continue;
      if (st.size === 0) continue;
      out.push({ rel, abs, size: st.size, mtime: Math.floor(st.mtimeMs) });
    }
  }

  await walk(docsDir);
  return out.sort((a, b) => a.rel.localeCompare(b.rel));
}

// ---------- добавление ссылок ----------

export interface AddedLink {
  /** Имя ссылки внутри knowledgebase. */
  name: string;
  /** Путь самой ссылки. */
  dest: string;
  /** Куда она ведёт (абсолютный путь). */
  target: string;
  isDir: boolean;
  /** true, если такая же ссылка уже была: повтор безвреден. */
  already: boolean;
}

/**
 * Добавляет в папку документов симлинк на папку или файл снаружи.
 *
 * ПОЧЕМУ ССЫЛКА, А НЕ КОПИЯ: архив на десятки гигабайт копировать некуда,
 * а правка оригинала должна подхватываться переиндексацией — с копией
 * пришлось бы сверять два состояния и решать, какое главнее.
 *
 * КУДА ЛЯГУТ РАСШИФРОВКИ — следствие, а не отдельное решение: путь
 * расшифровки это путь документа плюс `.md` (см. transcriptPath), а он
 * строится от пути ВНУТРИ knowledgebase. Поэтому
 *   ссылка на папку  -> `knowledgebase/дир/a.pdf.md` ведёт сквозь ссылку
 *                       и ложится рядом с оригиналом, внутри той папки;
 *   ссылка на файл   -> `knowledgebase/a.pdf.md` остаётся в
 *                       knowledgebase рядом с самой ссылкой, чужая
 *                       папка не засоряется.
 */
export async function addLink(docsDir: string, target: string): Promise<AddedLink> {
  const abs = resolve(target);

  let st;
  try {
    st = await stat(abs);
  } catch {
    throw new Error(`нет такого пути: ${abs}`);
  }
  const isDir = st.isDirectory();
  if (!isDir && !st.isFile()) throw new Error(`не файл и не папка: ${abs}`);

  const realTarget = await realpath(abs);
  const realDocs = await realpath(docsDir);
  // 🔴 Цель ВНУТРИ папки документов (или она сама) — это цикл в обходе и
  // дубликаты в индексе: один документ попал бы в него дважды, под двумя
  // путями, и обе копии конкурировали бы в выдаче.
  if (realTarget === realDocs || realTarget.startsWith(realDocs + sep)) {
    throw new Error('цель уже внутри папки документов');
  }

  const name = basename(abs);
  const dest = join(docsDir, name);

  const existingLink = await readlink(dest).catch(() => null);
  if (existingLink !== null) {
    const same = await realpath(dest).catch(() => null);
    if (same === realTarget) return { name, dest, target: abs, isDir, already: true };
    throw new Error(`имя занято другой ссылкой: ${name} -> ${existingLink}`);
  }
  // lstat, а не stat: битая ссылка существует, но stat по ней падает, и
  // мы бы попытались создать ссылку поверх занятого имени.
  if (await lstat(dest).then(() => true).catch(() => false)) {
    throw new Error(`имя занято: ${name}`);
  }

  // 'junction' на Windows вместо 'dir': не требует прав администратора.
  // На остальных системах параметр игнорируется.
  await symlink(abs, dest, isDir ? 'junction' : 'file');
  return { name, dest, target: abs, isDir, already: false };
}

export interface DocLink {
  /** Имя внутри knowledgebase. */
  name: string;
  /** Куда ведёт ссылка. */
  target: string;
  /** Цели больше нет: папку переименовали или удалили. */
  broken: boolean;
}

/**
 * Ссылки, добавленные через --add.
 *
 * Читаются С ДИСКА, а не из knowledgebase.json: записанный путь мог бы
 * разойтись с действительностью (ссылку удалили руками, цель
 * переименовали), а readlink врать не умеет. Заодно видно оборванные.
 */
export async function listLinks(docsDir: string): Promise<DocLink[]> {
  let entries: string[];
  try {
    entries = await readdir(docsDir);
  } catch {
    return [];
  }
  const out: DocLink[] = [];
  for (const name of entries) {
    const abs = join(docsDir, name);
    const target = await readlink(abs).catch(() => null);
    if (target === null) continue;   // обычный файл или папка
    // stat идёт по ссылке: исключение = цели нет
    const broken = !(await stat(abs).then(() => true).catch(() => false));
    out.push({ name, target, broken });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

export interface ExcludedFile {
  rel: string;
  /** Человекочитаемая причина — попадает в предупреждения индексации. */
  reason: string;
}

export interface ExclusionResult {
  keep: ScannedFile[];
  skipped: ExcludedFile[];
  /** Негодное правило: регэксп пишет человек, и опечатка в нём не повод падать. */
  problem?: string;
}

/**
 * Отсев файлов по правилам из knowledgebase.json.
 *
 * ЗАЧЕМ РАЗМЕР: на настоящем архиве попался styles.txt в 3.7 МБ одной
 * строкой — 4292 фрагмента и около сорока минут эмбеддинга ради
 * минифицированного CSS, в котором искать нечего.
 *
 * Отсеянные файлы просто не попадают в обход, поэтому ранее
 * проиндексированные выглядят как исчезнувшие — их фрагменты уходят из
 * базы сами, обычным путём удаления. То есть правило действует и задним
 * числом, а не только на новые файлы.
 */
export function applyExclusions(
  files: ScannedFile[], kb: KnowledgeBase,
): ExclusionResult {
  let re: RegExp | null = null;
  let problem: string | undefined;
  if (kb.excludeFileRegex) {
    try {
      re = new RegExp(kb.excludeFileRegex);
    } catch (e) {
      // Падать нельзя: из-за опечатки в одной строке файла человек
      // лишился бы индексации целиком и без объяснения.
      problem = `excludeFileRegex не является регулярным выражением `
        + `(${JSON.stringify(kb.excludeFileRegex)}): ${(e as Error).message}`;
    }
  }
  const limitBytes = kb.excludeFileMoreXMb > 0
    ? kb.excludeFileMoreXMb * 1024 * 1024
    : Infinity;

  const keep: ScannedFile[] = [];
  const skipped: ExcludedFile[] = [];
  for (const f of files) {
    if (re && re.test(f.rel)) {
      skipped.push({ rel: f.rel, reason: 'excludeFileRegex' });
      continue;
    }
    if (f.size > limitBytes) {
      skipped.push({
        rel: f.rel,
        reason: `${(f.size / 1048576).toFixed(1)} МБ > ${kb.excludeFileMoreXMb} МБ`,
      });
      continue;
    }
    keep.push(f);
  }
  return { keep, skipped, ...(problem ? { problem } : {}) };
}

export interface RegistryDiff {
  added: string[];
  changed: string[];
  removed: string[];
  same: string[];
}

/**
 * Что переиндексировать.
 *
 * Правило из требований: файл переиндексируется, если ключа нет в
 * реестре (новый) ЛИБО хэш изменился (правлен). Ключи, исчезнувшие с
 * диска, означают удалённые файлы — их чанки надо убрать из базы.
 */
export function diffRegistry(
  current: Map<string, string>, registry: Registry,
): RegistryDiff {
  const added: string[] = [];
  const changed: string[] = [];
  const same: string[] = [];
  const removed: string[] = [];

  for (const [rel, hash] of current) {
    const known = registry[rel];
    if (known === undefined) added.push(rel);
    else if (known !== hash) changed.push(rel);
    else same.push(rel);
  }
  for (const rel of Object.keys(registry)) {
    if (!current.has(rel)) removed.push(rel);
  }
  return { added, changed, removed, same };
}

export function hasWork(d: RegistryDiff): boolean {
  return d.added.length + d.changed.length + d.removed.length > 0;
}

export function describeDiff(d: RegistryDiff): string {
  if (!hasWork(d)) return `всё актуально: ${d.same.length} файлов`;
  const parts: string[] = [];
  if (d.added.length) parts.push(`новых ${d.added.length}`);
  if (d.changed.length) parts.push(`изменённых ${d.changed.length}`);
  if (d.removed.length) parts.push(`удалённых ${d.removed.length}`);
  return `${parts.join(', ')} (без изменений ${d.same.length})`;
}

// ---------- история поисков ----------

/**
 * Имя файла истории: <yyyy-mm-dd---hh-mm-ss---ms>.json
 * Формат из требований; сортируется лексикографически = хронологически.
 */
export function searchFileName(now = new Date()): string {
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return [
    `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`,
    `${p(now.getHours())}-${p(now.getMinutes())}-${p(now.getSeconds())}`,
    p(now.getMilliseconds(), 3),
  ].join('---') + '.json';
}

/**
 * Запись истории поиска.
 * Структура из требований: { "<промпт>": { "<путь>": "<результат>" } }
 */
export async function writeSearchLog(
  searchesDir: string,
  prompt: string,
  results: Array<{ path: string; text: string }>,
  now = new Date(),
): Promise<string> {
  const byPath: Record<string, string> = {};
  for (const r of results) {
    // Один файл может дать несколько фрагментов — склеиваем, сохраняя
    // порядок ранжирования, иначе часть результатов потерялась бы.
    byPath[r.path] = byPath[r.path] ? `${byPath[r.path]}\n\n---\n\n${r.text}` : r.text;
  }
  const file = join(searchesDir, searchFileName(now));
  await writeFile(file, JSON.stringify({ [prompt]: byPath }, null, 2), 'utf8');
  return file;
}
