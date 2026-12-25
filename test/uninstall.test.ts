// Removing what `--install` wrote.
//
// 🔴 THERE WAS NO WAY TO UNINSTALL AT ALL. Measured 2026-12-25:
// `--uninstall`, `--remove` and `--install none` all exited 2 as
// unknown usage, so the only way to stop the hook was to hand-edit
// settings.json — a file holding hooks and permissions the user put
// there, where a mistake breaks their editor rather than ours. A
// program that writes into somebody else's configuration owes them the
// reverse operation.
//
// 🔴 WHAT MUST SURVIVE IT. Everything that is not ours: other hooks in
// UserPromptSubmit, other events entirely, and every unrelated key.
// That is the whole risk of the feature, so it is a negative control
// in each test rather than a single happy path.
import { test, expect } from 'bun:test';
import { mkdtemp, mkdir, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installClaude, uninstallClaude } from '../src/cli/install.ts';

const FOREIGN = '/usr/bin/their-own-tool --hook';

async function fixture(extra: Record<string, unknown> = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'ragana-uninstall-'));
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'settings.json'), JSON.stringify({
    theme: 'dark',
    permissions: { allow: ['Bash(ls:*)'] },
    hooks: {
      UserPromptSubmit: [{ hooks: [{ type: 'command', command: FOREIGN, timeout: 5 }] }],
      PostToolUse: [{ hooks: [{ type: 'command', command: '/usr/bin/unrelated' }] }],
    },
    ...extra,
  }, null, 2) + '\n');
  return dir;
}

const read = async (dir: string) =>
  JSON.parse(await readFile(join(dir, 'settings.json'), 'utf8'));

const commands = (s: any) =>
  (s.hooks?.UserPromptSubmit ?? []).flatMap((m: any) => m.hooks ?? []).map((h: any) => h.command);

test('uninstall removes our hook and the skill, and says so', async () => {
  const dir = await fixture();
  await installClaude({ claudeDir: dir, project: 'default', command: '/opt/ragana/src/cli/main.ts' });
  expect(commands(await read(dir)).length).toBe(2);

  const res = await uninstallClaude({ claudeDir: dir });
  expect(res.removed.length).toBeGreaterThan(0);
  expect(commands(await read(dir))).toEqual([FOREIGN]);
  expect(await Bun.file(join(dir, 'skills', 'ragana-search', 'SKILL.md')).exists()).toBe(false);
});

test("it leaves every trace of the user's own configuration", async () => {
  const dir = await fixture();
  await installClaude({ claudeDir: dir, project: 'default', command: '/opt/ragana/src/cli/main.ts' });
  await uninstallClaude({ claudeDir: dir });
  const s = await read(dir);
  expect(s.theme).toBe('dark');
  expect(s.permissions).toEqual({ allow: ['Bash(ls:*)'] });
  expect(s.hooks.PostToolUse).toEqual([{ hooks: [{ type: 'command', command: '/usr/bin/unrelated' }] }]);
  expect(commands(s)).toEqual([FOREIGN]);
});

test('a hook from ANOTHER installation is removed too', async () => {
  // The npx case: the copy that installed it is gone, so only a
  // reinstall-from-elsewhere can clean up after it.
  const dir = await fixture();
  const s = await read(dir);
  s.hooks.UserPromptSubmit.push({ hooks: [{ type: 'command', timeout: 15,
    command: '/tmp/x/node_modules/bun/bin/bun run /tmp/x/node_modules/ragana/src/cli/main.ts --hook --project old' }] });
  await writeFile(join(dir, 'settings.json'), JSON.stringify(s, null, 2));

  await uninstallClaude({ claudeDir: dir });
  expect(commands(await read(dir))).toEqual([FOREIGN]);
});

test('uninstalling twice is not an error and changes nothing', async () => {
  const dir = await fixture();
  await installClaude({ claudeDir: dir, project: 'default', command: '/opt/ragana/src/cli/main.ts' });
  await uninstallClaude({ claudeDir: dir });
  const after = await readFile(join(dir, 'settings.json'), 'utf8');
  const res = await uninstallClaude({ claudeDir: dir });
  expect(res.removed).toEqual([]);
  expect(await readFile(join(dir, 'settings.json'), 'utf8')).toBe(after);
});

test('uninstall with nothing installed does not create a settings file', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ragana-empty-'));
  const res = await uninstallClaude({ claudeDir: dir });
  expect(res.removed).toEqual([]);
  expect(await Bun.file(join(dir, 'settings.json')).exists()).toBe(false);
});

test('the empty UserPromptSubmit key is dropped, not left as []', async () => {
  // A user with no hooks of their own must get their file back as it
  // was, not with our scaffolding left behind in it.
  const dir = await mkdtemp(join(tmpdir(), 'ragana-solo-'));
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'settings.json'), JSON.stringify({ theme: 'dark' }, null, 2));
  await installClaude({ claudeDir: dir, project: 'default', command: '/opt/ragana/src/cli/main.ts' });
  await uninstallClaude({ claudeDir: dir });
  const s = await read(dir);
  expect(s.hooks?.UserPromptSubmit).toBeUndefined();
  expect(s.theme).toBe('dark');
});

test('the slash commands are removed as well', async () => {
  const dir = await fixture();
  await mkdir(join(dir, 'commands'), { recursive: true });
  await writeFile(join(dir, 'commands', 'ragana-search.md'), '# ours\n');
  await writeFile(join(dir, 'commands', 'somebody-else.md'), '# theirs\n');
  await uninstallClaude({ claudeDir: dir });
  expect(await Bun.file(join(dir, 'commands', 'ragana-search.md')).exists()).toBe(false);
  expect(await Bun.file(join(dir, 'commands', 'somebody-else.md')).exists()).toBe(true);
});
