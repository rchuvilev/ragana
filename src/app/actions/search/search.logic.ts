import type { ActionContext } from '../actions.d';
import type { SearchData } from './search.d';
import type { SearchOptions } from '../../options/options.d';
import { searchFlags } from '../../options/options.logic';
import { words } from '../../bridge/bridge.logic';
import { EXIT } from '../../bridge/bridge.consts';
import { NOTHING_MATCHED, SEARCHING } from './search.consts';

/**
 * The search, with its citations.
 *
 * Nothing found is an ANSWER and says so plainly: exit code 4 is the
 * CLI's way of saying the base holds nothing close enough, and a screen
 * that showed it as an error would teach people to distrust the empty
 * result instead of the question.
 */
export function makeSearch(ctx: ActionContext, refreshSearches: () => Promise<void>) {
  return (query: string, options: SearchOptions) => ctx.act(SEARCHING, async () => {
    ctx.clearResults();
    const { code, data, message } = await ctx.json<SearchData>(
      ['--search', ...words(query), ...searchFlags(options)],
      ctx.onProgress,
    );
    if (message) return ctx.say(message, 'warn');
    if (code === EXIT.notFound || !data?.citations?.length) {
      return ctx.say(NOTHING_MATCHED, 'dim');
    }
    // A split question was searched for in parts, and which parts is
    // what explains a result nobody expected.
    if (data.queries && data.queries.length > 1) {
      ctx.say(`split into ${data.queries.length}: ${data.queries.join(' | ')}`, 'dim');
    }
    ctx.dispatch({
      type: 'results',
      results: { kind: 'citations', items: data.citations },
      summary: `${data.citations.length} citations in ${data.tookMs} ms`,
    });
    // The CLI has just written this search into the project's history,
    // and the list the Results screen shows was read before it existed.
    await refreshSearches();
  });
}
