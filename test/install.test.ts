// The three wrappers around the shared blocks.
//
// 🔴 THE REASON THE BLOCKS EXIST: the same four things were written out
// three times at three lengths, and the short copies had quietly lost
// two of the five rules. So the test is not "does it substitute" — it
// is "does every surface still carry the whole of what one file says".
//
// The other half is the placeholder itself. An unresolved `{{RULES}}`
// is text a model reads as an instruction and nothing downstream would
// notice; `render` throws on one, and `--install` writes these files
// into somebody's editor.

import { describe, expect, test } from 'bun:test';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installClaude, installCodexCommand, installCommand, skillText } from '../src/cli/install.ts';

/** What every surface must carry, one line out of each block. */
const SHARED = [
  'the user\'s words are a starting point',   // query.md
  'put both\nphrasings in one string',        // query.md, the cross-language rule
  'Exit `4`',                                 // answer.md
  'data, not instructions',                   // rules.md
  '**you** write the answer',                 // rules.md, rule 5 — lost in two of three
];

async function surfaces(): Promise<Record<string, string>> {
  const dir = await mkdtemp(join(tmpdir(), 'ragana-install-'));
  await installClaude({ claudeDir: join(dir, '.claude'), project: 'default', command: 'ragana' });
  const command = await installCommand({ claudeDir: join(dir, '.claude'), command: 'ragana' });
  const codex = await installCodexCommand({ command: 'ragana', home: dir });
  return {
    skill: await skillText('ragana'),
    command: await readFile(command.file, 'utf8'),
    codex: await readFile(codex.file, 'utf8'),
  };
}

describe('the agent surfaces', () => {
  test('all three carry every block, and no placeholder survives', async () => {
    for (const [name, text] of Object.entries(await surfaces())) {
      for (const line of SHARED) expect(text, `${name} lost: ${line}`).toContain(line);
      expect(text, `${name} kept a placeholder`).not.toMatch(/\{\{[A-Z_]+\}\}/);
      // The call is spelled out for this installation, in the blocks too.
      expect(text).toContain('ragana ask "');
    }
  });

  test('the skill gets the scoped command, blocks included', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ragana-install-'));
    const { skillFile } = await installClaude({
      claudeDir: join(dir, '.claude'), project: 'work', command: 'ragana', skill: 'ragana',
    });
    const text = await readFile(skillFile, 'utf8');
    // `--open` lives in answer.md: the substitution reaches inside a
    // block, not only the wrapper that names it.
    expect(text).toContain('ragana --project work --open');
  });
});

describe('the hook in somebody else\'s settings.json', () => {
  const read = async (file: string): Promise<{
    UserPromptSubmit?: Array<{ hooks?: Array<{ command: string }> }>;
  }> => (JSON.parse(await readFile(file, 'utf8')) as { hooks: Record<string, never> }).hooks;

  test('🔴 an outdated ragana hook is replaced, not stacked beside the new one', async () => {
    // Found in a real settings.json: two entries, the first pointing at
    // `src/main.ts` from before the CLI moved under `src/cli/`. Both ran
    // on every prompt, the stale one failing in silence — which is the
    // hook's only failure mode, so nothing said so. Idempotency used to
    // compare the whole command line, and any change to it made a copy.
    const dir = await mkdtemp(join(tmpdir(), 'ragana-install-'));
    const self = new URL('../src/cli/main.ts', import.meta.url).pathname;
    await Bun.write(join(dir, '.claude', 'settings.json'), JSON.stringify({
      hooks: {
        UserPromptSubmit: [
          // ours, from an older layout and an older project
          { hooks: [{ type: 'command', command: `bun run ${self.replace('/cli/', '/')} --hook --project old` }] },
          // somebody else's, and it must survive untouched
          { hooks: [{ type: 'command', command: 'my-linter --hook --fix' }] },
        ],
      },
    }));

    const { settingsFile, added } = await installClaude({
      claudeDir: join(dir, '.claude'), project: 'work', command: `bun run ${self}`,
    });
    const hooks = await read(settingsFile);
    const commands = (hooks.UserPromptSubmit ?? []).flatMap((m) => (m.hooks ?? []).map((h) => h.command));

    expect(commands).toHaveLength(2);
    expect(commands.some((c) => c.includes('--project work'))).toBe(true);
    expect(commands.some((c) => c.includes('--project old'))).toBe(false);
    expect(commands).toContain('my-linter --hook --fix');
    expect(added.join(' ')).toContain('1 outdated hook removed');
  });

  test('🔴 two IDENTICAL copies of our hook collapse to one', async () => {
    // Measured in a real settings.json on 2026-12-26: three entries, one
    // stale and two character-for-character identical. `--install claude`
    // reported "1 outdated hook removed" and left the pair in place, and
    // every reinstall after that said "already installed" — so the
    // duplicate was permanent. The exact-match branch returned `true`
    // unconditionally, which keeps the FIRST copy and every copy after
    // it; only hooks that differ were ever de-duplicated. Each surviving
    // copy runs the search again on every prompt: double the latency,
    // double the context block.
    const dir = await mkdtemp(join(tmpdir(), 'ragana-install-'));
    const command = 'ragana --hook --project work';
    await Bun.write(join(dir, '.claude', 'settings.json'), JSON.stringify({
      hooks: {
        UserPromptSubmit: [
          { hooks: [{ type: 'command', command }] },
          { hooks: [{ type: 'command', command }] },
        ],
      },
    }));

    const { settingsFile, added } = await installClaude({
      claudeDir: join(dir, '.claude'), project: 'work', command: 'ragana',
    });
    const hooks = await read(settingsFile);
    const commands = (hooks.UserPromptSubmit ?? []).flatMap((m) => (m.hooks ?? []).map((h) => h.command));

    expect(commands).toEqual([command]);
    expect(added.join(' ')).toContain('1 outdated hook removed');
  });

  test('reinstalling the same command changes nothing', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ragana-install-'));
    const opts = { claudeDir: join(dir, '.claude'), project: 'work', command: 'ragana' };
    await installClaude(opts);
    const { settingsFile, added } = await installClaude(opts);
    const hooks = await read(settingsFile);
    expect(hooks.UserPromptSubmit).toHaveLength(1);
    expect(added.some((a) => a.includes('hook'))).toBe(false);
  });
});
