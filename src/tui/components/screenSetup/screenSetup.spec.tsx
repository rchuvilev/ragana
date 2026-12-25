// The first screen on a machine with nothing installed.
//
// 🔴 WHAT IT HAS TO GET RIGHT is which screen is on at all: the gate
// is `status.ready`, and the way off this screen is the refresh that
// `setup` ends with. A gate that read anything held in the interface
// would strand somebody on a screen whose job was already done.

import { expect, test } from 'bun:test';
import { render } from 'ink-testing-library';
import type { AppActions } from '../../../app/actions/actions.d';
import type { AppState, StatusData } from '../../../app/app/app.d';
import { AppContext, firstScreen } from '../../../app/app/app.logic';
import { INITIAL_STATE } from '../../../app/app/app.consts';
import { ScreenSetup } from './screenSetup';
import { INSTALL_LABEL } from './screenSetup.consts';

const tick = () => new Promise((r) => setTimeout(r, 20));
const plain = (frame: string | undefined): string =>
  (frame ?? '').replace(/\x1b\[[0-9;]*m/g, '');

const status = (ready: boolean | undefined): StatusData =>
  ({ project: 'work', files: 2, chunks: 9, ...(ready === undefined ? {} : { ready }) });

function mount(state: Partial<AppState>, actions: Partial<AppActions> = {}) {
  const value = {
    state: { ...INITIAL_STATE, ...state } as AppState,
    actions: actions as AppActions,
  };
  return render(
    <AppContext.Provider value={value}><ScreenSetup /></AppContext.Provider>,
  );
}

test('the button is the only thing on the screen', () => {
  const frame = plain(mount({ status: status(false) }).lastFrame());
  expect(frame).toContain(INSTALL_LABEL);
  expect(frame).toContain('Enter install');
});

test('Enter installs, and only once it is not already running', async () => {
  let calls = 0;
  const actions = { setup: async () => { calls += 1; } };
  const { stdin } = mount({ status: status(false) }, actions);
  stdin.write('\r');
  await tick();
  expect(calls).toBe(1);

  const busy = mount({ status: status(false), busy: true }, actions);
  busy.stdin.write('\r');
  await tick();
  expect(calls).toBe(1);
});

test('while it runs the progress takes the button\'s place', () => {
  const frame = plain(mount({
    status: status(false), busy: true, progress: 'installing the embedding model…',
  }).lastFrame());
  expect(frame).toContain('installing the embedding model…');
  expect(frame).not.toContain(INSTALL_LABEL);
  expect(frame).toContain('Esc cancel');
});

test('🔴 the gate is ready === false, and nothing else', () => {
  // Three states that must NOT gate: before the status answers (where
  // drawing the menu and replacing it would reprint the session), a
  // prepared machine, and a CLI too old to report it — the last must
  // not lock anybody out of a base that works.
  expect(firstScreen(status(false))).toBe('setup');
  // 🔴 A status that never answered is the menu and NOT a held-back
  // screen: a failed --status leaves it null for good, and the
  // warning it logged is rendered by the menu. Blank forever was the
  // first version of this.
  expect(firstScreen(null)).toBe('main');
  expect(firstScreen(status(true))).toBe('main');
  expect(firstScreen(status(undefined))).toBe('main');
});
