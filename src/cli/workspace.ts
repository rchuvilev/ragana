// On-disk layout and the file registry.
//
// Everything lives in `~/.ragana/`, ONE STORE PER MACHINE:
//
//   ~/.ragana/
//     models/  vendor/      what `--setup` fetches, ~520 MB
//     projects/
//       projects.json       {"current": "default"}
//       <project>/
//         ragana-db.sqlite     the RAG database (vectors, chunks)
//         knowledgebase/       where the user puts documents
//         knowledgebase.json   registry: relative path -> hash
//         searches/            search history
//
// 🔴 IT USED TO BE `temp/projects/` NEXT TO WHERE THE PROGRAM IS RUN,
// on the argument that a copy of the directory is a copy of the
// workspace. npx made that expensive and then dangerous. Expensive:
// its cache key is the package SPECIFIER, so `ragana@1.0.3` is a new
// directory and the 520 MB of models were fetched again on every
// upgrade. Dangerous: a base that follows the cwd is a base that can
// land on somebody's files — the legacy migration renamed a git
// checkout called `ragana/` into `temp/projects` five times in one
// day. A fixed path in $HOME has neither property, and `RAGANA_HOME`
// / `--home` still move the PROJECTS for anyone who wants the old
// behaviour.
//
// The project level is what makes one copy of the tool hold several
// unrelated knowledge bases; see src/projects.ts for why it is a
// directory name and not an identifier.

import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import {
  mkdir, readdir, stat, lstat, readFile, writeFile,
  realpath, symlink, readlink, unlink,
} from 'node:fs/promises';
import {
  absolute, DEFAULT_PROJECT, migrateFlatWorkspace, migrateLegacyWorkspace, projectsDir, storeDir,
} from './projects.ts';
import { writeAtomic } from './atomic.ts';

export interface Layout {
  /** The directory `projects/` unfolds in — `~/.ragana` by default. */
  base: string;
  project: string;
  /** `projects/` itself — shared by every project. */
  projectsDir: string;
  /** The PROJECT's directory: everything below belongs to it. */
  root: string;
  dbFile: string;
  docsDir: string;
  registryFile: string;
  searchesDir: string;
}

/**
 * The directory the projects unfold in.
 *
 * `~/.ragana` by default — NOT the working directory, which is what
 * it used to be (see the header), and not `process.execPath` either:
 * the program runs through bun, so that points at the interpreter and
 * would put a workspace into node_modules or /usr/local/bin.
 * RAGANA_HOME and --home override it for anyone who wants the
 * workspace to travel with a folder.
 */
export function baseDir(override?: string): string {
  // 🔴 `~` AND RELATIVE ARE BOTH THE CALLER'S WORDS, NOT A PATH, and
  // `absolute` is where they stop being either. `--home` reaches the
  // children through the environment (scopeToHome), so a relative one
  // meant this directory in the parent and whatever the child's was in
  // the child — and a tilde that no shell expanded made a workspace in
  // a folder literally called `~`. See `expandHome` for the half of
  // this that cost two links.
  const base = override ?? process.env.RAGANA_HOME;
  return base ? absolute(base) : storeDir();
}

/**
 * Makes `--home` survive into the processes this one starts.
 *
 * 🔴 THE INTERFACE SPAWNS THIS PROGRAM FOR EVERY COMMAND, and a
 * child resolves its base with `baseDir()` — RAGANA_HOME or the cwd.
 * It knows nothing of a flag its parent was given, so
 * `ragana --home /elsewhere --gui` opened a screen onto /elsewhere
 * whose every command read and WROTE the default workspace. The
 * variable is the channel `baseDir` already has and the environment
 * is what a child inherits, so one assignment closes it.
 */
export function scopeToHome(base: string): void {
  process.env.RAGANA_HOME = base;
}

export function layoutOf(base = baseDir(), project = DEFAULT_PROJECT): Layout {
  // The name of the directory lives in projects.ts and only there:
  // two copies of it is one rename away from reading an empty
  // workspace.
  const dir = projectsDir(base);
  const root = join(dir, project);
  return {
    base,
    project,
    projectsDir: dir,
    root,
    dbFile: join(root, 'ragana-db.sqlite'),
    docsDir: join(root, 'knowledgebase'),
    registryFile: join(root, 'knowledgebase.json'),
    searchesDir: join(root, 'searches'),
  };
}

