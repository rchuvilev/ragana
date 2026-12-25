// A vertical list of the menu: the rows, the cursor, and the one
// property that is not obvious — what identifies a row.

import { expect, test } from 'bun:test';
import { render } from 'ink-testing-library';
import { BlockMenuColumn, windowStart } from './blockMenuColumn';

const plain = (frame: string | undefined): string =>
  (frame ?? '').replace(/\x1b\[[0-9;]*m/g, '');

test('the cursor marks one row, and the rest keep their place', () => {
  const rows = [{ label: 'default' }, { label: 'work', note: '(current)' }];
  const frame = plain(render(<BlockMenuColumn rows={rows} at={1} active width={40} />).lastFrame());
  const lines = frame.split('\n').filter((l) => l.trim());
  expect(lines[0]).toContain('  default');
  expect(lines[1]).toContain('› work');
  expect(lines[1]).toContain('(current)');
});

test('an empty list says why it is empty', () => {
  const frame = plain(render(
    <BlockMenuColumn rows={[]} at={0} active width={40} empty="no links yet" />,
  ).lastFrame());
  expect(frame).toContain('no links yet');
});

test('🔴 two rows with the same label are two rows', () => {
  // A saved search is labelled by its PROMPT, and the same question
  // asked twice is two files with one label. Keyed by the label,
  // React warned about the duplicate and is free to collapse or
  // reorder them — which puts the cursor on a row that acts on the
  // other file. `id` is the key wherever a list has one.
  const rows = [
    { id: 'a.json', label: 'что решили', note: '10:00' },
    { id: 'b.json', label: 'что решили', note: '11:00' },
  ];
  const frame = plain(render(<BlockMenuColumn rows={rows} at={0} active width={60} />).lastFrame());
  expect(frame.split('\n').filter((l) => l.includes('что решили'))).toHaveLength(2);
  expect(frame).toContain('10:00');
  expect(frame).toContain('11:00');
});

test('🔴 a long list shows `visible` rows and scrolls with the cursor', () => {
  // Fifty saved searches drawn whole make the frame taller than the
  // terminal, and ink stops diffing a frame it cannot address — it
  // clears the screen and paints all of it on every arrow key.
  const rows = Array.from({ length: 10 }, (_, i) => ({ id: `${i}`, label: `row ${i}` }));
  const lines = (at: number) => plain(
    render(<BlockMenuColumn rows={rows} at={at} active width={40} visible={3} />).lastFrame(),
  ).split('\n').filter((l) => l.trim());

  expect(lines(0)).toHaveLength(3);
  expect(lines(0)[0]).toContain('› row 0');
  // Something below, nothing above.
  expect(lines(0)[2]).toContain('↓ row 2');
  expect(lines(0).join('\n')).not.toContain('↑');

  // The cursor sits in the middle, the edges say there is more.
  expect(lines(5)[0]).toContain('↑ row 4');
  expect(lines(5)[1]).toContain('› row 5');
  expect(lines(5)[2]).toContain('↓ row 6');

  // At the end the window stops rather than the cursor.
  expect(lines(9)).toHaveLength(3);
  expect(lines(9)[2]).toContain('› row 9');
  expect(lines(9).join('\n')).not.toContain('↓');
});

test('windowStart keeps the cursor inside, and never runs off either end', () => {
  for (let len = 1; len <= 12; len += 1) {
    for (let at = 0; at < len; at += 1) {
      const start = windowStart(at, len, 3);
      expect(start).toBeGreaterThanOrEqual(0);
      expect(start + Math.min(3, len)).toBeLessThanOrEqual(len);
      expect(at).toBeGreaterThanOrEqual(start);
      expect(at).toBeLessThan(start + Math.min(3, len));
    }
  }
});
