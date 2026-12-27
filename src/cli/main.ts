#!/usr/bin/env bun
// ragana — the entry point. Argument parsing and dispatch, nothing else.
//
// The commands themselves live in src/commands.ts: they used to be one
// 191-line switch inside main(), where you cannot see a single command
// without scrolling past its neighbours.
//
// Flags, per the requirements:
//   --index           reindex the folder
//   --search <prompt> RAG search
//   --open            open the documents folder
//   --gui             TUI
// When several flags are given, ONLY THE FIRST one acts.
// No flags (or launched by a double click) = --gui.

import { C } from './colors.ts';
import { baseDir, ensureWorkspace, migrateWorkspace, scopeToHome } from './workspace.ts';
import { resolveProject, saveProjects, validateProjectName } from './projects.ts';
import {
  cmdOpen, cmdStatus, cmdIndex, cmdSearch, cmdReset, cmdAdd,
  cmdProjects, cmdRmProject, cmdRenameProject, cmdRmLink, cmdSearches, cmdSettings,
  cmdSetup,
  cmdContext, cmdHook, cmdMcp, cmdInstall, cmdUninstall, EXIT,
  type CommandContext,
} from './commands.ts';
import { ensureAssets } from './setup.ts';
// The one number that must agree with what npm installed. Read from
// the manifest rather than written here: a constant would be the
// second place the version lives, and the wrong one on every release
// that forgot it.
import pkg from '../../package.json' with { type: 'json' };
import type { Embedder } from './types.ts';

const VERSION = (pkg as { version: string }).version;

/** Actions in priority order: the first flag encountered wins. */
const ACTIONS = [
  'index', 'search', 'add', 'open', 'gui', 'status', 'reset',
  'projects', 'rm-project', 'rename-project', 'rm-link', 'searches', 'settings',
  'setup',
  // The agent surfaces: the two ways into a prompt, the MCP server,
  // and the installer
  'context', 'hook', 'mcp', 'install', 'uninstall',
  'help',
] as const;
export type Action = (typeof ACTIONS)[number];

/**
 * Actions in this list need the model, so the environment is checked
 * before them. --status and --open do without it, and pulling 388 MB
 * for their sake would be out of place. --gui is included because in
 * the TUI the preparation would run INSIDE a child process, where its
 * output is hidden behind the progress line.
 */
// --hook is here too: it runs the search in its own process, so it
// needs the model like any other search. ensureAssets prints to stdout,
// which for a hook IS the model's context — but it only prints when the
// environment is unprepared, and then there is nothing to search with
// anyway.
// 🔴 `gui` IS NOT HERE, and it used to be. Preparing before the TUI
// meant an unprepared machine downloaded 113 MB and watched a shell
// script scroll where it expected a program — and if it failed, there
// was no interface to say so. The TUI starts regardless now, asks
// `--status --json` whether the environment is ready, and offers one
// button that runs `--setup` with the progress on its own screen.
const NEEDS_ASSETS = new Set<Action>([
  // 🔴 `mcp` IS HERE: the server searches, so it needs the model like
  // any other search — and unlike the TUI it has no screen on which to
  // offer a setup button. Better it prepares before it takes the port
  // than answers every tools/call with the same failure.
  'index', 'search', 'context', 'hook', 'mcp',
]);

/**
 * The surfaces a model or an editor runs, not a person at a prompt.
 *
 * They are given their project by whoever installed them, so it is not
 * a choice to remember — see where `current` is saved below.
 */
const UNASKED = new Set<Action>(['hook', 'context']);

/** Switch flags: they take no value. */
const BOOLEAN = new Set([
  'json', 'quiet', 'no-expand', 'help', 'version', 'media', 'no-media', 'force',
  'local',
  // --mcp --stop: stop the server holding the port instead of starting one.
  'stop',
  // The hook indexes before it searches; this turns that off. See
  // src/cli/autoindex.ts for why it is on by default and budgeted.
  'no-auto-index',
]);

/** Flags that take a value. */
const VALUED = new Set([
  'k', 'asr', 'lang', 'home', 'min-score',
  'project', 'max-chars', 'index-budget', 'port',
]);

/**
 * Preset calls: one word instead of a flag with its modifiers.
 *
 * 🔴 THESE EXIST FOR AN AGENT, not for a person. A model writes every
 * call out token by token and reads the skill that teaches them, so the
 * two shapes it needs most — the block to inject and the machine-
 * readable result — are one word each: `ask "…"` and `find "…"`. The
 * flags stay exactly as they were; a verb EXPANDS into them before
 * parsing, so there is one parser and one meaning per call.
 *
 * `post` is appended AFTER the prompt because --search and --context
 * take everything up to the next flag as their argument.
 */