export interface EnsureResult {
  layout: Layout;
  /** true when the directory did not exist and has just been created. */
  created: boolean;
}

/**
 * The hint ragana writes into a new `knowledgebase/`.
 *
 * 🔴 IT IS NOT A DOCUMENT, AND THE INDEXER HAS TO KNOW THAT — which is
 * why the text is a named constant and not a literal at the one place
 * that writes it. In a project holding nothing else this file WAS the
 * answer to every question, at the highest score RRF can produce
 * (measured: 2/61 for "translations for Byline feature", twice what a
 * real hit scored in the project that actually held those documents),
 * because both arms are forced to rank the only candidate first. See
 * `isOwnReadme`.
 */
export const DOCS_README = [
        '# Documents folder',
        '',
        'Put files here — nested folders are supported.',
        '',
        '| type | what ragana does |',
        '|---|---|',
        '| text, Markdown, CSV, HTML | reads them as they are |',
        '| PDF | takes the text layer, turns on OCR for scans |',
        '| images, scans | recognises text (66 languages) |',
        '| audio, video | transcribes speech with the `--media` flag |',
        '',
        'Next to every non-text file a `.md` will appear — that is the',
        'transcript with page numbers or timecodes. You can read and edit',
        'it; it is recreated when the original changes.',
        '',
        'After adding files run `ragana --index`.',
        '',
        '## What not to index',
        '',
        'In `../knowledgebase.json`, next to this folder:',
        '',
        '| field | meaning |',
        '|---|---|',
        '| `excludeFileRegex` | regexp over the path; a match skips the file |',
        '| `excludeFileMoreXMb` | size limit in MB, `0` means no limit |',
        '',
        'Example: `"\\\\.(css\\|min\\\\.js)$"` — leave styles and bundles alone.',
        'The rule also applies retroactively: anything already indexed that',
        'matches it leaves the database on the next `--index`.',
].join('\n');

/**
 * Is this scanned file our own hint, unedited?
 *
 * BY CONTENT AND NOT BY NAME. `README.md` in the documents folder is a
 * perfectly good document the moment somebody writes one, so the size
 * and then the text decide — the size first, because the comparison is
 * made for every scan and the read is only worth paying for on a file
 * that could actually match.
 */
export async function isOwnReadme(docsDir: string, f: ScannedFile): Promise<boolean> {
  if (f.rel !== 'README.md') return false;
  if (f.size !== new TextEncoder().encode(DOCS_README).length) return false;
  return (await Bun.file(join(docsDir, f.rel)).text()) === DOCS_README;
}

/**
 * Brings a workspace written by an older version to where this one
 * looks. Oldest layout first, and idempotent — on a prepared machine
 * it is two `stat` calls.
 *
 * 🔴 IT HAS TO RUN BEFORE THE PROJECT IS RESOLVED, and it did not.
 * `resolveProject` reads `projects.json`, which on the run that moves
 * a workspace in is still sitting at the OLD path — so the first
 * command after an upgrade resolved to `default`, created it, and
 * answered from an empty project while the real base was moved in
 * next to it, unread. Observed on a base of 1324 files. `main.ts`
 * calls this before resolving; `ensureWorkspace` calls it too, for
 * everyone who goes straight there.
 */
export async function migrateWorkspace(base = baseDir()): Promise<void> {
  await migrateLegacyWorkspace(base);
  await migrateFlatWorkspace(base);
}

/** Creates the layout when it is absent. Idempotent. */
export async function ensureWorkspace(
  base = baseDir(), project = DEFAULT_PROJECT,
): Promise<EnsureResult> {
  await migrateWorkspace(base);

  const layout = layoutOf(base, project);
  const existed = await Bun.file(layout.registryFile).exists();

  await mkdir(layout.docsDir, { recursive: true });
  await mkdir(layout.searchesDir, { recursive: true });

  if (!existed) {
    // The file is created WITH THE RULES and their defaults right away:
    // an empty {} would not hint that any rules exist at all, and a
    // person would learn about them only from the documentation.
    await saveKnowledgeBase(layout.registryFile, { ...DEFAULT_KB, filesProcessed: {} });
    // A hint inside the folder itself: the user opens it via --open and
    // should immediately see what to do.
    await writeFile(join(layout.docsDir, 'README.md'), DOCS_README, 'utf8');
  }

  return { layout, created: !existed };
}

