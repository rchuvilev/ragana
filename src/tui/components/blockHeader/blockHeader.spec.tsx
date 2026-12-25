// The one line of the live frame that says what is running and where
// the cursor is. The tagline and the privacy line under it are parked
// (see blockHeader.tsx), the picture with them.

import { expect, test } from 'bun:test';
import { render } from 'ink-testing-library';
import { BlockHeader } from './blockHeader';
import { ICON, TITLE } from './blockHeader.consts';

test('the name and where the cursor is, on one line', () => {
  const { lastFrame } = render(<BlockHeader path={['work', 'Content']} />);
  const frame = (lastFrame() ?? '').replace(/\x1b\[[0-9;]*m/g, '');
  const lines = frame.split('\n').filter((l) => l.trim());
  expect(lines.length).toBe(1);
  expect(lines[0]).toContain(ICON.name);
  // 🔴 Two styled segments and no gap: whatever strips the styling
  // still has to read the name as one word.
  expect(lines[0]).toContain(TITLE);
  expect(lines[0]).toContain('› work › Content');
});

test('🔴 the first line carries the path, and only it changes', () => {
  // One list is on screen at a time, so this is what says which list
  // it is. The other two are the program saying what it is.
  const a = (render(<BlockHeader path={['work', 'Content']} />).lastFrame() ?? '');
  const b = (render(<BlockHeader path={['work', 'Content', 'Remove symlink']} />).lastFrame() ?? '');
  expect(a).toContain('› work › Content');
  expect(b).toContain('› work › Content › Remove symlink');
});

test('🔴 a long path truncates, it never wraps', () => {
  // One line is the whole header now, and a second one would push
  // everything below it down a row on a frame that is repainted
  // whole. The path has no bound — a project name plus two levels.
  const { lastFrame } = render(
    <BlockHeader path={['a-rather-long-project-name', 'Content', 'Remove symlink']} />,
  );
  const frame = (lastFrame() ?? '').replace(/\x1b\[[0-9;]*m/g, '');
  expect(frame.split('\n').filter((l) => l.trim()).length).toBe(1);
  expect(frame).toContain(ICON.name);
});
