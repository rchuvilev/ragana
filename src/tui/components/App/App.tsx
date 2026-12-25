// The root: the state is created here and no component below it knows
// where the state came from.
//
// The split between this file and src/app/ is what survived the second
// shell. A Neutralino window used to render the same reducer and the
// same actions through <div>s; it is gone, and the state stayed where
// it was — a reducer that does not import a renderer is what lets the
// component tests run without a terminal.

import { useEffect, useMemo, useReducer, useRef } from 'react';
import { INITIAL_STATE } from '../../../app/app/app.consts';
import { AppContext, firstScreen, reduce } from '../../../app/app/app.logic';
import { createActions } from '../../../app/actions/actions.logic';
import { run } from '../../bridge';
import { ScreenMain } from '../screenMain/screenMain';
import { ScreenSetup } from '../screenSetup/screenSetup';

export function App() {
  const [state, dispatch] = useReducer(reduce, INITIAL_STATE);

  // The reducer's state is a render-time snapshot, and act() has to
  // ask at CALL time whether a command is already running.
  const busy = useRef(false);
  busy.current = state.busy;

  const actions = useMemo(
    () => createActions({ dispatch, isBusy: () => busy.current, run }),
    [],
  );

  useEffect(() => { void actions.refresh(); }, [actions]);

  const value = useMemo(() => ({ state, actions }), [state, actions]);

  // The CLI's answer decides, and the rule is in `firstScreen` where a
  // test can reach it — see the note there.
  const screen = firstScreen(state.status);

  return (
    <AppContext.Provider value={value}>
      {screen === 'setup' ? <ScreenSetup /> : <ScreenMain />}
    </AppContext.Provider>
  );
}