// ---------- knowledgebase.json: filtering rules + registry ----------

/** Relative path -> content hash. */
export type Registry = Record<string, string>;

/**
 * Contents of knowledgebase.json.
 *
 * The filtering rules live NEXT TO THE REGISTRY rather than in run
 * flags: they belong to the knowledge base, not to a particular call,
 * and must apply the same way from the CLI, the TUI and the hook. The file
 * is edited by hand — that is exactly why it is JSON.
 */
export interface KnowledgeBase {
  /**
   * Regular expression over the relative path: a match means the file
   * is not indexed. An empty string excludes nothing.
   * For example: "\\.(css|min\\.js)$|^drafts/"
   */
  excludeFileRegex: string;
  /** Files larger than this many megabytes are skipped. 0 = no limit. */
  excludeFileMoreXMb: number;
  /** What has already been processed: relative path -> hash. */
  filesProcessed: Registry;
}

export const DEFAULT_KB: Readonly<KnowledgeBase> = {
  excludeFileRegex: '',
  // 1.5 MB: a text file that size is no longer a document but a dump.
  // The reference point comes from a real archive: a 3.7 MB styles.txt
  // produced 4292 chunks and about forty minutes of embedding, while
  // there is nothing to search for in minified CSS. The limit is
  // visible and editable in the file itself, not baked into the code.
  excludeFileMoreXMb: 1.5,
  filesProcessed: {},
};

/**
 * Reading knowledgebase.json, normalised to the current shape.
 *
 * THE OLD FLAT FORMAT `{ "path": "hash" }` is read as filesProcessed:
 * the file already has users, and losing the registry would mean a full
 * reindex for them out of nowhere.
 *
 * A corrupted file yields the defaults rather than a crash: a full
 * reindex is slow but correct.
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
    // Old format: the whole object is the registry. We take only string
    // values so that junk does not end up in hash comparisons.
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
  // The registry is sorted by key: the file is edited by hand and read
  // in git, and reshuffled lines would make the diff unreadable.
  const sorted: Registry = {};
  for (const k of Object.keys(kb.filesProcessed).sort()) {
    sorted[k] = kb.filesProcessed[k]!;
  }
  const out: KnowledgeBase = {
    excludeFileRegex: kb.excludeFileRegex,
    excludeFileMoreXMb: kb.excludeFileMoreXMb,
    filesProcessed: sorted,
  };
  // Atomically: this runs up to once a second during an indexing run,
  // and a torn registry costs a full reindex. See src/atomic.ts.
  await writeAtomic(file, JSON.stringify(out, null, 2));
}

/** Hash of the file's contents. */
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
  /** Path relative to knowledgebase, always with '/'. */
  rel: string;
  abs: string;
  size: number;
  mtime: number;
}

/**
 * Walking the documents folder.
 *
 * Transcripts (.md next to the original) are EXCLUDED from the walk as
 * standalone files: they are derived, and putting them into the
 * registry would mean that editing an original produces two "changed
 * files".
 *
 * THE WALK FOLLOWS SYMLINKS — `--add` stands on that (see addLink).
 * Hence the entry type is asked of stat and NOT of dirent: for a link
 * dirent reports `isSymbolicLink()`, so both `isDirectory()` and
 * `isFile()` are false, and the earlier code silently skipped
 * everything that had been added as a link.
 */
export async function scanDocs(docsDir: string): Promise<ScannedFile[]> {
  const out: ScannedFile[] = [];
  /** Real paths of folders already walked — protection against cycles. */
  const seen = new Set<string>();

  async function walk(dir: string): Promise<void> {
    // 🔴 WITHOUT THIS CHECK a link to a parent folder gives infinite
    // recursion. REAL paths are compared: the visible ones in a cycle
    // are always different, which is what keeps piling up.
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
        st = await stat(abs);   // follows the link; a broken one throws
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
      // *.<ext>.md is a transcript, not a document
      if (/\.[^./]+\.md$/i.test(rel)) continue;
      if (st.size === 0) continue;
      out.push({ rel, abs, size: st.size, mtime: Math.floor(st.mtimeMs) });
    }
  }

  await walk(docsDir);
  return out.sort((a, b) => a.rel.localeCompare(b.rel));
}

// ---------- adding links ----------

