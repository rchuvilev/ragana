// Argument parsing — the part of the program every command depends on.
//
// 🔴 A TYPO IN A FLAG MUST NOT silently start another mode: `--serch`
// used to fall through to the TUI and wait for keyboard input, which
// read as a hang. Hence the `unknown` list rather than a guess.

import { describe, expect, test } from 'bun:test';
import { parseArgs } from '../src/main.ts';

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

  test('an unknown flag is reported rather than guessed', () => {
    expect(parseArgs(['--serch', 'x']).unknown).toEqual(['--serch']);
  });
});
