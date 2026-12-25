// The panel's keys, against the real state module.
//
// The provider is the only thing faked: a screen reads the context, and
// what is interesting here is that ↑↓←→ and typing reach the options
// that the search will actually be run with.

import { expect, test } from 'bun:test';
import { useState } from 'react';
import { render } from 'ink-testing-library';
import type { AppActions } from '../../../app/actions/actions.d';
import type { IndexOptions, Options } from '../../../app/options/options.d';
import { AppContext } from '../../../app/app/app.logic';
import { DEFAULT_OPTIONS } from '../../../app/options/options.consts';
import { INITIAL_STATE } from '../../../app/app/app.consts';
import { ScreenOptions } from './screenOptions';

const tick = () => new Promise((r) => setTimeout(r, 20));

/** The last options the panel wrote, so a test can read them back. */
let latest: Options = INITIAL_STATE.options;
/** Every indexing half the panel asked to PERSIST, in order. */
let saved: IndexOptions[] = [];

/** What `--status --json` reported — the numbers the panel shows. */
const DEFAULTS = { k: 10, minScore: 0.811, maxChars: 4000 };

function Harness() {
  const [options, setOptions] = useState(INITIAL_STATE.options);
  latest = options;
  const value = {
    state: {
      ...INITIAL_STATE,
      options,
      status: { project: 'p', files: 1, chunks: 1, defaults: DEFAULTS },
    },
    actions: {
      setOptions,
      saveSettings: async (index: IndexOptions) => { saved.push(index); },
    } as unknown as AppActions,
  };
  return (
    <AppContext.Provider value={value}>
      <ScreenOptions />
    </AppContext.Provider>
  );
}

test('both groups and every option are on screen', () => {
  const { lastFrame } = render(<Harness />);
  const frame = lastFrame() ?? '';
  for (const label of ['SEARCH', 'INDEXING', 'mode', 'citations', 'speech', 'ocr languages']) {
    expect(frame).toContain(label);
  }
});

test('→ walks a choice and writes it back', async () => {
  const { stdin, lastFrame } = render(<Harness />);
  stdin.write('\x1b[C'); // right arrow, on the first field (mode)
  await tick();
  expect(latest.search.mode).toBe('vector');
  expect(lastFrame()).toContain('vector');
});

test('↓ moves the cursor, and the arrows then edit THAT field', async () => {
  const { stdin } = render(<Harness />);
  stdin.write('\x1b[B'); // down: mode -> citations (a text field)
  stdin.write('\x1b[B'); // down: citations -> min score
  await tick();
  stdin.write('\x1b[C'); // a text field ignores the arrows
  await tick();
  expect(latest.search.mode).toBe('hybrid');
  expect(latest.search.minScore).toBe('');
});

test('🔴 typing lands in the selected text field, not in the question', async () => {
  const { stdin } = render(<Harness />);
  stdin.write('\x1b[B'); // down to "citations"
  await tick();
  stdin.write('3');
  await tick();
  expect(latest.search.k).toBe('3');
});

test('🔴 keys that arrive together are not applied to a stale cursor', async () => {
  // Written in one batch, so no render happens between them: ↓ ↓ ↓ ↓ →
  // used to step the field the cursor had LEFT, and → → moved a choice
  // one place instead of two.
  const { stdin } = render(<Harness />);
  stdin.write('\x1b[B'); stdin.write('\x1b[B');
  stdin.write('\x1b[B'); stdin.write('\x1b[B');
  stdin.write('\x1b[C');                       // on "speech" by now
  await tick();
  expect(latest.index.media).toBe(false);
  expect(latest.search.mode).toBe('hybrid');    // the field it left is untouched
});

test('🔴 two steps in one batch are two steps', async () => {
  const { stdin } = render(<Harness />);
  stdin.write('\x1b[C'); stdin.write('\x1b[C');
  await tick();
  expect(latest.search.mode).toBe('lexical');   // hybrid -> vector -> lexical
});

test('a toggle flips with either arrow', async () => {
  const { stdin } = render(<Harness />);
  for (let i = 0; i < 4; i++) stdin.write('\x1b[B'); // down to "speech"
  await tick();
  stdin.write('\x1b[D');
  await tick();
  expect(latest.index.media).toBe(false);
});

test('🔴 an indexing change is PERSISTED as it is made', async () => {
  // These settings belong to the corpus, not to the session: a
  // language set once has to survive a restart, or an archive gets
  // indexed in the wrong alphabet and nothing says so.
  saved = [];
  const { stdin } = render(<Harness />);
  for (let i = 0; i < 4; i++) stdin.write('\x1b[B'); // down to "speech"
  await tick();
  stdin.write('\x1b[C');
  await tick();
  expect(saved.at(-1)?.media).toBe(false);
});

test('a search change is NOT persisted — it is this session\'s', async () => {
  const { stdin } = render(<Harness />);
  await tick();
  // Cleared AFTER mounting: a panel torn down by an earlier test
  // writes on its way out, which is the behaviour below.
  saved = [];
  stdin.write('\x1b[C');   // mode: hybrid -> vector
  await tick();
  expect(latest.search.mode).toBe('vector');
  expect(saved).toHaveLength(0);
});

test('🔴 a letter never reaches a number field', async () => {
  // `--k abc` reaches the CLI as NaN and the search answers nothing
  // with no explanation, so the key is filtered rather than the value
  // checked afterwards.
  const { stdin } = render(<Harness />);
  stdin.write('\x1b[B');   // down to "citations"
  await tick();
  stdin.write('7');
  await tick();
  expect(latest.search.k).toBe('7');
  stdin.write('a');
  await tick();
  expect(latest.search.k).toBe('7');
});

test('🔴 an empty field SHOWS what the command would do', async () => {
  // "the command decides" told nobody what it had decided, and the
  // number may not be written here — it is read out of --status.
  const { lastFrame } = render(<Harness />);
  const frame = lastFrame() ?? '';
  expect(frame).toContain('10 (default)');
  expect(frame).toContain('0.811 (default)');
  expect(frame).toContain('4000 (default)');
});

test('Enter on the last row resets every field, on disk too', async () => {
  saved = [];
  const { stdin } = render(<Harness />);
  stdin.write('\x1b[C');                            // mode -> vector
  for (let i = 0; i < 4; i++) stdin.write('\x1b[B'); // down to "speech"
  stdin.write('\x1b[C');                            // speech -> off
  await tick();
  expect(latest.search.mode).toBe('vector');
  expect(latest.index.media).toBe(false);

  for (let i = 0; i < 3; i++) stdin.write('\x1b[B'); // down to "reset to defaults"
  await tick();
  stdin.write('\r');
  await tick();
  expect(latest).toEqual(DEFAULT_OPTIONS);
  expect(saved.at(-1)).toEqual(DEFAULT_OPTIONS.index);
});

test('Enter anywhere else does nothing', async () => {
  const { stdin } = render(<Harness />);
  stdin.write('\r');
  await tick();
  expect(latest.search.mode).toBe('hybrid');
});

test('🔴 closing the panel writes the text field', async () => {
  // It is the one field not saved as it is typed: a process per
  // character of "deu+eng" is not a price worth paying.
  const { stdin, unmount } = render(<Harness />);
  await tick();
  saved = [];
  for (let i = 0; i < 6; i++) stdin.write('\x1b[B'); // down to "ocr languages"
  await tick();
  stdin.write('deu');
  await tick();
  expect(saved).toHaveLength(0);
  unmount();
  await tick();
  expect(saved.at(-1)?.lang).toBe('deu');
});