export interface AddedLink {
  /** Name of the link inside knowledgebase. */
  name: string;
  /** Path of the link itself. */
  dest: string;
  /** Where it points (absolute path). */
  target: string;
  isDir: boolean;
  /** true when the same link was already there: a repeat is harmless. */
  already: boolean;
}

/**
 * Adds a symlink to an outside folder or file into the documents folder.
 *
 * WHY A LINK AND NOT A COPY: there is nowhere to copy an archive of
 * tens of gigabytes, and an edit to the original has to be picked up by
 * reindexing — with a copy you would have to compare two states and
 * decide which one wins.
 *
 * WHERE THE TRANSCRIPTS LAND is a consequence, not a separate decision:
 * the transcript path is the document path plus `.md` (see
 * transcriptPath), and it is built from the path INSIDE knowledgebase.
 * Therefore
 *   link to a folder -> `knowledgebase/dir/a.pdf.md` goes through the
 *                       link and lands next to the original, inside it;
 *   link to a file   -> `knowledgebase/a.pdf.md` stays in knowledgebase
 *                       next to the link itself, and somebody else's
 *                       folder is not littered.
 */
export async function addLink(docsDir: string, target: string): Promise<AddedLink> {
  const abs = absolute(target);

  let st;
  try {
    st = await stat(abs);
  } catch {
    throw new Error(`no such path: ${abs}`);
  }
  const isDir = st.isDirectory();
  if (!isDir && !st.isFile()) throw new Error(`neither a file nor a folder: ${abs}`);

  const realTarget = await realpath(abs);
  const realDocs = await realpath(docsDir);
  // 🔴 A target INSIDE the documents folder (or the folder itself) means
  // a cycle in the walk and duplicates in the index: one document would
  // get in twice, under two paths, and both copies would compete in the
  // results.
  if (realTarget === realDocs || realTarget.startsWith(realDocs + sep)) {
    throw new Error('the target is already inside the documents folder');
  }

  const name = basename(abs);
  const dest = join(docsDir, name);

  const existingLink = await readlink(dest).catch(() => null);
  if (existingLink !== null) {
    const same = await realpath(dest).catch(() => null);
    if (same === realTarget) return { name, dest, target: abs, isDir, already: true };
    throw new Error(`the name is taken by another link: ${name} -> ${existingLink}`);
  }
  // lstat rather than stat: a broken link exists, but stat on it throws,
  // and we would then try to create a link over a taken name.
  if (await lstat(dest).then(() => true).catch(() => false)) {
    throw new Error(`the name is taken: ${name}`);
  }

  // 'junction' on Windows instead of 'dir': it needs no administrator
  // rights. On other systems the parameter is ignored.
  await symlink(abs, dest, isDir ? 'junction' : 'file');
  return { name, dest, target: abs, isDir, already: false };
}

/**
 * Removes a link added by --add.
 *
 * 🔴 ONLY A SYMLINK. The names inside knowledgebase are a mix of links
 * and real documents somebody dropped there; unlinking the wrong kind
 * would delete the original, which no index can bring back. lstat
 * decides, and anything else is a refusal.
 *
 * The chunks stay until the next --index: a link that is gone reads as
 * a file that vanished, and they leave through the ordinary deletion
 * path.
 */
export async function removeLink(docsDir: string, name: string): Promise<void> {
  if (!name || name.includes('/') || name.includes('\\') || name === '..') {
    throw new Error(`not a name inside the folder: ${name}`);
  }
  const path = join(docsDir, name);
  let st;
  try {
    st = await lstat(path);
  } catch {
    throw new Error(`no such link: ${name}`);
  }
  if (!st.isSymbolicLink()) throw new Error(`not a link, refusing to delete: ${name}`);
  await unlink(path);
}

export interface DocLink {
  /** Name inside knowledgebase. */
  name: string;
  /** Where the link points. */
  target: string;
  /** The target is gone: the folder was renamed or deleted. */
  broken: boolean;
}

/**
 * Links added through --add.
 *
 * They are read FROM DISK rather than from knowledgebase.json: a
 * recorded path could drift from reality (the link deleted by hand, the
 * target renamed), while readlink cannot lie. Broken ones become
 * visible at the same time.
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
    if (target === null) continue;   // an ordinary file or folder
    // stat follows the link: an exception means the target is gone
    const broken = !(await stat(abs).then(() => true).catch(() => false));
    out.push({ name, target, broken });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

export interface ExcludedFile {
  rel: string;
  /** Human-readable reason — goes into the indexing warnings. */
  reason: string;
}