const VERBS: Record<string, { pre: string[]; post?: string[] }> = {
  ask: { pre: ['--context'] },
  find: { pre: ['--search'], post: ['--json'] },
  index: { pre: ['--index'] },
  projects: { pre: ['--projects'] },
};

/** The verb, as flags. Anything else is returned untouched. */
export function expandVerb(argv: string[]): string[] {
  // 🔴 The scope may come FIRST. `--install claude` writes the call as
  // "<command> --project <name>", so what the skill runs is
  // `ragana --project work ask "…"` — reading only argv[0] left the
  // verb unexpanded there and the question was parsed as a stray
  // argument, i.e. the skill's every call silently did nothing.
  let i = 0;
  while (argv[i] === '--project' || argv[i] === '--home') i += 2;
  const at = argv[i];
  const verb = at === undefined ? undefined : VERBS[at];
  if (!verb) return argv;
  return [...argv.slice(0, i), ...verb.pre, ...argv.slice(i + 1), ...(verb.post ?? [])];
}

export interface ParsedArgs {
  action: Action;
  /**
   * The action's argument: the prompt for --search (everything after
   * the flag) or the path for --add (exactly one next argument).
   */
  prompt: string;
  flags: Record<string, string | boolean>;
  /** Flags we do not know — a reason to refuse, not to guess. */
  unknown: string[];
}

/**
 * Argument parsing.
 *
 * "Only the first flag is used" means the first ACTION flag: modifiers
 * (--json, --k) stay in force, otherwise `--search "..." --json` could
 * not produce machine-readable output, and that is the main pipeline
 * scenario.
 */
export function parseArgs(input: string[]): ParsedArgs {
  const argv = expandVerb(input);
  const flags: Record<string, string | boolean> = {};
  const unknown: string[] = [];
  const rest: string[] = [];
  let action: Action | null = null;
  let prompt = '';

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (!a.startsWith('--')) {
      rest.push(a);
      continue;
    }
    const key = a.slice(2);

    if ((ACTIONS as readonly string[]).includes(key)) {
      // The first action sticks, later ones are ignored
      if (action === null) {
        action = key as Action;
        if (key === 'search' || key === 'context') {
          // The prompt is everything up to the next flag: both
          // --search "phrase" and --search word another work
          const words: string[] = [];
          while (i + 1 < argv.length && !argv[i + 1]!.startsWith('--')) {
            words.push(argv[++i]!);
          }
          prompt = words.join(' ');
        } else if (
          key === 'add' || key === 'rm-project' || key === 'install'
          || key === 'uninstall'
          || key === 'rename-project' || key === 'rm-link' || key === 'searches'
          || key === 'open'
        ) {
          // The argument is taken as ONE word rather than "everything
          // up to the next flag" like --search: otherwise two paths in
          // a row would be glued into one that does not exist.
          if (i + 1 < argv.length && !argv[i + 1]!.startsWith('--')) {
            prompt = argv[++i]!;
          }
        }
      }
      continue;
    }

    if (BOOLEAN.has(key)) {
      flags[key] = true;
    } else if (VALUED.has(key)) {
      flags[key] = (i + 1 < argv.length && !argv[i + 1]!.startsWith('--'))
        ? argv[++i]!
        : true;
    } else {
      // 🔴 A TYPO IN A FLAG MUST NOT silently start another mode.
      // `--serch "question"` used to fall through to gui and wait for
      // keyboard input, i.e. looked like a hang — and it hung the build
      // during a positive control, and then the whole sandbox.
      unknown.push(`--${key}`);
    }
  }

  // A prompt with no flag: `ragana "question"` is nicer than demanding --search
  if (action === null && rest.length > 0) {
    action = 'search';
    prompt = rest.join(' ');
  }

  return { action: action ?? 'gui', prompt, flags, unknown };
}

