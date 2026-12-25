// Opening the documents folder in the file manager.
//
// 🔴 WHAT IS TESTABLE HERE IS THE FAILURE, and that is the half that
// matters. The success path hijacks the screen of whoever runs the
// suite — a test that opens Finder is a test nobody runs twice — while
// the reason this module exists at all is in its own header: on Linux
// without a desktop session `xdg-open` EXISTS and FAILS, and reporting
// "opened" there would be a lie. So the check is that a refusal comes
// back as a refusal, with something that says what was tried.

import { test, expect } from 'bun:test';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openFolder } from '../src/cli/open.ts';
import { cmdOpen, EXIT } from '../src/cli/commands.ts';
import { layoutOf } from '../src/cli/workspace.ts';
import type { Embedder } from '../src/cli/types.ts';

const nowhere = '/no/such/directory/ragana-does-not-exist';

test('🔴 a folder that cannot be opened is a refusal, not a silent success', async () => {
  const r = await openFolder(nowhere);
  expect(r.ok).toBe(false);
  // Either the commands were tried and failed, or there were none to
  // try — both have to SAY so, because this is the only signal the
  // caller gets.
  expect(typeof r.error).toBe('string');
  expect(r.error!.length).toBeGreaterThan(0);
  expect(r.command).toBeUndefined();
});

test('the command prints the path even when it could not open it', async () => {
  // A person who is refused still wants the path: they can paste it
  // into a file manager themselves, which is the whole fallback.
  const base = await mkdtemp(join(tmpdir(), 'ragana-open-'));
  const layout = layoutOf(base, 'default');
  // A docsDir that does not exist, so nothing is launched.
  const ctx = {
    layout: { ...layout, docsDir: nowhere },
    flags: {},
    makeEmbedder: (() => { throw new Error('not needed'); }) as unknown as
      (dbFile: string) => Promise<Embedder>,
  };

  const said: string[] = [];
  const log = console.log;
  const err = console.error;
  console.log = (...a: unknown[]) => { said.push(a.join(' ')); };
  console.error = (...a: unknown[]) => { said.push(a.join(' ')); };
  try {
    expect(await cmdOpen(ctx)).toBe(EXIT.error);
  } finally {
    console.log = log;
    console.error = err;
  }
  expect(said.join('\n')).toContain(nowhere);
});
