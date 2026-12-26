// The menu: what the interface can do, as data.
//
// 🔴 EVERY ENTRY NAMES AN ACTION, and every action is one CLI command.
// The screen walks this table and calls what an entry names — it never
// decides what a command does, which is the same rule the skill and the
// prompt hook follow. A new command is an entry here plus an action,
// never a new branch inside a component.

/** What the third column shows once a subcommand is chosen. */
export type Pane =
  /** The projects, as the CLI lists them. Enter switches to one. */
  | { kind: 'projects' }
  /** The links --add created. Enter removes one; the documents stay. */
  | { kind: 'links' }
  /**
   * A line to type. Enter runs the action with it.
   *
   * 🔴 Creating is `useProject`, not an action of its own: any command
   * creates the project it names, so "create" and "switch to" are the
   * same call. A second action would be a second way to do one thing.
   */
  | {
    kind: 'text';
    act: 'useProject' | 'renameProject' | 'addPath' | 'startMcp';
    placeholder: string;
    /**
     * What the field starts with, when a sensible value exists.
     *
     * 🔴 A PRESET IS NOT A PLACEHOLDER. The placeholder is grey text
     * that vanishes and submits as empty; the port field has a real
     * default (53901) that a person should be able to accept with one
     * Enter, or edit. Those are different things and the port needs
     * the second one.
     */
    preset?: string;
  }
  /**
   * Destructive: two buttons, and the cursor starts on the harmless one.
   *
   * 🔴 `act` IS DISPATCHED ON, not decoration. It named one action
   * while the screen called `removeProject` unconditionally, so a
   * second confirm entry would silently have deleted the project —
   * the worst possible failure for a confirmation dialog. See the
   * `confirm` case in screenMain.
   */
  | { kind: 'confirm'; act: 'removeProject' | 'uninstallAgents' }
  /**
   * Where to install: the home directory, or this project.
   *
   * 🔴 THE TWO ROWS ARE THE CLI'S ANSWER, not two paths written here
   * — `--status --json` carries `install.global` and
   * `install.project`. The hook and the skill carry the project they
   * were installed with, so the home is the useful default and the
   * cursor starts there; a repository with its own base is the case
   * the second row exists for.
   */
  | { kind: 'scope'; act: 'installSkill' | 'installCommand' }
  /** Nothing to fill in — Enter runs it. */
  | {
    kind: 'run';
    act: 'openDocs' | 'index' | 'installSkill' | 'installCommand' | 'installCodexCommand'
      | 'projectRepo' | 'stopMcp';
  }
  /**
   * The CLI's flag index, as a list the cursor walks.
   *
   * 🔴 ON THE SCREEN AND NOT IN THE SCROLLBACK, which is where it
   * first went: a reference is something you read WHILE deciding
   * what to type, and the scrollback puts it above the question and
   * then scrolls it away the moment anything else is printed. The
   * rows are the lines of `--help` — the command's own list, never a
   * second one written here.
   *
   * 🔴 AND IT IS THE SAME THREE ROWS AS EVERY OTHER LIST. It used to
   * take whatever height the terminal had left, which made it the one
   * entry whose level was a different size: the help line and the
   * footer stepped down on arrival and back up on leaving. It scrolls
   * instead.
   */
  | { kind: 'flags' }
  /** The question. Enter searches, Ctrl+G builds the block an agent gets. */
  | { kind: 'prompt' }
  /**
   * What the last search found, as a walkable list.
   *
   * 🔴 IT HOLDS NO STATE OF ITS OWN. The rows are the newest
   * `citations` entry of `printed`, which is where every answer
   * already goes — a second copy kept for this screen would be a
   * second thing to clear, and the one that gets forgotten. Enter
   * prints the chosen citation into the scrollback again, where the
   * answer scrolled away.
   */
  | { kind: 'results' }
  /**
   * The options panel, as an entry of the bar.
   *
   * 🔴 THE ONE PANE THAT OPENS A SCREEN INSTEAD OF RUNNING ANYTHING.
   * The panel was reachable only by Ctrl+O, which is a key nobody
   * finds unless the help line still has room for it — and with
   * seven other entries it no longer does. The chord still works.
   */
  | { kind: 'settings' };

export interface MenuItem {
  label: string;
  /** One line, shown in the header while this entry is chosen. */
  hint: string;
  pane: Pane;
}

export interface MenuType {
  /**
   * The glyph in front of the entry on the bar.
   *
   * ⚠️ Emoji width is the terminal's own business and several of
   * these carry a variation selector (⚙️ 🗃️): some terminals draw
   * them one cell wide, some two. Ink measures the string to lay the
   * bar out, so where the two disagree the bar comes out a cell or
   * two off — it truncates rather than wraps, which is the graceful
   * end of that, but it is why the bar's width is measured and not
   * computed.
   */
  icon: string;
  label: string;
  /**
   * 🔴 NO `hint` HERE, and there was one. The bar and the list under
   * it are on screen together, so there is no level the cursor is
   * "on" — `hintOf` always describes the ITEM, which is what Enter
   * acts on. Six strings nothing read are six strings that go stale.
   */
  items: readonly MenuItem[];
}
