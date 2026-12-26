// The actions, against a fake CLI: what they ASK FOR and what they
// leave in the state.
//
// 🔴 COUNTING THE CALLS IS THE POINT. Both defects this file was
// written for are invisible to a reading of the code and obvious the
// moment the calls are listed: a search that never reloads the
// history, and a failed read that leaves the previous search on
// screen.

import { expect, test } from 'bun:test';
import { createActions } from '../src/app/actions/actions.logic';
import { INITIAL_STATE } from '../src/app/app/app.consts';
import { reduce } from '../src/app/app/app.logic';
import type { AppEvent, AppState } from '../src/app/app/app.d';
import type { CliResult } from '../src/app/bridge/bridge.d';

function harness(answer: (args: string[]) => CliResult) {
  const calls: string[][] = [];
  let state: AppState = INITIAL_STATE;
  const dispatch = (e: AppEvent) => { state = reduce(state, e); };
  const actions = createActions({
    dispatch,
    isBusy: () => false,
    run: async (args: string[]) => { calls.push(args); return answer(args); },
  });
  return { actions, calls, get state() { return state; }, set state(s: AppState) { state = s; } };
}

const CITATIONS = JSON.stringify({
  citations: [{ path: 'a.md', text: 't', score: 1, via: 'hybrid' }],
  tookMs: 5,
  queries: ['q'],
});
const HISTORY = JSON.stringify([
  { file: 'b.json', at: '2026-12-22 11:00:00', prompt: 'q', sources: 1 },
]);

test('🔴 a search reloads the history it has just written', async () => {
  // The CLI writes a log for every search, so the Results list is
  // stale the moment one finishes — and the search just run is the
  // one most likely to be opened.
  const h = harness((args) => ({
    code: 0, stdout: args[0] === '--search' ? CITATIONS : HISTORY, stderr: '',
  }));
  await h.actions.search('q', INITIAL_STATE.options.search);
  expect(h.calls.map((c) => c[0])).toEqual(['--search', '--searches']);
  expect(h.state.searches).toHaveLength(1);
});

test('🔴 a history that could not be READ does not become an EMPTY one', async () => {
  // `searches.data ?? []` turned every failure into "this project has
  // not been searched yet". Here the list that IS on screen stays,
  // and the reason goes to the scrollback — the interface's log.
  const h = harness((args) => (args[0] === '--search'
    ? { code: 0, stdout: CITATIONS, stderr: '' }
    : { code: 1, stdout: '', stderr: 'error: EACCES, permission denied' }));
  h.state = reduce(h.state, {
    type: 'searches',
    searches: [{ file: 'b.json', at: '2026-12-22 11:00:00', prompt: 'q', sources: 1 }],
  });
  await h.actions.search('q', INITIAL_STATE.options.search);
  expect(h.state.searches).toHaveLength(1);
  expect(h.state.printed.some((p) => p.kind === 'log' && /EACCES/.test(p.text))).toBe(true);
});

test('🔴 a search that found nothing does not reload — there is no new log to read', async () => {
  const h = harness(() => ({ code: 4, stdout: '', stderr: '' }));
  await h.actions.search('квазимодокракозябра', INITIAL_STATE.options.search);
  expect(h.calls.map((c) => c[0])).toEqual(['--search']);
});

test('🔴 a failed open clears what was on screen, it does not keep it', async () => {
  // The screen steps into the sources while the read runs, so a
  // failure would leave the PREVIOUS search's sources there — under
  // the new row's name, and printable. Reachable: pruneSearches
  // deletes the oldest on every write and the hook writes constantly.
  const h = harness(() => ({ code: 1, stdout: '', stderr: 'no such search: gone.json' }));
  h.state = reduce(h.state, {
    type: 'opened',
    opened: {
      file: 'old.json', at: 'x', prompt: 'OLD', sources: 1,
      items: [{ source: 'old.md', text: 'old text' }],
    },
  });
  await h.actions.openSearch('gone.json');
  expect(h.state.opened).toBeNull();
});

test('a successful open puts the log on screen', async () => {
  const log = {
    file: 'b.json', at: '2026-12-22 11:00:00', prompt: 'q', sources: 1,
    items: [{ source: 'a.md', text: 'text' }],
  };
  const h = harness(() => ({ code: 0, stdout: JSON.stringify(log), stderr: '' }));
  await h.actions.openSearch('b.json');
  expect(h.state.opened?.items).toEqual(log.items);
});

