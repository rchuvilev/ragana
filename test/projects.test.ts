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
  DEFAULT_PROJECT, listProjects, loadProjects, migrateFlatWorkspace, migrateLegacyWorkspace, projectsDir, projectsFile, resolveProject, storeDir, saveProjects, validateProjectName,
} from '../src/cli/projects.ts';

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
    expect(projectsFile(base)).toBe(join(base, 'projects', 'projects.json'));
  });

  test('a corrupted file yields the default rather than a crash', async () => {
    const base = await work();
    await mkdir(projectsDir(base), { recursive: true });
    await writeFile(projectsFile(base), '{ broken', 'utf8');
    expect((await loadProjects(base)).current).toBe(DEFAULT_PROJECT);
  });

  test('a dangerous name in the file is ignored', async () => {
    // The file is edited by hand; a bad value must not become a path.
    const base = await work();
    await mkdir(projectsDir(base), { recursive: true });
    await writeFile(projectsFile(base), JSON.stringify({ current: '../escape' }), 'utf8');
    expect((await loadProjects(base)).current).toBe(DEFAULT_PROJECT);
  });

  test('the list contains the directories and not projects.json', async () => {
    const base = await work();
    await mkdir(join(projectsDir(base), 'work'), { recursive: true });
    await mkdir(join(projectsDir(base), 'home'), { recursive: true });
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
    const old = projectsDir(base);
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
    await mkdir(join(projectsDir(base), DEFAULT_PROJECT), { recursive: true });
    expect(await migrateFlatWorkspace(base)).toBe(false);
    expect(await migrateFlatWorkspace(base)).toBe(false);
  });

  test('moves the sqlite side files too', async () => {
    const base = await work();
    const old = projectsDir(base);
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
    await writeFile(join(projectsDir(base), 'ragana-db.sqlite'), 'db', 'utf8');

    expect(await migrateFlatWorkspace(base)).toBe(true);
    expect(await Bun.file(projectsFile(base)).exists()).toBe(true);
  });
});

