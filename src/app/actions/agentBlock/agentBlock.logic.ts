import type { ActionContext } from '../actions.d';
import type { SearchOptions } from '../../options/options.d';
import { blockFlags } from '../../options/options.logic';
import { words } from '../../bridge/bridge.logic';
import { EXIT } from '../../bridge/bridge.consts';
import { BUILDING, NOTHING_AGREED } from './agentBlock.consts';

/**
 * What an agent would actually receive.
 *
 * 🔴 Deliberately NOT --json: the block is rendered by the program, and
 * the point of showing it is that this exact text is what reaches a
 * model — filtered by the agreement rule, so it holds LESS than the
 * search does. Rebuilding it here from the JSON would make the screen
 * show something no model ever gets.
 */
export function makeAgentBlock(ctx: ActionContext) {
  return (query: string, options: SearchOptions) => ctx.act(BUILDING, async () => {
    ctx.clearResults();
    const { code, stdout, stderr } = await ctx.run(
      ['--context', ...words(query), ...blockFlags(options)],
      ctx.onProgress,
    );
    if (code === EXIT.notFound) return ctx.say(NOTHING_AGREED, 'dim');
    if (code !== 0) return ctx.say(stderr.trim() || `exited with code ${code}`, 'warn');
    ctx.dispatch({
      type: 'results',
      results: { kind: 'block', text: stdout.trim() },
      summary: `${stdout.length} characters`,
    });
  });
}
