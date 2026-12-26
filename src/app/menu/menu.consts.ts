import type { MenuType } from './menu.d';

/**
 * 🔴 AN ENTRY WITH ONE ITEM HAS NO LIST OF ITS OWN. Enter on the bar
 * goes straight to what that item does — the projects for "Active
 * project", the question for "Search!", the run itself for "(Re)Index".
 * A list of one is a keystroke that asks nothing, and the three
 * commands people reach for most were behind exactly that.
 *
 * It is derived from the table, never declared: an entry that grows a
 * second item becomes a list by itself, and one that loses its second
 * stops being one. See `solo` in screenMain.logic.ts.
 */
export const MENU: readonly MenuType[] = [
  {
    icon: '🎯',
    label: 'Active project',
    items: [
      {
        label: 'Active project',
        hint: 'every command works in the project chosen here; the CLI remembers it',
        pane: { kind: 'projects' },
      },
    ],
  },
  {
    icon: '📋',
    label: 'Project actions',
    items: [
      {
        label: 'Create',
        hint: 'a name becomes a directory, and the new project becomes the active one',
        pane: { kind: 'text', act: 'useProject', placeholder: 'a name for the new project' },
      },
      {
        label: 'Rename',
        hint: 'renames the active project; the choice follows it',
        pane: { kind: 'text', act: 'renameProject', placeholder: 'a new name' },
      },
      {
        label: 'Delete',
        hint: 'the index, the links and the history — the original documents are untouched',
        pane: { kind: 'confirm', act: 'removeProject' },
      },
    ],
  },
  {
    icon: '📁',
    label: 'Content',
    items: [
      {
        label: 'Open dir',
        hint: 'the documents folder, in the file manager',
        pane: { kind: 'run', act: 'openDocs' },
      },
      {
        label: 'Add symlink',
        // 🔴 Tab IS NAMED HERE AND NOT IN THE HELP LINE. The line at
        // the bottom carries the chords that work everywhere, and it
        // is already 85 cells; this key works in one field, and the
        // hint is the line that describes what that field does.
        hint: 'a link, not a copy: the originals stay · Tab completes the path',
        // 🔴 THE PLACEHOLDER SAYS ABSOLUTE BECAUSE A RELATIVE ONE IS A
        // TRAP. `addLink` calls resolve(), which resolves against the
        // CWD OF THE CHILD PROCESS — the directory `ragana` was
        // started in, not anything on this screen. "docs" therefore
        // means something different depending on where the interface
        // was launched, and the failure is a link to a path that was
        // never meant. Relative still works; it is just not what the
        // field asks for.
        pane: {
          kind: 'text',
          act: 'addPath',
          placeholder: 'an absolute path to a folder or a file',
        },
      },
      {
        label: 'Remove symlink',
        hint: 'removes the link only; reindex to drop its excerpts',
        pane: { kind: 'links' },
      },
    ],
  },
  {
    icon: '🗃️',
    label: '(Re)Index',
    items: [
      {
        label: 'Run',
        hint: 'incremental: unchanged files are not read again. Esc stops it',
        pane: { kind: 'run', act: 'index' },
      },
    ],
  },
  {
    icon: '🔎',
    label: 'Search!',
    items: [
      {
        label: 'Prompt',
        hint: 'Enter searches · Ctrl+G shows the block an agent would be handed',
        pane: { kind: 'prompt' },
      },
    ],
  },
  {
    icon: '✅',
    label: 'Results',
    items: [
      {
        label: 'Results',
        hint: 'every search this project has answered · Enter prints one again',
        pane: { kind: 'results' },
      },
    ],
  },
  {
    icon: '🤖',
    label: 'Agents',
    items: [
      {
        label: 'Install skill',
        hint: 'a prompt hook and the ragana-search skill — choose where they go',
        pane: { kind: 'scope', act: 'installSkill' },
      },
      {
        label: 'Setup Claude /ragana-search',
        hint: 'a slash command that applies the skill to what you type',
        pane: { kind: 'scope', act: 'installCommand' },
      },
      {
        label: 'Setup Codex /ragana-search',
        hint: 'the same command for Codex, in ~/.codex — it carries the rules itself',
        pane: { kind: 'run', act: 'installCodexCommand' },
      },
      {
        // 🔴 THE WAY BACK OUT, which the menu offered no way to do:
        // every entry above writes into the user's settings.json, and
        // undoing it meant editing that file by hand. It sweeps both
        // scopes and Codex, because "is it gone?" must not depend on
        // remembering where it went.
        label: 'Remove from agents',
        hint: 'takes out the hook, the skill and the commands · documents and index untouched',
        pane: { kind: 'confirm', act: 'uninstallAgents' },
      },
    ],
  },
  {
    icon: '🔌',
    label: 'MCP server',
    items: [
      {
        // 🔴 A PRESET, NOT A PLACEHOLDER: 53901 is the CLI's own
        // default, so Enter on an untouched field is the common case
        // and must work without typing anything.
        label: 'Start MCP',
        hint: 'serves ragana_search over HTTP for MCP clients · Enter accepts the port shown',
        pane: {
          kind: 'text', act: 'startMcp',
          placeholder: 'a port for the server',
          preset: '53901',
        },
      },
      {
        label: 'Stop MCP',
        hint: 'stops the server started from this workspace and frees its port',
        pane: { kind: 'run', act: 'stopMcp' },
      },
    ],
  },
  {
    icon: '⚙️',
    label: 'Settings',
    items: [
      {
        label: 'Settings',
        hint: 'search mode, threshold, citations, speech and page recognition · Ctrl+O',
        pane: { kind: 'settings' },
      },
    ],
  },
  {
    icon: '🚩',
    label: 'CLI flags',
    items: [
      {
        label: 'CLI flags',
        // The CLI's own help, printed into the scrollback: a list
        // written out here would be a second index, and the one that
        // forgets the flag somebody added yesterday.
        hint: 'every flag the command takes, as the command itself lists them',
        pane: { kind: 'flags' },
      },
    ],
  },
  {
    icon: '💻',
    label: 'Project repo',
    items: [
      {
        label: 'Project repo',
        hint: 'where the sources live — the URL package.json publishes',
        pane: { kind: 'run', act: 'projectRepo' },
      },
    ],
  },
];