describe('migrateLegacyWorkspace', () => {
  test('🔴 a ragana/ workspace moves to projects/ with its index', async () => {
    // Without this an upgrade reads as "nothing is indexed", and a real
    // base costs tens of minutes to build again.
    const base = await work();
    const old = join(base, 'ragana', DEFAULT_PROJECT);
    await mkdir(old, { recursive: true });
    await writeFile(join(old, 'ragana-db.sqlite'), 'db', 'utf8');

    expect(await migrateLegacyWorkspace(base)).toBe(true);
    expect(await readFile(join(projectsDir(base), DEFAULT_PROJECT, 'ragana-db.sqlite'), 'utf8'))
      .toBe('db');
    expect(await stat(join(base, 'ragana')).catch(() => null)).toBeNull();
  });

  test('🔴 a CHECKOUT called ragana/ is left exactly where it is', async () => {
    // This ate a repository. `npx ragana` run in a folder that holds
    // a directory called `ragana` — which is where anyone working ON
    // the program runs it from — renamed that directory to
    // temp/projects. The repo then WAS the projects directory, so
    // `src` and `node_modules` showed up in the interface as projects
    // with 0 files, and the TUI, which spawns the CLI for every
    // refresh, repeated the move on each one. A name is not evidence.
    const base = await work();
    const repo = join(base, 'ragana');
    await mkdir(join(repo, 'src', 'cli'), { recursive: true });
    await mkdir(join(repo, 'node_modules', 'ink'), { recursive: true });
    await mkdir(join(repo, '.git'), { recursive: true });
    await writeFile(join(repo, 'package.json'), '{"name":"ragana"}', 'utf8');
    await writeFile(join(repo, 'src', 'cli', 'main.ts'), '// entry', 'utf8');

    expect(await migrateLegacyWorkspace(base)).toBe(false);
    expect(await readFile(join(repo, 'package.json'), 'utf8')).toBe('{"name":"ragana"}');
    expect(await stat(projectsDir(base)).catch(() => null)).toBeNull();
  });

  test('a workspace is recognised by what is IN it, in either shape', async () => {
    // Flat (pre-project) and per-project layouts both lived under
    // `ragana/`, so both still have to move.
    const flat = await work();
    await mkdir(join(flat, 'ragana', 'knowledgebase'), { recursive: true });
    expect(await migrateLegacyWorkspace(flat)).toBe(true);

    const registry = await work();
    await mkdir(join(registry, 'ragana'), { recursive: true });
    await writeFile(join(registry, 'ragana', 'projects.json'), '{"current":"work"}', 'utf8');
    expect(await migrateLegacyWorkspace(registry)).toBe(true);
  });

  test('🔴 the 1.0.x temp/projects/ moves too, under the base and under the cwd', async () => {
    // The layout every installed copy has. It hung off the WORKING
    // DIRECTORY, because that is what the base used to be — so both
    // places are looked in, or an upgrade reads as an empty index for
    // everyone who did not pass --home.
    const underBase = await work();
    await mkdir(join(underBase, 'temp', 'projects', 'Work'), { recursive: true });
    await writeFile(
      join(underBase, 'temp', 'projects', 'projects.json'), '{"current":"Work"}', 'utf8',
    );
    expect(await migrateLegacyWorkspace(underBase)).toBe(true);
    expect(await readFile(projectsFile(underBase), 'utf8')).toBe('{"current":"Work"}');

    // The same workspace, but the base is the DEFAULT one while the
    // person stands in the folder they used to run `npx ragana` in.
    // That is the upgrade path almost everyone takes.
    const cwd = await work();
    const store = await work();
    await mkdir(join(cwd, 'temp', 'projects', 'Work'), { recursive: true });
    await writeFile(
      join(cwd, 'temp', 'projects', 'projects.json'), '{"current":"Work"}', 'utf8',
    );
    const wasCwd = process.cwd();
    const wasStore = process.env.RAGANA_STORE;
    try {
      process.env.RAGANA_STORE = store;
      process.chdir(cwd);
      expect(await migrateLegacyWorkspace(storeDir())).toBe(true);
      expect(await readFile(projectsFile(store), 'utf8')).toBe('{"current":"Work"}');
      expect(await stat(join(cwd, 'temp', 'projects')).catch(() => null)).toBeNull();
    } finally {
      process.chdir(wasCwd);
      if (wasStore === undefined) delete process.env.RAGANA_STORE;
      else process.env.RAGANA_STORE = wasStore;
    }
  });

  test('🔴 an EXPLICIT base never reaches into the working directory', async () => {
    // The cwd is only searched for the default base, and the test
    // suite is the reason. Every test that builds a workspace hands a
    // fresh temp directory to a migration while the cwd is a CHECKOUT
    // — which on a developer's machine still has `temp/projects` in
    // it. Searched unconditionally, one `npm test` would rename their
    // real workspace into /tmp and the teardown would delete it.
    const cwd = await work();
    const base = await work();
    await mkdir(join(cwd, 'temp', 'projects', 'Work'), { recursive: true });
    const was = process.cwd();
    try {
      process.chdir(cwd);
      expect(await migrateLegacyWorkspace(base)).toBe(false);
    } finally {
      process.chdir(was);
    }
    expect(await stat(join(cwd, 'temp', 'projects', 'Work')).then(() => true)).toBe(true);
  });

  test('an existing projects/ is never overwritten', async () => {
    const base = await work();
    await mkdir(join(base, 'ragana'), { recursive: true });
    await mkdir(projectsDir(base), { recursive: true });
    await writeFile(join(projectsDir(base), 'keep.txt'), 'new', 'utf8');

    expect(await migrateLegacyWorkspace(base)).toBe(false);
    expect(await readFile(join(projectsDir(base), 'keep.txt'), 'utf8')).toBe('new');
  });

  test('nothing to move is not an error', async () => {
    expect(await migrateLegacyWorkspace(await work())).toBe(false);
  });
});

test('🔴 a remembered project that is gone adopts the only one there is', async () => {
  // projects.json can name a project that no longer exists: renamed,
  // deleted while another was current, restored from a copy. Creating
  // it reads as "my base vanished" while the real one sits untouched
  // next to it — observed three times in one session.
  const base = await mkdtemp(join(tmpdir(), 'resolve-'));
  const dir = join(base, 'projects');
  await mkdir(join(dir, 'Work'), { recursive: true });
  await writeFile(join(dir, 'projects.json'), JSON.stringify({ current: 'default' }), 'utf8');

  expect(await resolveProject(base)).toBe('Work');
  // Saved, so the next command agrees rather than resolving again.
  expect(JSON.parse(await readFile(join(dir, 'projects.json'), 'utf8')).current).toBe('Work');
});

test('🔴 two projects are not guessed between, and zero is a first run', async () => {
  const base = await mkdtemp(join(tmpdir(), 'resolve2-'));
  const dir = join(base, 'projects');
  await mkdir(join(dir, 'Work'), { recursive: true });
  await mkdir(join(dir, 'Home'), { recursive: true });
  await writeFile(join(dir, 'projects.json'), JSON.stringify({ current: 'default' }), 'utf8');
  // Acting on documents nobody chose is worse than an empty project.
  expect(await resolveProject(base)).toBe('default');

  const fresh = await mkdtemp(join(tmpdir(), 'resolve3-'));
  expect(await resolveProject(fresh)).toBe('default');
});

test('an existing remembered project is left alone', async () => {
  const base = await mkdtemp(join(tmpdir(), 'resolve4-'));
  const dir = join(base, 'projects');
  await mkdir(join(dir, 'Work'), { recursive: true });
  await mkdir(join(dir, 'Home'), { recursive: true });
  await writeFile(join(dir, 'projects.json'), JSON.stringify({ current: 'Home' }), 'utf8');
  expect(await resolveProject(base)).toBe('Home');
});