export interface ExclusionResult {
  keep: ScannedFile[];
  skipped: ExcludedFile[];
  /** A bad rule: the regexp is written by a human, and a typo in it is no reason to crash. */
  problem?: string;
}

/**
 * Filtering files out by the rules from knowledgebase.json.
 *
 * WHY A SIZE LIMIT: a real archive contained a 3.7 MB styles.txt on a
 * single line — 4292 chunks and about forty minutes of embedding for
 * minified CSS in which there is nothing to search for.
 *
 * Filtered-out files simply do not enter the walk, so previously
 * indexed ones look as if they had vanished — their chunks leave the
 * database by themselves, through the ordinary deletion path. That is,
 * the rule applies retroactively, not only to new files.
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
      // Crashing is not an option: a typo in one line of the file would
      // deprive a person of indexing entirely, and without explanation.
      problem = `excludeFileRegex is not a regular expression `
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
        reason: `${(f.size / 1048576).toFixed(1)} MB > ${kb.excludeFileMoreXMb} MB`,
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
 * What to reindex.
 *
 * The rule from the requirements: a file is reindexed when the key is
 * absent from the registry (new) OR the hash changed (edited). Keys
 * that disappeared from disk mean deleted files — their chunks have to
 * be removed from the database.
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
  if (!hasWork(d)) return `everything is up to date: ${d.same.length} files`;
  const parts: string[] = [];
  if (d.added.length) parts.push(`new ${d.added.length}`);
  if (d.changed.length) parts.push(`changed ${d.changed.length}`);
  if (d.removed.length) parts.push(`removed ${d.removed.length}`);
  return `${parts.join(', ')} (unchanged ${d.same.length})`;
}

// ---------- search history ----------

/**
 * History file name: <yyyy-mm-dd---hh-mm-ss---ms>.json
 * The format comes from the requirements; it sorts lexicographically,
 * which equals chronologically.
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
 * How many search files to keep.
 *
 * 🔴 THE DIRECTORY USED TO GROW WITHOUT A BOUND, and the prompt hook
 * turned that from theory into arithmetic: it searches on nearly every
 * message, so a day of work left 111 files and 3.5 MB — about a
 * gigabyte a year of logs nobody will read. Five hundred is a few days
 * of heavy use, which is the horizon over which a log is still worth
 * opening.
 */
const KEEP_SEARCHES = 500;

/** `yyyy-mm-dd---hh-mm-ss---ms.json` — what this program writes. */
const SEARCH_FILE = /^\d{4}-\d{2}-\d{2}---\d{2}-\d{2}-\d{2}---\d{3}\.json$/;

/**
 * Deletes the oldest search files above the cap.
 *
 * The names sort lexicographically, which for this format is
 * chronologically — no stat() per file is needed. Only files matching
 * the program's own pattern are touched: whatever else a person put in
 * that directory is theirs.
 */
async function pruneSearches(searchesDir: string): Promise<void> {
  let names: string[];
  try {
    names = (await readdir(searchesDir)).filter((n) => SEARCH_FILE.test(n));
  } catch {
    return;
  }
  if (names.length <= KEEP_SEARCHES) return;
  const { unlink } = await import('node:fs/promises');
  for (const name of names.sort().slice(0, names.length - KEEP_SEARCHES)) {
    await unlink(join(searchesDir, name)).catch(() => { /* already gone */ });
  }
}

/** One saved search, as the list of them reports it. */
export interface SearchLogRow {
  /** The file name, which is also the key for reading it back. */
  file: string;
  /** When, taken from the NAME — the name is the clock here. */
  at: string;
  prompt: string;
  sources: number;
}

/** One saved search, read back in full. */
export interface SearchLog extends SearchLogRow {
  items: Array<{ source: string; text: string }>;
}

/**
 * `at` out of the file name, because the name IS the timestamp.
 *
 * 🔴 NOT `stat`: a copy of a workspace carries its own mtimes, and
 * the whole reason the name has this shape is that it sorts
 * chronologically without asking the filesystem anything.
 */
function stampOf(file: string): string {
  const [day = '', time = ''] = file.replace(/\.json$/, '').split('---');
  return `${day} ${time.replace(/-/g, ':')}`;
}

