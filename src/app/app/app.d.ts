// What is on screen, as types.
//
// The state is small on purpose: everything in it is something a
// screen renders. What the CLI answered with beyond that belongs to the
// folder that asked — a citation to citation/, a program to tools/.

import type { AppActions } from '../actions/actions.d';
import type { Citation } from '../citation/citation.d';
import type { IndexOptions, Options } from '../options/options.d';
import type { ToolRow } from '../tools/tools.d';

/** A link `--add` put into the documents folder. */
export interface LinkRow {
  name: string;
  target: string;
  /** The target is gone: the folder was renamed or deleted. */
  broken?: boolean | undefined;
}

/** One saved search, as `--searches --json` lists it. */
export interface SearchRow {
  /** The file name — the key `--searches <file>` takes back. */
  file: string;
  at: string;
  prompt: string;
  sources: number;
}

/** One source of a saved search: where it came from, and the quote. */
export interface SearchSource {
  source: string;
  text: string;
}

/** A saved search read back in full — the one that is open. */
export interface OpenedSearch extends SearchRow {
  items: SearchSource[];
}

/** One project, as `--projects --json` lists it. */
export interface ProjectRow {
  name: string;
  files: number;
  chunks: number;
  current?: boolean | undefined;
}

/** The part of `--status` a screen shows. */
export interface StatusData {
  project: string;
  files: number;
  chunks: number;
  docsDir?: string | undefined;
  tools?: ToolRow[] | undefined;
  links?: LinkRow[] | undefined;
  /** What this project remembers about indexing — the panel's values. */
  indexing?: IndexOptions | undefined;
  /** What a search does with no flags, so the panel can SHOW it. */
  defaults?: SearchDefaults | undefined;
  /**
   * The two places `--install` can write, named by the CLI.
   *
   * 🔴 THE SCREEN OFFERS THE CHOICE AND SPELLS NEITHER PATH. `~` and
   * the working directory are the installer's business; a screen that
   * built them itself would be a second answer to "where did it go",
   * and the one that goes stale. Absent means an older CLI, and the
   * entry then installs globally without asking.
   */
  install?: { global: string; project: string } | undefined;
  /**
   * Whether the models and the runtime are on disk.
   *
   * The CLI decides it (`missingAssets` knows which are optional) and
   * the interface only renders the answer: a screen working it out of
   * the asset list would be a second copy of that rule. Absent means
   * an older CLI, and the interface treats that as ready rather than
   * locking somebody out of their own base.
   */
  ready?: boolean | undefined;
}

/** The numbers the search commands fall back on, as the CLI reports them. */
export interface SearchDefaults {
  k: number;
  minScore: number;
  maxChars: number;
}

export type NoticeKind = 'ok' | 'warn' | 'dim';

/**
 * What the results area is showing.
 *
 * A union and not two optional fields: citations and the agent block are
 * answers to different questions and only one of them can be on screen,
 * which the type should say rather than a convention nobody reads.
 */
export type Results =
  | { kind: 'none' }
  | { kind: 'citations'; items: Citation[] }
  | { kind: 'block'; text: string };

/**
 * One thing that has happened, in the order it happened.
 *
 * 🔴 APPEND-ONLY, AND THAT IS A CONTRACT. <Static> renders an item
 * once and remembers how many it has seen, so a list that ever
 * shrank or reordered would reprint the whole session into the
 * scrollback. Nothing may edit an entry either — it has already been
 * written to a terminal this program does not own.
 *
 * It lives in the STATE and not in the screen: what a command did is
 * the state's to remember, and a screen that accumulated it in a
 * `useState` + `useEffect` pair was one render behind and had to be
 * rebuilt by every renderer that ever wanted the same log.
 */
export type Printed =
  | { kind: 'citations'; items: Citation[] }
  | { kind: 'block'; text: string }
  | { kind: 'log'; text: string; tone: NoticeKind };

export interface AppState {
  status: StatusData | null;
  /** The projects, for the column that lists them. */
  projects: ProjectRow[];
  /**
   * What this project has been asked, newest first.
   *
   * 🔴 IT COMES FROM THE DISK, not from this session. `<project>/
   * searches/` is written by every search any surface makes — the
   * CLI, the hook, the skill — and it outlives the process. A list
   * built from what this run happens to remember would be empty on
   * the first screen after a restart, which is exactly when somebody
   * asks "what did I search for".
   */
  searches: SearchRow[];
  /**
   * The CLI's flag index, as `--help` printed it.
   *
   * Loaded once with the rest of the refresh: it is forty lines of
   * static text, and asking for it when the entry is opened would be
   * a command that runs on a cursor movement.
   */
  flags: string[];
  /**
   * The saved search the cursor has stepped into, with its sources.
   *
   * 🔴 LOADED ON DEMAND AND NOT WITH THE LIST. A log holds every
   * quote it found — this project's biggest is 37 of them — and the
   * list is fifty logs. Reading them all to draw a list of prompts
   * would be megabytes of text for one line each.
   */
  opened: OpenedSearch | null;
  /**
   * 🔴 SHARED, because two things act on it: the panel sets speech and
   * page recognition, and the key that starts indexing has to run with
   * exactly those. Two copies would make the quick command silently
   * drop what somebody had just chosen.
   */
  options: Options;
  /** One command at a time: the CLI is a child process, not a service. */
  busy: boolean;
  progress: string;
  /** Everything the session has printed into the scrollback, in order. */
  printed: Printed[];
  results: Results;
  summary: string;
}

export type AppEvent =
  | { type: 'busy'; progress: string }
  | { type: 'idle' }
  | { type: 'progress'; progress: string }
  | { type: 'log'; text: string; tone: NoticeKind }
  | { type: 'status'; status: StatusData }
  | { type: 'projects'; projects: ProjectRow[] }
  | { type: 'searches'; searches: SearchRow[] }
  | { type: 'opened'; opened: OpenedSearch | null }
  /**
   * Print one source of the opened search.
   *
   * 🔴 AN INDEX AND NOT THE TEXT. An action has no state; the
   * reducer is what holds `opened`, so handing it the quote would
   * mean the action had read the state to find it — which is the one
   * thing actions here never do.
   */
  | { type: 'show-source'; index: number }
  | { type: 'results'; results: Results; summary: string }
  | { type: 'options'; options: Options }
  /** The lines of `--help`, for the flag index. */
  | { type: 'flags'; flags: string[] }
  /** The saved indexing half, as `--status --json` reported it. */
  | { type: 'indexing'; indexing: IndexOptions };

export type Dispatch = (event: AppEvent) => void;

export interface AppContextValue {
  state: AppState;
  actions: AppActions;
}
