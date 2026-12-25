import type { ActionContext } from '../actions.d';
import type { ProjectRow, SearchRow, StatusData } from '../../app/app.d';

/**
 * What the screen shows about the base: which project is answering,
 * what it holds, what it can read, and which projects exist.
 *
 * Deliberately OUTSIDE `act()`: it runs on start and after every
 * command that changes any of that, and a refresh which took the busy
 * flag would block the command that asked for it.
 *
 * Three calls, IN PARALLEL — they do not depend on one another and
 * each is a process start: --status is the project, --projects the
 * list beside it, --searches what this project has been asked.
 *
 * 🔴 A FAILURE IS NOT AN EMPTY LIST, and it used to be written as
 * one (`data ?? []`). "This project has not been searched yet" is
 * what the screen then said about a history directory that could not
 * be read at all — four causes, one sentence, and only one of them
 * true. Each list now either arrives or says why it did not; the CLI
 * tells the two apart as well (see `listSearches`).
 */
/**
 * Just the history, for after a search.
 *
 * 🔴 EVERY SEARCH WRITES A FILE, so the Results list is stale the
 * moment one finishes — the search that was just run is the one most
 * likely to be opened, and it was not there. A full `refresh` would
 * do it, at three process starts for the state two of them do not
 * touch; search is the hottest action in the program.
 */
export function makeRefreshSearches(ctx: ActionContext) {
  return async function refreshSearches(): Promise<void> {
    const searches = await ctx.json<SearchRow[]>(['--searches']);
    if (!searches.data) return ctx.say(searches.message, 'warn');
    ctx.dispatch({ type: 'searches', searches: searches.data });
  };
}

export function makeRefresh(ctx: ActionContext, loadFlags: () => Promise<void>) {
  return async function refresh(): Promise<void> {
    const [status, projects, searches] = await Promise.all([
      ctx.json<StatusData>(['--status']),
      ctx.json<ProjectRow[]>(['--projects']),
      ctx.json<SearchRow[]>(['--searches']),
      // The flag index comes along: it is static text, and the pane
      // that shows it must not be empty on the first keypress.
      loadFlags(),
    ]);
    if (!status.data) return ctx.say(status.message, 'warn');
    ctx.dispatch({ type: 'status', status: status.data });
    // 🔴 THE PANEL'S INDEXING HALF COMES FROM HERE, not from a default
    // in the interface. It is saved per project, so switching projects
    // has to switch it too — and this runs after every switch.
    if (status.data.indexing) {
      ctx.dispatch({ type: 'indexing', indexing: status.data.indexing });
    }
    if (projects.data) ctx.dispatch({ type: 'projects', projects: projects.data });
    else ctx.say(projects.message, 'warn');
    if (searches.data) ctx.dispatch({ type: 'searches', searches: searches.data });
    else ctx.say(searches.message, 'warn');
  };
}