/** The one prompt a log file holds, and its sources. */
function parseLog(raw: string): { prompt: string; items: Array<{ source: string; text: string }> } | null {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!data || typeof data !== 'object') return null;
  const [prompt] = Object.keys(data as Record<string, unknown>);
  if (prompt === undefined) return null;
  const byPath = (data as Record<string, unknown>)[prompt];
  if (!byPath || typeof byPath !== 'object') return null;
  return {
    prompt,
    items: Object.entries(byPath as Record<string, string>)
      .map(([source, text]) => ({ source, text: String(text) })),
  };
}

/**
 * The saved searches, newest first.
 *
 * 🔴 ONLY THIS PROGRAM'S OWN FILES, by the same pattern `pruneSearches`
 * uses — whatever else somebody put in that directory is theirs, and
 * the name is also what comes back from the interface as a key, so the
 * pattern is the guard that keeps `../` out of a path join.
 *
 * Bounded, because the directory holds up to KEEP_SEARCHES of them and
 * a list nobody scrolls past the first screen of does not need 500
 * entries parsed to be drawn.
 */
export async function listSearches(searchesDir: string, limit = 50): Promise<SearchLogRow[]> {
  let names: string[];
  try {
    names = (await readdir(searchesDir)).filter((n) => SEARCH_FILE.test(n));
  } catch (e) {
    // 🔴 ONLY "IT IS NOT THERE" IS AN EMPTY HISTORY. Every other
    // failure — no permission, a file where the directory should be, a
    // disk that went away — used to come back as `[]` as well, and the
    // screen then said "this project has not been searched yet". Four
    // causes, one sentence, and the only true one was the last. The
    // caller is `--searches`, where an error IS the answer.
    if ((e as NodeJS.ErrnoException)?.code !== 'ENOENT') throw e;
    return [];
  }
  const newest = names.sort().reverse().slice(0, Math.max(0, limit));
  const rows: SearchLogRow[] = [];
  for (const file of newest) {
    // ⚠️ ONE unreadable log is skipped and the rest of the list
    // stands. Deliberate, and the opposite of the rule above: there
    // the failure took the whole history with it, here it costs one
    // row of fifty — and `readSearch` says what is wrong with that
    // row the moment somebody opens it.
    const parsed = parseLog(await readFile(join(searchesDir, file), 'utf8').catch(() => ''));
    if (!parsed) continue;
    rows.push({ file, at: stampOf(file), prompt: parsed.prompt, sources: parsed.items.length });
  }
  return rows;
}

/**
 * One saved search in full.
 *
 * `null` means THERE IS NO SUCH LOG — the name is not one this program
 * writes (which is also the guard that keeps `../` out of the join), or
 * the file is gone. 🔴 A log that is THERE and cannot be read or parsed
 * throws instead, because the caller's answer to `null` is "no such
 * search", and saying that about a file somebody is looking at is how a
 * broken log reads as a missing one.
 */
export async function readSearch(searchesDir: string, file: string): Promise<SearchLog | null> {
  if (!SEARCH_FILE.test(file)) return null;
  const path = join(searchesDir, file);
  let raw: string;
  try {
    raw = await readFile(path, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') return null;
    throw e;
  }
  const parsed = parseLog(raw);
  if (!parsed) throw new Error(`the saved search is not readable: ${path}`);
  return {
    file, at: stampOf(file), prompt: parsed.prompt,
    sources: parsed.items.length, items: parsed.items,
  };
}

/**
 * Writing the search history.
 * Structure from the requirements: { "<prompt>": { "<path>": "<result>" } }
 */
export async function writeSearchLog(
  searchesDir: string,
  prompt: string,
  results: Array<{ path: string; text: string }>,
  now = new Date(),
): Promise<string> {
  const byPath: Record<string, string> = {};
  for (const r of results) {
    // One file can yield several chunks — we join them, preserving the
    // ranking order, otherwise part of the results would be lost.
    byPath[r.path] = byPath[r.path] ? `${byPath[r.path]}\n\n---\n\n${r.text}` : r.text;
  }
  const file = join(searchesDir, searchFileName(now));
  await writeFile(file, JSON.stringify({ [prompt]: byPath }, null, 2), 'utf8');
  // After the write, not before: losing the oldest file must never cost
  // the newest one, and a failure to prune is not a failure to search.
  await pruneSearches(searchesDir).catch(() => { /* best effort */ });
  return file;
}
