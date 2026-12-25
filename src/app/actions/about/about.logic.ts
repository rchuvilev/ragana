import type { ActionContext } from '../actions.d';
import { NO_HOMEPAGE, OPENED, OPENING_REPO, REPO_URL } from './about.consts';

/**
 * The flag index and the repository — the two things the interface can
 * say about the program rather than about a knowledge base.
 *
 * 🔴 THE FLAGS COME FROM `--help` AND ARE NOT RESTATED HERE. The
 * command's own help is the list, so a flag added to the CLI appears
 * on this screen the same day; a table in the interface would be a
 * second index, and the one that forgets `--no-media`. It goes into
 * the scrollback like every other answer, where the terminal scrolls
 * it and the length of the list is the terminal's problem.
 */
export function makeAbout(ctx: ActionContext) {
  return {
    /**
     * The flag index, loaded into the state for the pane to render.
     *
     * Run with the ordinary refresh rather than when the entry is
     * opened: forty lines of static text are not worth a command on
     * a cursor movement, and a pane that starts empty and fills a
     * moment later is a pane that flickers.
     */
    loadFlags: async (): Promise<void> => {
      const { code, stdout } = await ctx.run(['--help']);
      if (code !== 0) return;
      const lines = stdout.replace(/\s+$/, '').split('\n');
      ctx.dispatch({ type: 'flags', flags: lines });
    },

    /**
     * 🔴 IT OPENS, it does not print. A line of text in a scrollback
     * is a link only in terminals that linkify, and a person who
     * pressed Enter on "Project repo" asked for the page and not for
     * its address. `--open` takes a URL as readily as a path — one
     * verb, because `open` and `xdg-open` do not care which — so the
     * interface runs a command here like it does everywhere else.
     * The URL itself is still printed when the system refuses.
     */
    projectRepo: () => ctx.act(OPENING_REPO, async () => {
      if (!REPO_URL) return ctx.say(NO_HOMEPAGE, 'warn');
      ctx.report(await ctx.run(['--open', REPO_URL]), `${OPENED} ${REPO_URL}`);
    }),
  };
}
