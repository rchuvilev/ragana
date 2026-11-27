// Projects: a knowledge base, its database, its registry and its search
// history live together under one name.
//
//   ragana/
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

import { mkdir, readdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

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

export interface Projects {
  /** The project used when --project is not given. */
  current: string;
}

export const raganaDir = (base: string): string => join(base, 'ragana');
export const projectsFile = (base: string): string => join(raganaDir(base), 'projects.json');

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
    const current = (data as Projects | null)?.current;
    if (typeof current === 'string' && validateProjectName(current) === null) {
      return { current };
    }
  } catch { /* fall through to the default */ }
  return { current: DEFAULT_PROJECT };
}

export async function saveProjects(base: string, p: Projects): Promise<void> {
  await mkdir(raganaDir(base), { recursive: true });
  await writeFile(projectsFile(base), JSON.stringify(p, null, 2) + '\n', 'utf8');
}

/** Every directory under ragana/ is a project; files (projects.json) are not. */
export async function listProjects(base: string): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(raganaDir(base), { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((e) => e.isDirectory() && validateProjectName(e.name) === null)
    .map((e) => e.name)
    .sort((a, b) => a.localeCompare(b));
}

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

const exists = (path: string): Promise<boolean> =>
  stat(path).then(() => true).catch(() => false);

/**
 * Moves a pre-project workspace into ragana/default/.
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
  const root = raganaDir(base);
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
