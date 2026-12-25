// The state the interface runs on, without an interface.
//
// These three used to be covered through the window's component tests;
// the window is gone and the rules are not, so they are checked
// directly. All of them are rules a screen cannot see being broken: a
// progress line parsed as JSON, an exit code read as a failure, a
// log that <Static> would reprint if it were ever rewritten.

import { expect, test } from 'bun:test';
import { makeCollector, parseJson, plain } from '../src/app/bridge/bridge.logic.ts';
import { reduce } from '../src/app/app/app.logic.ts';
import { INITIAL_STATE } from '../src/app/app/app.consts.ts';
import { EXIT } from '../src/app/bridge/bridge.consts.ts';
import { EXIT as CLI_EXIT } from '../src/cli/commands.ts';

test('🔴 a progress line never reaches stdout', () => {
  const seen: string[] = [];
  const c = makeCollector((line) => seen.push(line));
  c.out('\x01indexing 3/10\n{"files":2}\n');
  const result = c.done(0);
  expect(seen).toEqual(['indexing 3/10']);
  expect(JSON.parse(result.stdout)).toEqual({ files: 2 });
});

test('the colours the CLI prints anyway are stripped', () => {
  expect(plain('\x1b[32mdeleted: work\x1b[0m')).toBe('deleted: work');
});

test('an empty index is an answer, not a failure', async () => {
  const r = await parseJson({ code: 3, stdout: '', stderr: '' });
  expect(r.data).toBeNull();
  expect(r.message).toContain('index is empty');
});

test('🔴 exit code 4 means nothing matched, and carries no error', async () => {
  const r = await parseJson({ code: 4, stdout: '', stderr: '' });
  expect(r.message).toBe('');
  expect(r.code).toBe(4);
});

test('a real failure keeps the CLI\'s own words', async () => {
  const r = await parseJson({ code: 1, stdout: '', stderr: 'no such project\n' });
  expect(r.message).toBe('no such project');
});

test('🔴 the log only ever grows, and the next command does not erase it', () => {
  // <Static> renders an item once and counts what it has seen, so a
  // log that shrank or reordered would reprint the whole session into
  // the scrollback. What a command said also has to outlive it: a run
  // takes minutes and a person looks away.
  const said = reduce(INITIAL_STATE, { type: 'log', text: 'deleted: work', tone: 'ok' });
  const busy = reduce(said, { type: 'busy', progress: 'searching…' });
  expect(busy.printed).toEqual(said.printed);
  const next = reduce(busy, { type: 'log', text: 'nothing matched', tone: 'dim' });
  expect(next.printed.map((e) => e.kind)).toEqual(['log', 'log']);
  expect(reduce(next, { type: 'idle' }).progress).toBe('');
});

test('🔴 clearing the results area is not something that happened', () => {
  // Every action clears it before running. An empty entry per command
  // would be a blank line in the scrollback per command.
  const cleared = reduce(INITIAL_STATE, {
    type: 'results', results: { kind: 'none' }, summary: '',
  });
  expect(cleared.printed).toEqual([]);
  const answered = reduce(cleared, {
    type: 'results', results: { kind: 'block', text: 'a block' }, summary: '1 hit',
  });
  expect(answered.printed).toEqual([{ kind: 'block', text: 'a block' }]);
});

test('🔴 the screen reads the CLI\'s own exit codes', () => {
  // Two tables describe the same contract: the CLI's full one and the
  // two codes the state treats as answers. The state does not import a
  // bun-only module for two numbers — so this is what keeps them equal.
  expect(EXIT.notFound).toBe(CLI_EXIT.notFound);
  expect(EXIT.emptyIndex).toBe(CLI_EXIT.emptyIndex);
});