export function helpText(): string {
  return `${C.b('ragana')} — local RAG over your documents

  ${C.c('ragana --index')}               index the changes
  ${C.c('ragana --search "question"')}   find with citations
  ${C.dim('  …picks up new documents first, so an edit is searchable at once')}
  ${C.c('ragana --add <path>')}          add a folder or file by link
  ${C.c('ragana --rm-link <name>')}       remove one (the documents stay)
  ${C.c('ragana --open [target]')}       the documents folder, or a path or URL
  ${C.c('ragana --gui')}                 terminal interface
  ${C.c('ragana --status')}              what is in the index
  ${C.c('ragana --reset')}               reset the index (documents untouched)

${C.b('Projects')}
  ${C.c('ragana --projects')}            list them, the current one marked
  ${C.c('ragana --project <name>')}      work in it (creates it), remembered
  ${C.c('ragana --rm-project <name>')}   delete it with every document in it
  ${C.c('ragana --rename-project <new>')} rename the current one
  ${C.c('ragana --settings')}             what this project remembers about indexing
  ${C.dim('  …with --media/--no-media, --asr, --lang it saves them')}
  ${C.c('ragana --setup')}                install the models, the runtime and the programs

${C.b('In an agent')}
  ${C.c('ragana ask "question"')}        the context block, for a pipe
  ${C.c('ragana find "question"')}       the same search as JSON, weak leads included
  ${C.c('ragana --hook')}                Claude Code prompt hook (stdin -> stdout)
  ${C.c('ragana --install claude')}      the prompt hook and the search skill
  ${C.c('ragana --install command')}     the /ragana-search command for Claude Code
  ${C.c('ragana --install codex')}       the same command for Codex
  ${C.c('ragana --mcp')}                 MCP server over HTTP for any MCP client
                              ${C.dim('--port 53901 by default; --mcp --stop ends it')}
  ${C.c('ragana --uninstall')}           remove the hook, the skill and the commands
                              ${C.dim('into ~/.claude; --local for ./.claude')}

${C.dim(`${Object.keys(VERBS).join(' | ')} are preset flags, for calls a model writes.`)}

${C.dim('With no flags --gui starts.')}
${C.dim('When several action flags are given, only the first one works.')}

${C.b('Modifiers')}
  --json             machine-readable output (for pipelines)
  --project <name>   which knowledge base to use
  --k <N>            how many citations (10 by default)
  --min-score <N>    similarity threshold, 0.811 by default
                     ${C.dim('(below it we consider nothing found)')}
  --no-expand        do not expand the query with synonyms
  --no-auto-index    do not pick up new documents before searching
  --index-budget <ms> how long that may take ${C.dim('(15000 by default)')}
  --media            transcribe audio and video ${C.dim('(slow!)')}
  --no-media         skip them for this run
  --asr <model>      tiny | base | small
  --lang <languages> OCR languages, e.g. rus+eng+deu
  --home <path>      keep the projects here instead of ~/.ragana
  --port <N>         the MCP server's port, with --mcp
  --stop             stop the MCP server instead of starting one

${C.b('Exit codes')}
  0 success · 2 bad usage · 3 empty index · 4 nothing found
  130 stopped by request (Esc in the TUI, Ctrl+C in a terminal)

${C.b('In a pipeline')}
  ragana --search "return policy" --json \\
    | jq -r '.citations[].text' \\
    | claude -p "Answer from these excerpts"`;
}

/** The model behind the cache — defined once, in embedder.ts. */
async function makeEmbedder(dbFile: string): Promise<Embedder> {
  const { createCachedEmbedder } = await import('./embedder.ts');
  return createCachedEmbedder(dbFile);
}

