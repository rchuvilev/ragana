import { Box } from 'ink';
import { AtomLine } from '../atomLine/atomLine';
import type { BlockMenuColumnProps } from './blockMenuColumn.d';

/**
 * One vertical list of the menu: the rows, and a heading if it was
 * given one.
 *
 * 🔴 AN INACTIVE COLUMN KEEPS ITS CURSOR, dimmed. The dropdown and the
 * pane beside it read left to right — which command, what it acts on —
 * and a list that forgot its choice when the keyboard moved on would
 * make the path you walked invisible.
 *
 * The heading is optional because the bar above these lists already
 * names the branch they hang from; passing one again would print the
 * same word twice, one line apart.
 */
/**
 * Where the window on a long list starts.
 *
 * 🔴 DERIVED FROM THE CURSOR, NOT REMEMBERED. A scroll offset kept in
 * state is a second place the position lives, and the two drift the
 * moment the list changes under it — a search is deleted, a project
 * is added. The cursor sits in the middle of the window except at the
 * ends, where the window stops rather than the cursor.
 */
export function windowStart(at: number, len: number, visible: number): number {
  if (len <= visible) return 0;
  const centred = at - Math.floor((visible - 1) / 2);
  return Math.min(Math.max(0, centred), len - visible);
}

export function BlockMenuColumn({
  title, rows, at, active, width, empty, visible,
}: BlockMenuColumnProps) {
  const span = visible && visible > 0 ? visible : rows.length;
  const start = windowStart(at, rows.length, span);
  const shown = rows.slice(start, start + span);
  return (
    // paddingRight, because a label as long as the column had nothing
    // between it and the next one: "Add /ragana:searchthe skill runs…".
    <Box flexDirection="column" width={width} paddingRight={1} flexShrink={0}>
      {title ? <AtomLine text={title} tone={active ? 'accent' : 'plain'} bold /> : null}
      {rows.length === 0 ? <AtomLine text={empty ?? '—'} tone="plain" /> : null}
      {/* 🔴 ONE COLOURED SEGMENT PER ROW, not three. Every <Text> with
          a colour is an escape sequence the terminal has to parse and a
          style run it has to lay out, and the frame is written again on
          every keystroke — the marker travels inside the label for
          exactly that reason. */}
      {shown.map((row, offset) => {
        const i = start + offset;
        // 🔴 THE EDGES SAY THERE IS MORE, AND COST NO ROW. Three
        // visible rows cannot spare one for a scrollbar, so the
        // marker column carries it: the top row shows ↑ when
        // something is above, the bottom ↓ when something is below,
        // and the cursor wins over both — which it can, because a
        // centred window puts the cursor between the edges.
        const mark = i === at ? '›'
          : offset === 0 && start > 0 ? '↑'
            : offset === shown.length - 1 && start + span < rows.length ? '↓'
              : ' ';
        return (
        // 🔴 THE KEY IS `id` WHERE THERE IS ONE. A project and a link
        // have unique names; a saved search is keyed by its PROMPT,
        // and the same question asked twice is two files with one
        // label — React warned about the duplicate and may collapse
        // or reorder such rows, which would put the cursor on a row
        // that acts on the other file.
        <Box key={row.id ?? row.label} flexDirection="row" gap={1}>
          <AtomLine
            text={`${mark} ${row.label}`}
            // 🔴 ONLY THE CURSOR IS COLOURED. Everything that is not
            // the selection, a warning or the program talking about
            // itself is the common colour — a list where every row
            // had a shade of its own was a list with no cursor.
            tone={row.bad ? 'warn' : i === at && active ? 'accent' : 'plain'}
            bold={i === at && active}
            wrap="truncate"
          />
          {row.note ? <AtomLine text={row.note} tone="muted" wrap="truncate" /> : null}
        </Box>
        );
      })}
    </Box>
  );
}
