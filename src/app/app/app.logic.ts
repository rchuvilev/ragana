// The state itself: one reducer and the context that carries it.
//
// It is separate from the actions (actions/) because the two fail
// differently — a reducer cannot throw at a person, while every action
// is a child process that can. Keeping them apart is also what lets a
// component test render a screen with a state and no CLI behind it.

import { createContext, useContext } from 'react';
import type { AppContextValue, AppEvent, AppState } from './app.d';

/**
 * Which screen the interface opens on.
 *
 * 🔴 A FUNCTION AND NOT A TERNARY IN THE COMPONENT, because the
 * interesting cases are the ones that must NOT gate and a component
 * cannot be given a state to prove it with: `App` builds its own.
 *
 * 🔴 ONLY AN EXPLICIT `false` GATES. The first version also held the
 * screen back until the status answered, to avoid mounting the menu
 * and replacing it — and that made a FAILED `--status` a permanently
 * blank terminal, because the state keeps `status: null` and the
 * message it logged is rendered by the menu that was never drawn. A
 * frame of menu before the setup screen is a far smaller price. The
 * other two cases it must not gate on: a prepared machine, and a CLI
 * too old to report `ready`, which must not lock anybody out of a
 * base that works.
 */
export function firstScreen(status: AppState['status']): 'setup' | 'main' {
  return status?.ready === false ? 'setup' : 'main';
}

export function reduce(state: AppState, event: AppEvent): AppState {
  switch (event.type) {
    case 'busy':
      return { ...state, busy: true, progress: event.progress };
    case 'idle':
      return { ...state, busy: false, progress: '' };
    case 'progress':
      return { ...state, progress: event.progress };
    // 🔴 WHAT A COMMAND SAID GOES INTO THE SCROLLBACK, not into a line
    // of the live frame that the next command overwrites. A run can
    // take forty minutes and a person looks away; "deleted: work" has
    // to still be there when they look back, above whatever has
    // happened since.
    case 'log':
      return { ...state, printed: [...state.printed, { kind: 'log', text: event.text, tone: event.tone }] };
    case 'status':
      return { ...state, status: event.status };
    case 'projects':
      return { ...state, projects: event.projects };
    case 'searches':
      return { ...state, searches: event.searches };
    case 'opened':
      return { ...state, opened: event.opened };
    case 'show-source': {
      const item = state.opened?.items[event.index];
      if (!item) return state;
      return {
        ...state,
        printed: [...state.printed, { kind: 'block', text: `${item.source}\n${item.text}` }],
      };
    }
    case 'results':
      return {
        ...state,
        results: event.results,
        summary: event.summary,
        // 'none' is how an action CLEARS the area before running, and
        // clearing is not something that happened.
        printed: event.results.kind === 'none'
          ? state.printed
          : [...state.printed, event.results],
      };
    case 'flags':
      return { ...state, flags: event.flags };
    case 'options':
      return { ...state, options: event.options };
    // The saved half, as the CLI reports it. It replaces only the
    // indexing group: the search group is this session's.
    case 'indexing':
      return { ...state, options: { ...state.options, index: event.indexing } };
    default:
      return state;
  }
}

/**
 * One context for the whole screen.
 *
 * Null by default so that a component rendered outside the provider
 * fails loudly in a test instead of silently reading an empty state and
 * looking like a bug in the CLI.
 */
export const AppContext = createContext<AppContextValue | null>(null);

export function useApp(): AppContextValue {
  const value = useContext(AppContext);
  if (!value) throw new Error('useApp outside <App>');
  return value;
}
