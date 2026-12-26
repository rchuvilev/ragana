// What every action shares, and the list of them.
//
// 🔴 EVERY ACTION ENDS AS FLAGS FOR THE CLI. No screen builds a command
// line and none of them reads the database: a screen calls an action,
// the action assembles flags, and the answer is rendered as it comes
// back. That is the same rule the skill and the prompt hook follow, and
// it is why the interface cannot drift from the command line.
//
// One folder per action below this one. They are separate because they
// fail differently and are read separately — what they have in common
// is `act()`, and that is here precisely once.

import type { ActionContext, AppActions, Deps } from './actions.d';
import type { IndexOptions } from '../options/options.d';
import { settingsFlags } from '../options/options.logic';
import { parseJson } from '../bridge/bridge.logic';
import { makeRefresh, makeRefreshSearches } from './refresh/refresh.logic';
import { makeSearch } from './search/search.logic';
import { makeAgentBlock } from './agentBlock/agentBlock.logic';
import { makeIndex } from './indexing/indexing.logic';
import { makeProject } from './project/project.logic';
import { makeContent } from './content/content.logic';
import { makeAgents } from './agents/agents.logic';
import { makeMcp } from './mcp/mcp.logic';
import { makeSearches } from './searches/searches.logic';
import { makeSetup } from './setup/setup.logic';
import { makeAbout } from './about/about.logic';

export function createActions({ dispatch, isBusy, run }: Deps): AppActions {
  /** In flight right now — see `act`. */
  let running = false;

  const ctx: ActionContext = {
    dispatch,
    run,

    json: async (args, onProgress) => parseJson(await run([...args, '--json'], onProgress)),

    // Nothing to say is not an entry: an empty string used to mean
    // "clear the line", and there is no line to clear any more.
    say: (text, kind = 'ok') => { if (text) dispatch({ type: 'log', text, tone: kind }); },

    /**
     * One shape for every command: busy, errors and idle in one place.
     *
     * 🔴 THE GUARD IS ITS OWN FLAG AND NOT ONLY `isBusy()`. The screen
     * answers `isBusy` from a ref it assigns during RENDER, so two
     * calls in the SAME tick both read the value from before the
     * first dispatch — measured: two Enters on a saved search made
     * two `--searches <file>` processes, and the same hole fires two
     * indexing runs from one key. `act` is the only place that knows
     * a command is in flight, so the flag belongs here rather than in
     * every caller.
     */
    async act(note, fn) {
      if (running || isBusy()) return;
      running = true;
      dispatch({ type: 'busy', progress: note });
      try {
        await fn();
      } catch (err) {
        ctx.say(String((err as Error)?.message ?? err), 'warn');
      } finally {
        running = false;
        dispatch({ type: 'idle' });
      }
    },

    onProgress: (line) => dispatch({ type: 'progress', progress: line }),

    clearResults: () => dispatch({ type: 'results', results: { kind: 'none' }, summary: '' }),

    report({ code, stdout, stderr }, okText) {
      const bad = stderr.trim() || stdout.trim() || `exited with code ${code}`;
      ctx.say(code === 0 ? okText : bad, code === 0 ? 'ok' : 'warn');
    },
  };

  const about = makeAbout(ctx);
  const refresh = makeRefresh(ctx, about.loadFlags);
  const refreshSearches = makeRefreshSearches(ctx);

  /**
   * Writing the project's indexing settings, OUTSIDE `act()`.
   *
   * 🔴 DELIBERATELY NOT A COMMAND IN THE `act` SENSE. It is invisible,
   * it takes no model and it must not make the screen busy — and above
   * all `act` REFUSES a second call while one is in flight, so two
   * quick presses of → on a choice would have dropped the second and
   * stored a value the panel is not showing. They queue instead, so
   * the last write wins because it is last.
   */
  let queue: Promise<unknown> = Promise.resolve();
  const saveSettings = (options: IndexOptions): Promise<void> => {
    queue = queue.then(async () => {
      const { code, stderr } = await run(['--settings', ...settingsFlags(options), '--quiet']);
      // Silence would mean a setting that looks saved and is not.
      if (code !== 0) ctx.say(stderr.trim() || 'could not save the settings', 'warn');
    }).catch(() => { /* already reported */ });
    return queue as Promise<void>;
  };
  return {
    refresh,
    setOptions: (options) => dispatch({ type: 'options', options }),
    saveSettings,
    search: makeSearch(ctx, refreshSearches),
    agentBlock: makeAgentBlock(ctx),
    // Everything below changes what --status reports, so every one of
    // them asks for it again — `refresh` is passed in rather than
    // reached for, which is what keeps an action from knowing the state.
    index: makeIndex(ctx, refresh, saveSettings),
    setup: makeSetup(ctx, refresh),
    ...about,
    ...makeProject(ctx, refresh),
    ...makeContent(ctx, refresh),
    ...makeAgents(ctx),
    ...makeMcp(ctx),
    ...makeSearches(ctx),
  };
}
