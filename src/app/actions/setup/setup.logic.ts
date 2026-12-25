import type { ActionContext } from '../actions.d';
import { INSTALLING, SETUP_DONE } from './setup.consts';

/**
 * Preparing the machine, from the screen that offers it.
 *
 * 🔴 IT REFRESHES AFTERWARDS, and that is what moves the interface on:
 * the first screen is chosen by `status.ready`, so the way out of it is
 * for the status to change. Nothing here decides which screen is next.
 */
export function makeSetup(ctx: ActionContext, refresh: () => Promise<void>) {
  return () => ctx.act(INSTALLING, async () => {
    ctx.report(await ctx.run(['--setup'], ctx.onProgress), SETUP_DONE);
    await refresh();
  });
}
