// Writing a file so that an interrupted run cannot leave half of one.
//
// WHY: `knowledgebase.json` is rewritten up to once a second through an
// indexing run that can last hours, and `writeFile` truncates before it
// writes — a crash, a power cut or an Esc landing in that window leaves
// a torn file. The registry would then fail to parse, every document
// would read as new, and the answer would be a full reindex costing the
// hours the registry existed to save.
//
// WRITE-THEN-RENAME: the new contents go to a sibling of the target and
// `rename` swaps them in. The kernel makes that swap indivisible, so a
// reader sees either the whole old file or the whole new one and never
// a prefix. The temporary file HAS TO BE A SIBLING: rename is only
// atomic within one filesystem, and /tmp is frequently another.
//
// THE PID IS IN THE NAME because two processes can write the same file
// — the window and the terminal can both be indexing. With one fixed
// `.tmp` name they would scribble over each other's half-written copy
// and rename the result; with separate ones the worst case is the
// ordinary last-writer-wins, which the hash-based reindex heals.
//
// NO FSYNC, deliberately. It would buy durability against a power cut
// at the cost of a stall on every save during indexing, and what is
// protected here is a cache of a rebuildable index — the durable store
// is SQLite, which has its own WAL. The realistic loss is a crash or a
// cancelled run, and rename alone covers it.

import { writeFile, rename, unlink } from 'node:fs/promises';

/** Replaces `file` with `data` in one step, or leaves it untouched. */
export async function writeAtomic(file: string, data: string): Promise<void> {
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    await writeFile(tmp, data, 'utf8');
    await rename(tmp, file);
  } catch (err) {
    // A failed write must not leave litter next to the user's data.
    await unlink(tmp).catch(() => { /* never existed, or already gone */ });
    throw err;
  }
}
