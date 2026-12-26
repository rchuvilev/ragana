import type { Dispatch, NoticeKind } from '../app/app.d';
import type { CliResult } from '../bridge/bridge.d';
import type { IndexOptions, Options, SearchOptions } from '../options/options.d';
import type { JsonResult, RunCli } from '../bridge/bridge.d';

export interface Deps {
  dispatch: Dispatch;
  /** Read at call time, not at render time: one command runs at a time. */
  isBusy: () => boolean;
  /** How THIS shell starts the CLI — the only thing it has to provide. */
  run: RunCli;
}

/**
 * What every action is handed.
 *
 * 🔴 THE SHARED SHAPE OF A COMMAND LIVES IN `act`, and each action
 * folder only says what its own command is. busy, the error notice and
 * going idle again are decided once — an action that handled them
 * itself would be the one that forgets, and the screen would stay busy
 * forever after a failure nobody saw.
 */
export interface ActionContext {
  dispatch: Dispatch;
  /** The CLI, raw: for commands whose output is text and not JSON. */
  run: RunCli;
  /** The CLI with `--json` appended and the answer parsed. */
  json<T>(
    args: string[],
    onProgress?: ((line: string) => void) | null,
  ): Promise<JsonResult<T>>;
  /** A sentence for the person at the screen. Empty text clears it. */
  say(text: string, kind?: NoticeKind): void;
  /** One command at a time, errors caught, idle at the end. */
  act(note: string, fn: () => Promise<void>): Promise<void>;
  /** Hand this to `run`/`json` for commands that report their progress. */
  onProgress(line: string): void;
  /** The results area goes blank before a command that will fill it. */
  clearResults(): void;
  /**
   * A command whose answer is a sentence: the CLI's own words on
   * failure, because it already says why better than a screen could.
   */
  report(result: CliResult, okText: string): void;
}

/**
 * Everything a screen can ASK FOR. No screen builds a command line: it
 * calls one of these, and the flags are assembled in the action.
 */
export interface AppActions {
  refresh(): Promise<void>;
  /**
   * The MCP server. An empty port means the CLI's default (53901).
   *
   * 🔴 It returns as soon as the server HAS the port, not when the
   * server exits — it never exits. See mcp.logic.ts.
   */
  startMcp(port: string): Promise<void>;
  stopMcp(): Promise<void>;
  /**
   * 🔴 The options are PASSED IN, not read from somewhere. An action
   * has no state; the screen holds the panel's values and hands them
   * over, so what ran is always what was on screen.
   */
  search(query: string, options: SearchOptions): Promise<void>;
  agentBlock(query: string, options: SearchOptions): Promise<void>;
  index(options: IndexOptions): Promise<void>;

  /** Project: the directory a command works in. */
  useProject(name: string): Promise<void>;
  renameProject(name: string): Promise<void>;
  removeProject(name: string): Promise<void>;
  /** Takes the hook, the skill and the slash commands back out. */
  uninstallAgents(): Promise<void>;

  /**
   * Steps into a SAVED search: reads it back and opens it as a list
   * of its sources, one line each.
   *
   * It reads the log through the CLI rather than from anything this
   * session holds — `<project>/searches/` is written by every
   * surface, the hook included, and outlives the process.
   */
  openSearch(file: string): Promise<void>;
  /** Prints one source of the opened search into the scrollback. */
  showSource(index: number): void;

  /** Content: the folder and the links into it. */
  openDocs(): Promise<void>;
  addPath(path: string): Promise<void>;
  removeLink(name: string): Promise<void>;

  /**
   * Installs the models, the runtime and the external programs.
   *
   * The first screen offers it when `--status` says the environment is
   * not ready; it refreshes afterwards, which is what takes the
   * interface on to the menu.
   */
  setup(): Promise<void>;

  /** Agents: the hook with the skill, and the slash command in two editors. */
  /** `local` writes into ./.claude instead of ~/.claude. */
  installSkill(local?: boolean): Promise<void>;
  installCommand(local?: boolean): Promise<void>;
  installCodexCommand(): Promise<void>;
  /** Loads the CLI's flag index into the state, for the pane. */
  loadFlags(): Promise<void>;
  /** Opens the sources in whatever the system opens a URL with. */
  projectRepo(): Promise<void>;

  /** The panel writes back through this; nothing else changes options. */
  setOptions(options: Options): void;
  /**
   * Persists the indexing half into the project.
   *
   * Separate from `setOptions` because it is the half that OUTLIVES
   * the session: which languages the scans are in is a property of the
   * corpus, and retyping it before every run is how an archive gets
   * read in the wrong alphabet. Writes queue rather than compete.
   */
  saveSettings(options: IndexOptions): Promise<void>;
}
