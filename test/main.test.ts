// Argument parsing — the part of the program every command depends on.
//
// 🔴 A TYPO IN A FLAG MUST NOT silently start another mode: `--serch`
// used to fall through to the TUI and wait for keyboard input, which
// read as a hang. Hence the `unknown` list rather than a guess.

import { describe, expect, test } from 'bun:test';
import { parseArgs } from '../src/cli/main.ts';
import { capPerFile } from '../src/cli/search.ts';

describe('parseArgs: projects', () => {
  test('--project takes a value and does not become the action', () => {
    const a = parseArgs(['--project', 'work', '--search', 'question']);
    expect(a.action).toBe('search');
    expect(a.flags.project).toBe('work');
    expect(a.prompt).toBe('question');
  });

  test('--projects is an action', () => {
    expect(parseArgs(['--projects']).action).toBe('projects');
  });

  test('--rm-project takes exactly one argument', () => {
    // Not "everything up to the next flag": two names in a row would be
    // glued into one that does not exist, and the error would name it.
    const a = parseArgs(['--rm-project', 'old', 'stray']);
    expect(a.action).toBe('rm-project');
    expect(a.prompt).toBe('old');
  });

  test('a bare question still searches', () => {
    const a = parseArgs(['what is the deductible']);
    expect(a.action).toBe('search');
    expect(a.prompt).toBe('what is the deductible');
  });
});

describe('parseArgs: the agent surfaces', () => {
  test('--context takes everything up to the next flag', () => {
    const a = parseArgs(['--context', 'how', 'is', 'it', 'counted', '--k', '3']);
    expect(a.action).toBe('context');
    expect(a.prompt).toBe('how is it counted');
    expect(a.flags.k).toBe('3');
  });

  test('--hook takes no argument', () => {
    expect(parseArgs(['--hook']).action).toBe('hook');
    expect(parseArgs(['--hook', '--project', 'work']).flags.project).toBe('work');
  });

  test('--serve is gone and is reported as unknown', () => {
    // The daemon was removed; a leftover hook calling it must fail
    // loudly rather than silently start the TUI.
    expect(parseArgs(['--serve']).unknown).toEqual(['--serve']);
  });

  test('--install takes one target', () => {
    const a = parseArgs(['--install', 'claude']);
    expect(a.action).toBe('install');
    expect(a.prompt).toBe('claude');
  });

  test('🔴 --mcp is an action and --port carries its value', () => {
    // Same class of defect as the auto-index flags: added to the code
    // and not to the parser, where it exits badUsage and prints
    // nothing anybody reads.
    expect(parseArgs(['--mcp']).action).toBe('mcp');
    expect(parseArgs(['--mcp']).unknown).toEqual([]);
    expect(parseArgs(['--mcp', '--port', '53901']).flags.port).toBe('53901');
    expect(parseArgs(['--mcp', '--stop']).flags.stop).toBe(true);
  });

  test('🔴 the auto-index switches are known flags', () => {
    // They were added to the hook and NOT to the parser. The hook then
    // exited with badUsage on `--no-auto-index`: 0 bytes in 0.13 s,
    // which is indistinguishable from "nothing relevant found" because
    // silence is the hook's only failure mode. A flag the code reads
    // but the parser rejects is a flag that does not exist.
    expect(parseArgs(['--hook', '--no-auto-index']).unknown).toEqual([]);
    expect(parseArgs(['--hook', '--no-auto-index']).flags['no-auto-index']).toBe(true);
    expect(parseArgs(['--hook', '--index-budget', '2000']).unknown).toEqual([]);
    expect(parseArgs(['--hook', '--index-budget', '2000']).flags['index-budget']).toBe('2000');
  });

  test('an unknown flag is reported rather than guessed', () => {
    expect(parseArgs(['--serch', 'x']).unknown).toEqual(['--serch']);
  });
});

test('🔴 the per-document cap gives the slot to the next DOCUMENT', () => {
  // The ranking is per chunk and the reader wants documents: five
  // passages of two files is three sources short of five.
  const cites = [
    { chunk: { path: 'a.md' } }, { chunk: { path: 'a.md' } },
    { chunk: { path: 'b.md' } }, { chunk: { path: 'a.md' } },
    { chunk: { path: 'c.md' } },
  ];
  expect(capPerFile(cites, 1).map((c) => c.chunk.path)).toEqual(['a.md', 'b.md', 'c.md']);
  expect(capPerFile(cites, 2).map((c) => c.chunk.path))
    .toEqual(['a.md', 'a.md', 'b.md', 'c.md']);
  // 0 is no cap — what it did before the cap existed.
  expect(capPerFile(cites, 0)).toHaveLength(5);
  // Order is never touched: the best chunk of a file keeps its place.
  expect(capPerFile(cites, 1)[0]!.chunk.path).toBe('a.md');
});

// ---------- the preset verbs an agent writes ----------

test('🔴 `ask` and `find` expand into the flags they stand for', () => {
  // They exist for the token bill: a model writes every call out, and
  // the two shapes it needs most are one word each. A verb EXPANDS
  // before parsing, so there is one parser and one meaning per call.
  expect(parseArgs(['ask', 'какая', 'франшиза']))
    .toMatchObject({ action: 'context', prompt: 'какая франшиза' });
  expect(parseArgs(['find', 'какая франшиза']))
    .toMatchObject({ action: 'search', prompt: 'какая франшиза', flags: { json: true } });
  expect(parseArgs(['index'])).toMatchObject({ action: 'index' });
  expect(parseArgs(['projects'])).toMatchObject({ action: 'projects' });
});

test('🔴 a verb AFTER --project is still a verb', () => {
  // This is the shape `--install claude` writes into the skill:
  // `ragana --project work ask "…"`. Reading only argv[0] left the
  // verb unexpanded there, the question was parsed as a stray
  // argument, and every call the skill taught silently did nothing.
  const scoped = parseArgs(['--project', 'work', 'ask', 'какая франшиза']);
  expect(scoped.action).toBe('context');
  expect(scoped.prompt).toBe('какая франшиза');
  expect(scoped.flags.project).toBe('work');

  const both = parseArgs(['--project', 'work', '--home', '/tmp/x', 'find', 'вопрос']);
  expect(both.action).toBe('search');
  expect(both.prompt).toBe('вопрос');
  expect(both.flags.json).toBe(true);
});

test('a word that is not a verb stays the question it looks like', () => {
  // `ragana "asking about leave"` must not become --context because
  // the first word begins with "ask".
  expect(parseArgs(['asking', 'about', 'leave']))
    .toMatchObject({ action: 'search', prompt: 'asking about leave' });
});
