// Projects: the names, the list and the migration of an old workspace.
//
// The name check is not a formality: a project name becomes a DIRECTORY
// name, so a separator or '..' would write outside the workspace. That
// is a trust boundary, and it is tested as one.

import { describe, expect, test } from 'bun:test';
import { mkdtemp, mkdir, writeFile, readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DEFAULT_PROJECT, validateProjectName, loadProjects, saveProjects,
  listProjects, raganaDir, projectsFile, migrateFlatWorkspace,
} from '../src/projects.ts';

const work = () => mkdtemp(join(tmpdir(), 'ragana-proj-'));

describe('validateProjectName', () => {
  test('accepts ordinary names', () => {
    for (const name of ['default', 'work', 'Клиенты', 'a-b_c.2026']) {
      expect(validateProjectName(name)).toBeNull();
    }
  });

  test('refuses what cannot be a directory name', () => {
    for (const bad of ['', '  ', '.', '..', '.hidden', 'a/b', 'a\\b', 'a:b', 'a*b', 'a?b']) {
      expect(typeof validateProjectName(bad)).toBe('string');
    }
  });

  test('refuses a name with surrounding spaces', () => {
    // " work" and "work" would be two directories indistinguishable on screen
    expect(typeof validateProjectName(' work')).toBe('string');
    expect(typeof validateProjectName('work ')).toBe('string');
  });
});

describe('projects.json', () => {
  test('a missing file yields the default project', async () => {
    const base = await work();
    expect((await loadProjects(base)).current).toBe(DEFAULT_PROJECT);
  });

  test('a saved choice survives a reread', async () => {
    const base = await work();
    await saveProjects(base, { current: 'work' });
    expect((await loadProjects(base)).current).toBe('work');
    expect(projectsFile(base)).toBe(join(base, 'ragana', 'projects.json'));
  });

  test('a corrupted file yields the default rather than a crash', async () => {
    const base = await work();
    await mkdir(raganaDir(base), { recursive: true });
    await writeFile(projectsFile(base), '{ broken', 'utf8');
    expect((await loadProjects(base)).current).toBe(DEFAULT_PROJECT);
  });

  test('a dangerous name in the file is ignored', async () => {
    // The file is edited by hand; a bad value must not become a path.
    const base = await work();
    await mkdir(raganaDir(base), { recursive: true });
    await writeFile(projectsFile(base), JSON.stringify({ current: '../escape' }), 'utf8');
    expect((await loadProjects(base)).current).toBe(DEFAULT_PROJECT);
  });

  test('the list contains the directories and not projects.json', async () => {
    const base = await work();
    await mkdir(join(raganaDir(base), 'work'), { recursive: true });
    await mkdir(join(raganaDir(base), 'home'), { recursive: true });
    await saveProjects(base, { current: 'work' });
    expect(await listProjects(base)).toEqual(['home', 'work']);
  });

  test('the list of a missing workspace is empty, not an error', async () => {
    expect(await listProjects(join(tmpdir(), 'ragana-nope-' + Date.now()))).toEqual([]);
  });
});

describe('migrateFlatWorkspace', () => {
  test('an old workspace moves into default/ and keeps its contents', async () => {
    const base = await work();
    const old = raganaDir(base);
    await mkdir(join(old, 'knowledgebase', 'sub'), { recursive: true });
    await mkdir(join(old, 'searches'), { recursive: true });
    await writeFile(join(old, 'ragana-db.sqlite'), 'db', 'utf8');
    await writeFile(join(old, 'knowledgebase.json'), '{"filesProcessed":{}}', 'utf8');
    await writeFile(join(old, 'knowledgebase', 'sub', 'a.txt'), 'hello', 'utf8');

    expect(await migrateFlatWorkspace(base)).toBe(true);

    const dest = join(old, DEFAULT_PROJECT);
    expect(await readFile(join(dest, 'knowledgebase', 'sub', 'a.txt'), 'utf8')).toBe('hello');
    expect(await readFile(join(dest, 'ragana-db.sqlite'), 'utf8')).toBe('db');
    expect(await stat(join(dest, 'searches')).then(() => true)).toBe(true);
    // The old locations are gone, so nothing reads them by accident.
    expect(await stat(join(old, 'ragana-db.sqlite')).catch(() => null)).toBeNull();
  });

  test('is idempotent and silent on a new workspace', async () => {
    const base = await work();
    await mkdir(join(raganaDir(base), DEFAULT_PROJECT), { recursive: true });
    expect(await migrateFlatWorkspace(base)).toBe(false);
    expect(await migrateFlatWorkspace(base)).toBe(false);
  });

  test('moves the sqlite side files too', async () => {
    const base = await work();
    const old = raganaDir(base);
    await mkdir(old, { recursive: true });
    await writeFile(join(old, 'ragana-db.sqlite'), 'db', 'utf8');
    await writeFile(join(old, 'ragana-db.sqlite-wal'), 'wal', 'utf8');
    await writeFile(join(old, 'ragana-db.sqlite-shm'), 'shm', 'utf8');

    expect(await migrateFlatWorkspace(base)).toBe(true);
    const dest = join(old, DEFAULT_PROJECT);
    expect(await readFile(join(dest, 'ragana-db.sqlite-wal'), 'utf8')).toBe('wal');
    expect(await readFile(join(dest, 'ragana-db.sqlite-shm'), 'utf8')).toBe('shm');
  });

  test('projects.json is not swept into the project', async () => {
    // It belongs to the workspace, not to a project; moving it would
    // lose the current-project choice on the first upgrade.
    const base = await work();
    await saveProjects(base, { current: DEFAULT_PROJECT });
    await writeFile(join(raganaDir(base), 'ragana-db.sqlite'), 'db', 'utf8');

    expect(await migrateFlatWorkspace(base)).toBe(true);
    expect(await Bun.file(projectsFile(base)).exists()).toBe(true);
  });
});
