// Where the interface starts — and now the only place a screen is
// drawn at all.
//
// 🔴 ONE SHELL. There used to be a second one: a Neutralino window
// under src/gui/, React over a WebView, 40 MB of platform binaries and
// 27 component tests of its own. It rendered the same state module
// through a second set of components, and every change to a screen had
// to be made twice or the two would answer differently. The terminal
// already had everything it needed — so the window was deleted rather
// than kept in step.
//
// Ink and not @opentui: both are React on a terminal, but opentui
// dragged typescript (23 MB) and react-devtools-core (16 MB) into the
// package for an interface that draws text, and its only feature we
// relied on — <scrollbox> — is replaced by <Static>, which writes into
// the terminal's own scrollback instead of inventing a viewport.

import { render } from 'ink';
import { App } from './components/App/App';

export async function runTui(): Promise<number> {
  // waitUntilExit resolves when the app unmounts — Ctrl+C, or a screen
  // calling exit(). Returning before that would tear the frame down
  // mid-draw.
  // 🔴 `incrementalRendering` IS OFF, AND IT WAS TRIED. Ink's diffing
  // writer rewrites a line from the first column that differs and
  // does NOT erase what was after it: stepping the bar from "Content"
  // to "Agents" left `ragana › CAgents` in the header, and a frame
  // whose height changed was appended below the old one instead of
  // over it — two bars and two help lines on screen. Replayed through
  // a VT at 30 rows, both reproduce.
  //
  // What it costs to do without: the picture is in the live frame, so
  // every render repaints its sixteen rows. Measured over the same
  // five keypresses, 34 150 bytes against 10 126 with diffing on.
  // That is the price of the picture being part of the screen rather
  // than a banner in the scrollback — a correct frame is not
  // negotiable, the cheap one was.
  //
  // 🔴 FIFTEEN FRAMES A SECOND, not ink's thirty. Nothing here
  // animates, so the only thing a higher cadence buys is 66 ms off a
  // keystroke — and it buys it by giving a slow terminal (JetBrains'
  // JediTerm, xterm.js without GPU) twice as many frames to paint.
  // It matters more now than it did: a frame is 34 KB / 5 keys.
  const { waitUntilExit } = render(<App />, { maxFps: 15 });
  await waitUntilExit();
  return 0;
}
