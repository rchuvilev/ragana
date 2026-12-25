import type { ActionContext } from '../actions.d';
import type { OpenedSearch } from '../../app/app.d';

/**
 * The saved searches: stepping into one, and reading one quote of it.
 *
 * 🔴 TWO STEPS AND NOT ONE. Printing a whole log on Enter put up to
 * 37 quotes into the scrollback at once — the thing somebody was
 * looking for buried under everything the search also matched. So
 * the log opens as a LIST of its sources, one line each, and the
 * full text of one is a second Enter.
 */
export function makeSearches(ctx: ActionContext) {
  return {
    openSearch: (file: string) => ctx.act('reading the search…', async () => {
      // 🔴 CLEARED BEFORE THE READ, not only on success. The screen
      // steps into the sources while this runs, so a read that fails
      // would leave the PREVIOUS search's sources there — under the
      // new row's name, and printable. Reachable: `pruneSearches`
      // deletes the oldest on every write, and the hook writes on
      // nearly every prompt, so a row listed a moment ago can be gone
      // by the time Enter reaches it.
      ctx.dispatch({ type: 'opened', opened: null });
      const { data, message } = await ctx.json<OpenedSearch>(['--searches', file]);
      if (!data) return ctx.say(message || `could not read ${file}`, 'warn');
      ctx.dispatch({ type: 'opened', opened: data });
    }),

    /**
     * 🔴 AS A BLOCK AND NOT AS A CITATION. The log keeps a source and
     * its text and nothing else — `writeSearchLog` never wrote the
     * score or which arm found it. Rendering it through BlockCitation
     * would mean inventing both, and a `via` badge that says
     * "meaning+words" because a default said so is worse than no
     * badge: the badge is what a model is told to discount a weak
     * match by.
     */
    showSource: (index: number) => {
      ctx.dispatch({ type: 'show-source', index });
    },
  };
}
