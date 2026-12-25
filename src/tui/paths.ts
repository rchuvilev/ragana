// What is in the folder a path is being typed into: the rows that
// stand under the field, and what Tab fills in.
//
// 🔴 THE ONE THING THE INTERFACE READS OFF THE DISK ITSELF, and it
// does not break the rule it looks like it breaks. That rule is about
// COMMANDS — what `--add` does, what counts as a link, what a search
// returns — and all of those still go through the CLI. There is no
// `ragana --ls` to call here, and inventing one would put a child
// process between two keystrokes of a path: bun's own start plus
// whatever the command loads, per character. One readdirSync of one
// directory is ~1 ms and decides nothing a command decides.
//
// ⚠️ EVERY ERROR IS AN EMPTY LIST, deliberately. This runs on a path
// that is half-typed by definition, so ENOENT is its NORMAL state —
// and ENOTDIR (a file is being named) and EACCES say the same thing to
// somebody mid-word: there is nothing here to offer you.

import { readdirSync, statSync, type Dirent } from 'node:fs';
import { expandHome } from '../cli/projects.ts';

export interface PathHints {
  /** What is in that folder, of what has been typed so far. */
  names: string[];
  /** The path with as much filled in as every match agrees on. */
  fill: string;
}

const NONE: PathHints = { names: [], fill: '' };

/**
 * ⚠️ `expandHome` IS THE COMMAND'S, IMPORTED RATHER THAN REPEATED —
 * the one import this side takes from `src/cli/` (from `projects.ts`,
 * where the path vocabulary lives), and it is not the line the "go
 * through the command" rule draws. That rule is about
 * what a command DECIDES; this is the command's own answer to what a
 * typed path MEANS, and a second copy of it here is exactly how the
 * field would come to show one folder and `--add` link another.
 * Tab therefore writes the expanded path into the field, so what is
 * sent is what is on screen.
 */

/**
 * ⚠️ A SYMLINK TO A FOLDER IS A FOLDER HERE. `readdir`'s Dirent
 * answers `isDirectory()` from an lstat, so `/tmp` — a link to
 * `/private/tmp` on macOS, and one of the paths most likely to be
 * typed into this field — came back looking like a file: no trailing
 * slash, and Tab stopped at its name instead of stepping inside. The
 * stat costs one call per LINK, not per entry.
 *
 * 🔴 AND IT SWALLOWS ITS OWN ERROR, which `throwIfNoEntry: false` did
 * not: that option covers ENOENT and nothing else, and this runs
 * INSIDE the try that guards the readdir — so ONE entry whose target
 * cannot be stat'd (ELOOP on a link to itself, EACCES into a
 * protected folder) threw past the map and took the WHOLE listing
 * with it. The field then said "nothing there" about a folder with
 * files plainly in it. One bad entry is one row that looks like a
 * file, never an empty folder.
 */
const isDir = (dir: string, entry: Dirent): boolean => {
  if (entry.isDirectory()) return true;
  if (!entry.isSymbolicLink()) return false;
  try { return statSync(dir + entry.name).isDirectory(); } catch { return false; }
};

/** The longest head every match shares — all Tab can safely add. */
function common(names: string[]): string {
  let head = names[0] ?? '';
  for (const name of names) {
    while (head && !name.startsWith(head)) head = head.slice(0, -1);
  }
  return head;
}

export function pathHints(text: string): PathHints {
  const path = expandHome(text);
  const cut = path.lastIndexOf('/');
  // A bare word names no folder to read, and that is all this line
  // says: `readdirSync('')` throws ENOENT (observed, bun 1.4.5), so
  // the catch below answers the same NONE one exception later. It is
  // the fast path, not the rule — ⚠️ a RELATIVE path WITH a separator
  // in it IS listed, against this process's cwd. That is honest
  // rather than sloppy: the CLI is spawned with the same cwd, so
  // `--add src/docs` links what the rows showed. The placeholder asks
  // for an absolute path because the cwd is whatever `ragana` was
  // started in, which is a bad thing to depend on — not because
  // nothing else resolves.
  if (cut < 0) return NONE;
  const dir = path.slice(0, cut + 1);
  const prefix = path.slice(cut + 1);
  let names: string[];
  try {
    names = readdirSync(dir, { withFileTypes: true })
      // A dotfile is offered only once a dot has been typed — what
      // every shell does, and what keeps a home directory readable.
      .filter((e) => e.name.startsWith(prefix) && (prefix.startsWith('.') || e.name[0] !== '.'))
      // The slash is not decoration: it is what the next keystroke
      // continues from, so Tab on a folder lands INSIDE it.
      .map((e) => (isDir(dir, e) ? `${e.name}/` : e.name))
      .sort();
  } catch { return NONE; }
  // Every name here starts with what was typed, so the fill can only
  // ever grow the draft — never silently rewrite it.
  // 🔴 EXCEPT WITH NOTHING TO COMPLETE, WHICH IS NOT A FILL OF THE
  // FOLDER. `dir + common([])` is the bare directory, so Tab on a
  // prefix that matches nothing REPLACED `~/nope` with `/Users/me/`
  // and deleted the word being typed. A shell does nothing there; an
  // empty fill is how the screen is told so.
  return { names, fill: names.length ? dir + common(names) : '' };
}
