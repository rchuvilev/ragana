// Projects: a knowledge base, its database, its registry and its search
// history live together under one name.
//
//   ~/.ragana/projects/
//     projects.json          {"current": "default"}
//     <project>/
//       ragana-db.sqlite
//       knowledgebase/
//       knowledgebase.json
//       searches/
//
// WHY A LEVEL AND NOT SEVERAL WORKSPACES: the alternative was one
// workspace per copy of the binary (--home), which made two knowledge
// bases mean two copies of a 520 MB executable — and left the TUI with
// nothing to switch between them with.
//
// 🔴 A PROJECT NAME IS A DIRECTORY NAME, so it is validated at the
// boundary rather than sanitised: "../escape" must be a refusal, not a
// quietly rewritten path. The same check guards the value read back
// from projects.json, which is a hand-editable file.

import { mkdir, readdir, readFile, rename, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { writeAtomic } from './atomic.ts';

export const DEFAULT_PROJECT = 'default';

/**
 * Windows forbids these in a name. We forbid them everywhere, so a
 * workspace copied from a Mac to a Windows machine keeps working — the
 * tool travels with its data, that is the point of the layout.
 */
const FORBIDDEN = /[\\/:*?"<>|\x00-\x1f]/;

/** @returns an error message, or null when the name may become a directory. */
export function validateProjectName(name: string): string | null {
  if (name !== name.trim()) {
    return `the project name has surrounding spaces: ${JSON.stringify(name)}`;
  }
  if (name === '') return 'the project name is empty';
  if (name === '.' || name === '..') return `"${name}" is not a name`;
  if (name.startsWith('.')) return 'a project name cannot start with a dot';
  if (FORBIDDEN.test(name)) return `forbidden characters in the name: ${JSON.stringify(name)}`;
  if (name.length > 64) return 'the project name is longer than 64 characters';
  return null;
}

export const ASR_MODELS = ['tiny', 'base', 'small'] as const;
export type AsrModel = (typeof ASR_MODELS)[number];

/**
 * What a project remembers about indexing.
 *
 * 🔴 THESE ARE PROPERTIES OF THE CORPUS, NOT OF A RUN. Which languages
 * the scans are in does not change between two `--index` calls, and a
 * person who had to retype it every time would sooner or later index a
 * German archive as `rus+eng` and never find out. So the panel writes
 * them here the moment they change and every later run — from the
 * interface or from a terminal — starts from them; a flag still wins
 * for one run without being remembered.
 *
 * Per PROJECT and not per workspace, for the same reason: two bases
 * have two sets of languages.
 */
export interface IndexSettings {
  /** Transcribe audio and video. */
  media: boolean;
  asr: AsrModel;
  /** OCR languages, e.g. `deu+eng`. Empty means the command's own. */
  lang: string;
}

/**
 * 🔴 THE ONLY PLACE THESE DEFAULTS EXIST. `--index` reads them through
 * `loadIndexSettings`, the interface renders them out of
 * `--status --json`, and neither spells a value of its own — a second
 * copy is how a panel comes to show something the command does not do.
 */
export const DEFAULT_INDEX_SETTINGS: IndexSettings = {
  media: true,
  asr: 'base',
  lang: '',
};

export interface Projects {
  /** The project used when --project is not given. */
  current: string;
  /** Per-project indexing settings, by project name. */
  settings?: Record<string, IndexSettings>;
}

/** A hand-editable file: anything unrecognised falls back to the default. */
function readSettings(value: unknown): IndexSettings {
  const v = (value ?? {}) as Partial<IndexSettings>;
  return {
    media: typeof v.media === 'boolean' ? v.media : DEFAULT_INDEX_SETTINGS.media,
    asr: ASR_MODELS.includes(v.asr as AsrModel) ? v.asr as AsrModel : DEFAULT_INDEX_SETTINGS.asr,
    lang: typeof v.lang === 'string' ? v.lang : DEFAULT_INDEX_SETTINGS.lang,
  };
}

/**
 * Where the knowledge bases live: `projects/` under the base, which is
 * `~/.ragana` unless RAGANA_HOME or --home says otherwise.
 *
 * 🔴 DEFINED ONCE. workspace.ts used to join `base + 'ragana'` itself,
 * so the name of the directory existed in two files — and a rename had
 * to be made in both or one of them would quietly read an empty
 * workspace. Everything that needs the path imports it from here.
 *
 * The `temp/` level this used to sit under is gone with the move out
 * of the working directory: it existed because `temp/` is the one
 * directory the repository ignores wholesale, which is a fact about
 * the repository and not about a user's machine.
 */
export const projectsDir = (base: string): string => join(base, 'projects');

/**
 * `~/.ragana` — the one place a machine keeps what it fetched, and the
 * default base.
 *
 * 🔴 NOT MOVED BY `RAGANA_HOME`, which is the difference from
 * `baseDir`. The models belong to the MACHINE and the projects to a
 * person's choice of workspace: a store that followed the variable
 * would fetch 520 MB again for every isolated base — the npx bill this
 * layout exists to stop paying — and would make `--home /tmp/scratch`,
 * which is what the e2e does, look like an unprepared machine.
 *
 * It lives here rather than next to `baseDir` in workspace.ts for a
 * dull reason: workspace.ts imports this file, so the other direction
 * would be a cycle. The path vocabulary is defined here.
 *
 * `RAGANA_STORE` moves it, for a machine whose $HOME is small — and
 * for the one test that can exercise the cwd migration, which has to
 * be able to point the default base somewhere harmless.
 */
export const storeDir = (): string =>
  (process.env.RAGANA_STORE ? absolute(process.env.RAGANA_STORE) : join(homedir(), '.ragana'));

/**
 * A leading `~` means the home directory, and a path means the same
 * thing wherever it is read from.
 *
 * 🔴 THE SHELL IS NOT ALWAYS THERE TO DO IT, and that cost a knowledge
 * base. A terminal expands `~/docs` before this program sees it, so
 * the command line never meets a tilde — but the interface's field is
 * not a shell: `~/.claude` typed into it arrived literally, became
 * `<the child's cwd>/~/.claude` under `resolve()`, and the command
 * answered "no such path" into a scrollback nobody was watching. Two
 * links their owner believed were added.
 *
 * 🔴 AND RELATIVE IS RESOLVED AT THE BOUNDARY, for the same kind of
 * reason one layer up: `--home` and `RAGANA_STORE` are handed to the
 * CHILDREN this program spawns (see scopeToHome), and a child is free
 * to have a different working directory — so a relative base would
 * name a different workspace in the parent and in the child. Absolute
 * once, here, and it cannot.
 *
 * ⚠️ The price is that a file literally NAMED `~` cannot be reached by
 * that name; `./~` still gets there, and a shell cannot pass the other
 * one either.
 */
export const expandHome = (path: string): string =>
  (path === '~' || path.startsWith('~/') ? homedir() + path.slice(1) : path);

/** What this file means by a path: `~` expanded, and never relative. */
export const absolute = (path: string): string => resolve(expandHome(path));
export const projectsFile = (base: string): string => join(projectsDir(base), 'projects.json');

const exists = (path: string): Promise<boolean> =>
  stat(path).then(() => true).catch(() => false);

/**
 * What a pre-project workspace had at the top level.
 *
 * projects.json is deliberately absent: it belongs to the workspace and
 * not to a project, and sweeping it in would lose the current-project
 * choice on the very first upgrade.
 */
const FLAT_ENTRIES = [
  'ragana-db.sqlite',
  'ragana-db.sqlite-wal',
  'ragana-db.sqlite-shm',
  'knowledgebase',
  'knowledgebase.json',
  'searches',
];


/**
 * Is this directory a workspace, or merely something with the name?
 *
 * 🔴 WITHOUT THIS THE MIGRATION ATE A GIT CHECKOUT. `npx ragana` run
 * in a folder that contains a directory called `ragana` — which is
 * exactly where anyone working ON the program runs it from — renamed
 * that directory to `temp/projects`. The repository then WAS the
 * projects directory: every folder in it (`src`, `node_modules`)
 * appeared in the interface as a project with 0 files, and the TUI,
 * which spawns the CLI for every refresh, repeated the move on each
 * one and buried the checkout a level deeper each time. Nothing was
 * deleted, and that is the only reason it was recoverable.
 *
 * A NAME IS NOT EVIDENCE. What a pre-project workspace actually has
 * is its database, its documents folder or its registry — so one of
 * those must be there before anything is renamed.
 */
async function looksLikeWorkspace(dir: string): Promise<boolean> {
  // A workspace that predates projects has them at the top…
  for (const name of FLAT_ENTRIES) {
    if (await exists(join(dir, name))) return true;
  }
  // …and one that already had projects has the registry, or a
  // project directory holding them. Both shapes lived under
  // `ragana/`, so both have to be recognised or the migration this
  // guards would stop doing its job.
  if (await exists(join(dir, 'projects.json'))) return true;
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return false;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    for (const name of FLAT_ENTRIES) {
      if (await exists(join(dir, entry.name, name))) return true;
    }
  }
  return false;
}

/**
 * Everywhere the knowledge bases have lived, newest layout first.
 *
 * Both old layouts hung off the WORKING DIRECTORY, because that is
 * what the base used to be. So each is looked for under the base —
 * which is where an explicit `--home` put it — and, for the DEFAULT
 * base only, under the cwd, which is where everyone else's is.
 *
 * 🔴 THE CWD IS SCANNED ONLY FOR `~/.ragana`, and the reason is the
 * test suite rather than a user: every test that builds a workspace
 * hands `ensureWorkspace` a fresh temp directory while the cwd is a
 * CHECKOUT, which on a developer's machine still has `temp/projects`
 * in it. Scanned unconditionally, one `npm test` would rename their
 * real workspace into /tmp and the teardown would delete it. An
 * explicit base means an explicit answer about where to look.
 */
function legacyDirs(base: string): string[] {
  const cwd = process.cwd();
  return [...new Set([
    join(base, 'temp', 'projects'),   // 1.0.x
    join(base, 'ragana'),             // before temp/projects
    ...(base === storeDir() ? [join(cwd, 'temp', 'projects'), join(cwd, 'ragana')] : []),
  ])];
}

/**
 * Moves a workspace from an older layout to where it is now looked for.
 *
 * A rename and nothing else: every path inside is relative to the
 * project directory, and `--add`'s symlinks point at absolute paths
 * outside it. Without this an upgrade reads as "nothing is indexed",
 * and re-indexing a real base costs tens of minutes.
 *
 * 🔴 A FAILED MOVE IS LOUD. The destination is in $HOME and the source
 * may not be — a workspace on an external volume cannot be renamed
 * across devices — and the quiet alternative, carrying on with a fresh
 * empty project, is indistinguishable from "my base vanished".
 */
export async function migrateLegacyWorkspace(base: string): Promise<boolean> {
  const to = projectsDir(base);
  if (await exists(to)) return false;
  for (const from of legacyDirs(base)) {
    if (!(await exists(from))) continue;
    // 🔴 The name alone is not enough — see `looksLikeWorkspace`.
    if (!(await looksLikeWorkspace(from))) continue;
    await mkdir(dirname(to), { recursive: true });
    try {
      await rename(from, to);
    } catch (e) {
      throw new Error(
        `the workspace could not be moved to ${to}: ${(e as Error).message}\n`
        + `  move it by hand:  mv ${JSON.stringify(from)} ${JSON.stringify(to)}`,
      );
    }
    return true;
  }
  return false;
}

/**
 * Renaming a project: the directory IS the name.
 *
 * 🔴 The current choice follows the rename. projects.json holds a name,
 * not an inode, so without this the next command would create an empty
 * project under the old name and the renamed one would look lost.
 *
 * @returns an error message, or null when it was renamed.
 */
export async function renameProject(
  base: string, from: string, to: string,
): Promise<string | null> {
  const problem = validateProjectName(to);
  if (problem) return problem;
  if (from === to) return null;
  if (!(await exists(join(projectsDir(base), from)))) return `no such project: ${from}`;
  if (await exists(join(projectsDir(base), to))) return `already exists: ${to}`;
  await rename(join(projectsDir(base), from), join(projectsDir(base), to));
  const { current, settings } = await loadProjects(base);
  // The settings are keyed by name, so they travel with it — left
  // behind they would be a stale entry that a project created under
  // the old name later inherits.
  const moved = settings?.[from];
  await saveProjects(base, {
    ...(current === from ? { current: to } : {}),
    ...(moved ? { settings: dropKey({ ...settings, [to]: moved }, from) } : {}),
  });
  return null;
}

/** A copy without one key — a project that is gone keeps no settings. */
const dropKey = <T>(bag: Record<string, T>, key: string): Record<string, T> => {
  const { [key]: _gone, ...rest } = bag;
  return rest;
};

/** Forgets what a deleted project remembered. */
export async function forgetIndexSettings(base: string, project: string): Promise<void> {
  const { settings } = await loadProjects(base);
  if (!settings?.[project]) return;
  await saveProjects(base, { settings: dropKey(settings, project) });
}

/**
 * Reading the choice.
 *
 * A missing, corrupted or dangerous value yields the default: losing
 * which project was selected is an inconvenience, refusing to start is
 * a defect.
 */
export async function loadProjects(base: string): Promise<Projects> {
  try {
    const data = JSON.parse(await readFile(projectsFile(base), 'utf8')) as unknown;
    const { current, settings } = (data ?? {}) as Projects;
    if (typeof current === 'string' && validateProjectName(current) === null) {
      return settings && typeof settings === 'object'
        ? { current, settings }
        : { current };
    }
  } catch { /* fall through to the default */ }
  return { current: DEFAULT_PROJECT };
}

/** What this project remembers about indexing, or the defaults. */
export async function loadIndexSettings(
  base: string, project: string,
): Promise<IndexSettings> {
  const { settings } = await loadProjects(base);
  return readSettings(settings?.[project]);
}

/** Remembers them for this project, leaving every other project alone. */
export async function saveIndexSettings(
  base: string, project: string, s: IndexSettings,
): Promise<void> {
  const { settings } = await loadProjects(base);
  await saveProjects(base, { settings: { ...settings, [project]: readSettings(s) } });
}

/**
 * Which project a command without `--project` works in.
 *
 * 🔴 A REMEMBERED NAME THAT NO LONGER EXISTS ADOPTS THE ONLY ONE
 * THERE IS, instead of creating it. `projects.json` can name a
 * project that is gone — it was renamed, it was deleted while
 * another was current, the file was restored from a copy — and
 * `ensureWorkspace` would then CREATE an empty one under that name
 * and answer every question from it. On a workspace with exactly one
 * project that reads as "my base vanished", and the real one is
 * sitting right next to it untouched.
 *
 * Only with exactly one. Two or more and there is nothing to adopt:
 * guessing between them would be worse than the empty project,
 * because it would act on documents nobody chose. Zero is a first
 * run, where creating the default is the right answer.
 *
 * The adoption is SAVED, so the next command agrees with this one
 * rather than resolving it again from a file that still says
 * otherwise.
 */
export async function resolveProject(base: string): Promise<string> {
  const { current } = await loadProjects(base);
  const existing = await listProjects(base);
  if (existing.length === 0 || existing.includes(current)) return current;
  const only = existing.length === 1 ? existing[0] : undefined;
  if (only === undefined) return current;
  await saveProjects(base, { current: only });
  return only;
}

/**
 * Writes part of the file, keeping the rest.
 *
 * 🔴 A PATCH AND NOT A REPLACEMENT. Every caller but one passes only
 * `{current}`, and the file also holds the per-project indexing
 * settings — written whole, each `--project` would erase the languages
 * somebody had set, on an ordinary command that says nothing about
 * them.
 */
export async function saveProjects(base: string, p: Partial<Projects>): Promise<void> {
  await mkdir(projectsDir(base), { recursive: true });
  const merged = { ...await loadProjects(base), ...p };
  // Atomically: a torn projects.json reads as "no current project" and
  // silently moves every later command to the default one.
  await writeAtomic(projectsFile(base), JSON.stringify(merged, null, 2) + '\n');
}

/** Every directory under projects/ is a project; files (projects.json) are not. */
export async function listProjects(base: string): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(projectsDir(base), { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((e) => e.isDirectory() && validateProjectName(e.name) === null)
    .map((e) => e.name)
    .sort((a, b) => a.localeCompare(b));
}



/**
 * Moves a pre-project workspace into its default/ project.
 *
 * Nothing inside breaks: the registry's keys and chunk.path are
 * relative to knowledgebase, and the symlinks --add creates point at
 * absolute paths outside the workspace. So this is a rename of six
 * entries, not a rewrite of the index.
 *
 * An entry whose destination already exists is LEFT ALONE rather than
 * merged: that state means an interrupted migration, and silently
 * merging two knowledge bases would be a far worse outcome than two
 * visible directories.
 *
 * @returns true when something was moved.
 */
export async function migrateFlatWorkspace(base: string): Promise<boolean> {
  const root = projectsDir(base);
  const dest = join(root, DEFAULT_PROJECT);

  const present: string[] = [];
  for (const name of FLAT_ENTRIES) {
    if (await exists(join(root, name)) && !(await exists(join(dest, name)))) {
      present.push(name);
    }
  }
  if (present.length === 0) return false;

  await mkdir(dest, { recursive: true });
  for (const name of present) {
    await rename(join(root, name), join(dest, name));
  }
  return true;
}
