import type { ActionContext } from '../actions.d';
import type { IndexOptions } from '../../options/options.d';
import { INDEXING, INDEX_DONE } from './indexing.consts';

/**
 * Indexing, with what the project remembers.
 *
 * 🔴 IT SAVES FIRST AND SENDS NO INDEXING FLAGS. The settings live in
 * `projects.json` and `--index` reads them there, so passing them here
 * too would be a second channel for the same values — and the one the
 * CLI does NOT see when somebody indexes from a terminal. Saving first
 * also closes the gap the panel leaves: a language typed into the text
 * field is written when the panel closes, and Ctrl+R reaches past an
 * open panel.
 *
 * It takes `refresh` rather than calling for it: this is the one
 * command that changes what the status line counts.
 */
export function makeIndex(
  ctx: ActionContext,
  refresh: () => Promise<void>,
  saveSettings: (options: IndexOptions) => Promise<void>,
) {
  return (options: IndexOptions) => ctx.act(INDEXING, async () => {
    await saveSettings(options);
    ctx.report(await ctx.run(['--index'], ctx.onProgress), INDEX_DONE);
    await refresh();
  });
}
