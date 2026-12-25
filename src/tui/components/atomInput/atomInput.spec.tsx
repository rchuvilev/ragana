// The one piece of this shell that reads raw bytes, so the one with a
// test: everything else renders props.
//
// 🔴 The Ctrl case is the regression this file exists for. The screen's
// commands are Ctrl chords, and a field that appended every byte it
// received would both swallow them and write a `\x07` into the query.

import { expect, test } from 'bun:test';
import { useState } from 'react';
import { render } from 'ink-testing-library';
import { AtomInput } from './atomInput';

/** Ink applies input on the next tick; the frame is read after it. */
const tick = () => new Promise((r) => setTimeout(r, 20));

function Harness({ onSubmit }: { onSubmit?: (value: string) => void }) {
  const [value, setValue] = useState('');
  return (
    <AtomInput
      value={value}
      placeholder="ask"
      onChange={setValue}
      onSubmit={onSubmit ?? (() => {})}
    />
  );
}

test('the placeholder shows until something is typed', async () => {
  const { lastFrame, stdin } = render(<Harness />);
  expect(lastFrame()).toContain('ask');
  stdin.write('hi');
  await tick();
  expect(lastFrame()).toContain('hi');
  expect(lastFrame()).not.toContain('ask');
});

test('backspace removes the last character', async () => {
  const { lastFrame, stdin } = render(<Harness />);
  stdin.write('abc');
  await tick();
  stdin.write('\x7F');
  await tick();
  expect(lastFrame()).toContain('ab');
});

test('Enter submits what was typed', async () => {
  let submitted = '';
  const { stdin } = render(<Harness onSubmit={(v) => { submitted = v; }} />);
  stdin.write('query');
  await tick();
  stdin.write('\r');
  await tick();
  expect(submitted).toBe('query');
});

test("🔴 a Ctrl chord is left for the screen and never typed", async () => {
  const { lastFrame, stdin } = render(<Harness />);
  stdin.write('q');
  await tick();
  stdin.write('\x07'); // Ctrl+G — the screen's "the block an agent gets"
  await tick();
  expect(lastFrame()).toContain('q');
  expect(lastFrame()).not.toContain('\x07');
});