test('🔴 two calls in the SAME tick run one command', async () => {
  // The screen answers `isBusy` from a ref it assigns during RENDER,
  // so both calls read the value from before the first dispatch.
  // Measured before the guard moved into `act`: two Enters on a
  // saved search made two `--searches <file>` processes, and the
  // same hole fires two indexing runs from one key.
  let rendered = false;                       // what the ref holds
  const calls: string[] = [];
  let state: AppState = INITIAL_STATE;
  const actions = createActions({
    dispatch: (e: AppEvent) => { state = reduce(state, e); },
    isBusy: () => rendered,
    run: async (args: string[]) => {
      calls.push(args.join(' '));
      await new Promise((r) => { setTimeout(r, 5); });
      return { code: 0, stdout: '{"file":"b.json","at":"x","prompt":"p","sources":0,"items":[]}', stderr: '' };
    },
  });

  await Promise.all([actions.openSearch('b.json'), actions.openSearch('b.json')]);
  expect(calls).toHaveLength(1);
  // And the guard lets go: the next one runs.
  rendered = state.busy;
  await actions.openSearch('b.json');
  expect(calls).toHaveLength(2);
});

// ---------- what the interface says about the program itself ----------

test('🔴 the flag index is the CLI\'s own help, not a second list', async () => {
  // A table written in the interface is an index that forgets the
  // flag somebody added yesterday. This asks the command, and the
  // answer goes into the STATE for the pane to render — not into the
  // scrollback, where a reference scrolls away the moment anything
  // else is printed.
  const h = harness(() => ({ code: 0, stdout: 'ragana\n\n  --index  reindex\n  --k <N>  citations\n', stderr: '' }));
  await h.actions.loadFlags();
  expect(h.calls).toEqual([['--help']]);
  expect(h.state.flags).toEqual(['ragana', '', '  --index  reindex', '  --k <N>  citations']);
  expect(h.state.printed).toEqual([]);
});

test('a failing --help leaves the index as it was', async () => {
  // Silence beats a half-filled reference: the pane says "nothing
  // yet" rather than showing an error where flags should be.
  const h = harness(() => ({ code: 1, stdout: '', stderr: 'boom' }));
  await h.actions.loadFlags();
  expect(h.state.flags).toEqual([]);
});

test('🔴 the repository entry OPENS the URL', async () => {
  // A line of text in a scrollback is a link only in terminals that
  // linkify, and somebody pressing Enter on "Project repo" asked for
  // the page. `--open` takes a URL as readily as a path.
  const h = harness(() => ({ code: 0, stdout: '', stderr: '' }));
  await h.actions.projectRepo();
  expect(h.calls).toEqual([['--open', require('../package.json').homepage]]);
});

test('and says the system\'s own words when it will not open', async () => {
  const h = harness(() => ({ code: 1, stdout: '', stderr: 'no open command found' }));
  await h.actions.projectRepo();
  const last = h.state.printed.at(-1);
  expect(last?.kind === 'log' && last.text).toBe('no open command found');
});

// ---------- the MCP server ----------

test('🔴 Start MCP passes the port it was given, and never blocks on the server', async () => {
  // The defect this guards: the server does not exit, so asking for it
  // through the ordinary `run` — which awaits the child — would hang
  // the interface for ever on a keystroke. It is started detached and
  // the action returns as soon as the port answers.
  const h = harness(() => ({ code: 0, stdout: '{"port":53901,"url":"http://127.0.0.1:53901/mcp"}', stderr: '' }));
  await h.actions.startMcp('53901');
  expect(h.calls.some((c) => c.includes('--mcp') && c.includes('53901'))).toBe(true);
});

test('Start MCP without a port lets the CLI choose the default', async () => {
  const h = harness(() => ({ code: 0, stdout: '{"port":53901}', stderr: '' }));
  await h.actions.startMcp('');
  const call = h.calls.find((c) => c.includes('--mcp'));
  expect(call).toBeTruthy();
  expect(call!.includes('--port')).toBe(false);
});

test('Stop MCP asks the CLI to stop, not the shell to kill', async () => {
  const h = harness(() => ({ code: 0, stdout: 'MCP server stopped (port 53901)', stderr: '' }));
  await h.actions.stopMcp();
  expect(h.calls.some((c) => c.includes('--mcp') && c.includes('--stop'))).toBe(true);
});

test('🔴 a port that is not a number never reaches the CLI', async () => {
  const h = harness(() => ({ code: 0, stdout: '', stderr: '' }));
  await h.actions.startMcp('not-a-port');
  expect(h.calls.length).toBe(0);
});
