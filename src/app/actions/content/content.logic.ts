import type { ActionContext } from '../actions.d';
import { ADDING, OPENING, REMOVING, added, removed } from './content.consts';

/**
 * What the project reads: the folder, and the links into it.
 *
 * A path is TYPED here, where the window used to open a native dialog.
 * That is the whole difference the terminal makes, and it is why the
 * dialogs could be deleted rather than replaced.
 */
export function makeContent(ctx: ActionContext, refresh: () => Promise<void>) {
  return {
    openDocs: () => ctx.act(OPENING, async () => { await ctx.run(['--open']); }),

    addPath: (path: string) => ctx.act(ADDING, async () => {
      ctx.report(await ctx.run(['--add', path]), added(path));
      await refresh();
    }),

    /** The link only: the documents it pointed at are not ours to delete. */
    removeLink: (name: string) => ctx.act(REMOVING, async () => {
      ctx.report(await ctx.run(['--rm-link', name]), removed(name));
      await refresh();
    }),
  };
}
