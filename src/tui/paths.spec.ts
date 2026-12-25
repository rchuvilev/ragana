// Completing a path against the disk.
//
// 🔴 THIS EXISTS BECAUSE OF WHAT THE FIELD USED TO ACCEPT. `--add`
// resolves what it is handed with `resolve()`, in the CHILD process —
// so `~/.claude`, which is what anybody types, became
// `<wherever ragana was started>/~/.claude`, and the command answered
// "no such path" into the scrollback. Typed by hand it is a quiet
// nothing; completed with Tab it is the real path, because the
// expansion happens here before anything is read.

import { mkdirSync, mkdtempSync, statSync, writeFileSync, symlinkSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'bun:test';
import { pathHints } from './paths';

/** A folder with one of everything this has to tell apart. */
const root = mkdtempSync(join(tmpdir(), 'ragana-paths-'));
mkdirSync(join(root, 'docs'));
mkdirSync(join(root, 'downloads'));
writeFileSync(join(root, 'doc.pdf'), 'x');
writeFileSync(join(root, '.hidden'), 'x');
symlinkSync(join(root, 'docs'), join(root, 'linked'));

test('the folder being typed is what comes back, folders marked', () => {
  const { names } = pathHints(`${root}/`);
  expect(names).toEqual(['doc.pdf', 'docs/', 'downloads/', 'linked/']);
});

test('🔴 a symlink to a folder is a folder', () => {
  // Dirent answers isDirectory() from an lstat, so `/tmp` — a link to
  // /private/tmp on macOS, and one of the likeliest paths to be typed
  // here — came back looking like a file: no slash, and Tab stopped
  // at its name instead of stepping inside it.
  expect(pathHints(`${root}/link`).names).toEqual(['linked/']);
  expect(pathHints(`${root}/link`).fill).toBe(`${root}/linked/`);
});

test('what is typed filters, and Tab adds all the matches agree on', () => {
  const { names, fill } = pathHints(`${root}/do`);
  expect(names).toEqual(['doc.pdf', 'docs/', 'downloads/']);
  // 'do' + what every match shares: 'doc.pdf' and 'docs/' stop at 'doc'
  // and 'downloads/' at 'do', so the fill cannot grow — which is a
  // completion that correctly does nothing, not a bug.
  expect(fill).toBe(`${root}/do`);
  // One more character and there is something to add.
  expect(pathHints(`${root}/doc`).fill).toBe(`${root}/doc`);
  expect(pathHints(`${root}/docs`).fill).toBe(`${root}/docs/`);
  expect(pathHints(`${root}/dow`).fill).toBe(`${root}/downloads/`);
});

test('a dotfile waits until a dot is typed', () => {
  expect(pathHints(`${root}/`).names).not.toContain('.hidden');
  expect(pathHints(`${root}/.`).names).toEqual(['.hidden']);
});

test('🔴 `~` is expanded, so Tab writes the path --add can resolve', () => {
  expect(pathHints('~/').fill.startsWith(homedir())).toBe(true);
});

test('🔴 one unreadable entry does not blank the whole folder', () => {
  // `throwIfNoEntry: false` covers ENOENT and nothing else, and the
  // stat runs INSIDE the try that guards the readdir — so one entry
  // whose target cannot be stat'd took the entire listing with it and
  // the field said "nothing there" about a folder with files in it.
  // ⚠️ The fixture is a symlink that points at ITSELF: ELOOP throws
  // for every user, root included, where a chmod-000 fixture would
  // quietly stop throwing in a root container and leave this test
  // asserting nothing.
  const dir = mkdtempSync(join(tmpdir(), 'ragana-eloop-'));
  writeFileSync(join(dir, 'readable.txt'), 'x');
  symlinkSync(join(dir, 'self'), join(dir, 'self'));
  expect(() => statSync(join(dir, 'self'))).toThrow();        // the precondition
  expect(pathHints(`${dir}/`).names).toContain('readable.txt');
});

test('🔴 Tab with nothing to complete keeps what was typed', () => {
  // The fill was built as `dir + <what every match shares>`, and with
  // no matches that is the bare directory — so Tab on a prefix that
  // matches nothing REPLACED the path with its own folder and deleted
  // the word being typed. A shell does nothing there, and so must we:
  // an empty fill is what the screen's `if (filled && …)` reads as
  // "there is nothing to add".
  expect(pathHints(`${root}/zzz`).fill).toBe('');
  expect(pathHints(`${root}/do`).fill).not.toBe('');           // a match still fills
});

test('nothing to complete is an empty list, never a throw', () => {
  // The normal state of this call: it runs on a path that is
  // half-typed by definition.
  expect(pathHints(`${root}/nope/deeper`).names).toEqual([]);
  expect(pathHints(`${root}/doc.pdf/`).names).toEqual([]);   // a file is not a folder
  expect(pathHints('relative').names).toEqual([]);           // nothing to anchor on
  expect(pathHints('').names).toEqual([]);
});