async function main(): Promise<number> {
  const { action, prompt, flags, unknown } = parseArgs(process.argv.slice(2));

  if (unknown.length > 0) {
    console.error(C.r(`unknown flags: ${unknown.join(' ')}`));
    console.error(C.dim('hint: ragana --help'));
    return EXIT.badUsage;
  }

  if (action === 'help' || flags.help) {
    console.log(helpText());
    return EXIT.ok;
  }

  // 🔴 `--version` WAS PARSED AND NEVER READ. It is in BOOLEAN, so it
  // was not an unknown flag and not an action either — `ragana
  // --version` fell through to `gui` and OPENED THE INTERFACE, which
  // is the one answer nobody types it for. Found by running the
  // packed tarball from a scratch directory, which is the only place
  // the npx path is ever exercised.
  if (flags.version) {
    console.log(VERSION);
    return EXIT.ok;
  }

  // The models and vendor/ are not in the repository but embedded by a
  // static import, so without them every model-using command fails —
  // and fails with a message about a module, not about the environment.
  if (NEEDS_ASSETS.has(action)) await ensureAssets();

  // `--home` goes through `baseDir` rather than straight in: `~` and a
  // relative path are the caller's words either way, and this is the
  // one place that turns them into a path (see `expandHome`).
  const base = baseDir(typeof flags.home === 'string' ? flags.home : undefined);

  // 🔴 BEFORE THE PROJECT IS RESOLVED. An older layout still holds
  // `projects.json`, and `resolveProject` would read the one that is
  // not there yet — see migrateWorkspace for what that cost.
  await migrateWorkspace(base);

  // 🔴 A PROJECT NAME BECOMES A DIRECTORY NAME, so a bad one is a
  // refusal and never a sanitised guess: "work/../.." must not quietly
  // resolve to the workspace's parent.
  let project: string;
  if (typeof flags.project === 'string') {
    const problem = validateProjectName(flags.project);
    if (problem) {
      console.error(C.r(problem));
      return EXIT.badUsage;
    }
    project = flags.project;
  } else {
    project = await resolveProject(base);
  }

  const { layout, created } = await ensureWorkspace(base, project);

  // Remembered only AFTER the workspace exists, so a run that failed to
  // create one does not repoint the user at a project that is not there.
  //
  // 🔴 AND NEVER BY AN AGENT SURFACE. --hook and --context carry the
  // `--project` they were INSTALLED with and run unasked — the hook on
  // every prompt a developer types. Remembering that moved the active
  // project out from under the person using the interface, silently and
  // repeatedly: a hook installed with `--project default` kept dragging
  // a workspace back to an empty project while its owner worked in
  // another one. They still SEARCH the project they were given; they
  // just do not get to choose it for everybody else.
  if (typeof flags.project === 'string' && !UNASKED.has(action)) {
    await saveProjects(base, { current: project });
  }

  if (created) {
    console.log(C.g(`workspace created (project ${layout.project}):`));
    console.log(`  ${layout.root}`);
    console.log(C.dim(`  put your documents in ${layout.docsDir}`));
  }

  const ctx: CommandContext = { layout, flags, makeEmbedder };

  switch (action) {
    case 'open': return cmdOpen(ctx, prompt);
    case 'status': return cmdStatus(ctx);
    case 'index': return cmdIndex(ctx);
    case 'search': return cmdSearch(ctx, prompt);
    // prompt is the path here: the action takes exactly one argument,
    // and a separate field for it would introduce a second way of
    // passing the very same thing.
    case 'add': return cmdAdd(ctx, prompt);
    case 'settings': return cmdSettings(ctx);
    case 'setup': return cmdSetup(ctx);
    case 'reset': return cmdReset(ctx);
    case 'projects': return cmdProjects(ctx);
    case 'rm-project': return cmdRmProject(ctx, prompt);
    case 'rename-project': return cmdRenameProject(ctx, prompt);
    case 'rm-link': return cmdRmLink(ctx, prompt);
    case 'searches': return cmdSearches(ctx, prompt);
    case 'context': return cmdContext(ctx, prompt);
    case 'hook': return cmdHook(ctx);
    case 'mcp': return cmdMcp(ctx);
    case 'install': return cmdInstall(ctx, prompt);
    case 'uninstall': return cmdUninstall(ctx, prompt);

    case 'gui': {
      // 🔴 `--home` HAS TO REACH THE CHILDREN, and it did not. The
      // interface spawns this program for every command it runs, and
      // those children resolve their base with `baseDir()` — which
      // reads RAGANA_HOME or the cwd and knows nothing of a flag the
      // parent was given. So `ragana --home /elsewhere --gui` opened
      // a screen onto /elsewhere whose every command read and WROTE
      // the default workspace. Setting the variable is the whole fix
      // and needs no plumbing: it is the channel `baseDir` already
      // has, and `Bun.spawn` passes the environment down.
      if (typeof flags.home === 'string') scopeToHome(base);

      // 🔴 A DYNAMIC import, and it has to stay one: the interface
      // pulls in React and a reconciler, which a static import would
      // load for `--search` too — a cost paid by every hook call for a
      // screen it never draws.
      try {
        const { runTui } = await import('../tui/index.tsx');
        return runTui();
      } catch (err) {
        // A partial install is the only way here: every command but
        // this one works without ink, so the program says what is
        // missing instead of dying at startup.
        if (!/Cannot find (module|package)/i.test(String(err))) throw err;
        console.error(C.y('the interface is not installed'));
        console.error(C.dim('  npm i ink react'));
        console.error(C.dim('  every command still works without it: try --help'));
        return EXIT.badUsage;
      }
    }

    default:
      console.log(helpText());
      return EXIT.ok;
  }
}

if (import.meta.main) {
  main()
    .then((code) => { process.exit(code); })
    .catch((e: unknown) => {
      console.error(C.r('error: ') + ((e as Error)?.message ?? String(e)));
      process.exit(EXIT.error);
    });
}
