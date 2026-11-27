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
import { baseDir, ensureWorkspace } from './workspace.ts';
import { loadProjects, saveProjects, validateProjectName } from './projects.ts';
import {
  cmdOpen, cmdStatus, cmdIndex, cmdSearch, cmdReset, cmdAdd,
  cmdProjects, cmdRmProject, cmdContext, cmdHook, cmdInstall, EXIT,
  type CommandContext,
} from './commands.ts';
import { ensureAssets } from './setup.ts';
import type { Embedder } from './types.ts';

/** Actions in priority order: the first flag encountered wins. */
const ACTIONS = [
  'index', 'search', 'add', 'open', 'gui', 'status', 'reset', 'mcp',
  'projects', 'rm-project',
  // The agent surfaces: a resident daemon and the two ways into a prompt
  'serve', 'context', 'hook', 'install',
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
// --hook is deliberately absent: it never loads the model itself (it
// only talks to the daemon), and ensureAssets prints to stdout — which
// for a hook IS the model's context.
const NEEDS_ASSETS = new Set<Action>([
  'index', 'search', 'mcp', 'gui', 'serve', 'context',
]);

/** Switch flags: they take no value. */
const BOOLEAN = new Set([
  'json', 'quiet', 'no-expand', 'help', 'version', 'media', 'force', 'cooc',
]);

/** Flags that take a value. */
const VALUED = new Set([
  'k', 'mode', 'asr', 'lang', 'home', 'pool', 'ocr', 'min-score',
  'project', 'max-chars', 'deadline', 'idle',
]);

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
export function parseArgs(argv: string[]): ParsedArgs {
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
        } else if (key === 'add' || key === 'rm-project' || key === 'install') {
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

function helpText(): string {
  return `${C.b('ragana')} — local RAG over your documents

  ${C.c('ragana --index')}               index the changes
  ${C.c('ragana --search "question"')}   find with citations
  ${C.c('ragana --add <path>')}          add a folder or file by link
  ${C.c('ragana --open')}                open the documents folder
  ${C.c('ragana --gui')}                 terminal interface
  ${C.c('ragana --status')}              what is in the index
  ${C.c('ragana --reset')}               reset the index (documents untouched)
  ${C.c('ragana --mcp')}                 MCP server over stdio

${C.b('Projects')}
  ${C.c('ragana --projects')}            list them, the current one marked
  ${C.c('ragana --project <name>')}      work in it (creates it), remembered
  ${C.c('ragana --rm-project <name>')}   delete it with every document in it

${C.b('In an agent')}
  ${C.c('ragana --serve')}               resident searcher (~60 ms per query)
  ${C.c('ragana --context "question"')}  the context block, for a pipe
  ${C.c('ragana --hook')}                Claude Code prompt hook (stdin -> stdout)
  ${C.c('ragana --install claude')}      write the hooks into .claude/settings.json

${C.dim('With no flags --gui starts.')}
${C.dim('When several action flags are given, only the first one works.')}

${C.b('Modifiers')}
  --json             machine-readable output (for pipelines)
  --project <name>   which knowledge base to use
  --k <N>            how many citations (5 by default)
  --mode <mode>      hybrid | vector | lexical
  --min-score <N>    similarity threshold, 0.811 by default
                     ${C.dim('(below it we consider nothing found)')}
  --no-expand        do not expand the query with synonyms
  --cooc             expand with a vocabulary built from the corpus
                     ${C.dim('(hurts on small corpora — see docs)')}
  --media            transcribe audio and video ${C.dim('(slow!)')}
  --asr <model>      tiny | base | small
  --lang <languages> OCR languages, e.g. rus+eng+deu
  --ocr <engine>     tesseract | florence | auto
  --home <path>      a different workspace directory

${C.b('Exit codes')}
  0 success · 2 bad usage · 3 empty index · 4 nothing found
  130 stopped by request (Esc in the TUI, Ctrl+C in a terminal)

${C.b('In a pipeline')}
  ragana --search "return policy" --json \\
    | jq -r '.citations[].text' \\
    | claude -p "Answer from these excerpts"`;
}

/**
 * Embedder on top of the cache.
 *
 * Loading the model costs 6-7.7 s — that is ~30 embeddings, i.e. the
 * dominant expense for a CLI. The cache (measured: 136x on a repeat)
 * removes it for repeated texts.
 */
async function makeEmbedder(dbFile: string): Promise<Embedder> {
  const { createEmbedder } = await import('./embedder.ts');
  const raw = await createEmbedder();
  const { EmbeddingCache, withCache } = await import('./cache.ts');
  const cache = new EmbeddingCache(dbFile, 'multilingual-e5-small', raw.dim);
  return withCache(raw, cache);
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

  // The models and vendor/ are not in the repository but embedded by a
  // static import, so without them every model-using command fails —
  // and fails with a message about a module, not about the environment.
  if (NEEDS_ASSETS.has(action)) await ensureAssets();

  const base = typeof flags.home === 'string' ? flags.home : baseDir();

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
    project = (await loadProjects(base)).current;
  }

  const { layout, created } = await ensureWorkspace(base, project);

  // Remembered only AFTER the workspace exists, so a run that failed to
  // create one does not repoint the user at a project that is not there.
  if (typeof flags.project === 'string') {
    await saveProjects(base, { current: project });
  }

  if (created) {
    console.log(C.g(`workspace created (project ${layout.project}):`));
    console.log(`  ${layout.root}`);
    console.log(C.dim(`  put your documents in ${layout.docsDir}`));
  }

  const ctx: CommandContext = { layout, flags, makeEmbedder };

  switch (action) {
    case 'open': return cmdOpen(ctx);
    case 'status': return cmdStatus(ctx);
    case 'index': return cmdIndex(ctx);
    case 'search': return cmdSearch(ctx, prompt);
    // prompt is the path here: the action takes exactly one argument,
    // and a separate field for it would introduce a second way of
    // passing the very same thing.
    case 'add': return cmdAdd(ctx, prompt);
    case 'reset': return cmdReset(ctx);
    case 'projects': return cmdProjects(ctx);
    case 'rm-project': return cmdRmProject(ctx, prompt);
    case 'context': return cmdContext(ctx, prompt);
    case 'hook': return cmdHook(ctx);
    case 'install': return cmdInstall(ctx, prompt);

    case 'mcp': {
      // A typed contract instead of parsing text output: this is how
      // ragana plugs into Claude Code, Codex and any other MCP client.
      const { runMcp } = await import('./mcp.ts');
      return runMcp(layout, makeEmbedder);
    }

    case 'serve': {
      // The resident searcher: the model and the vectors stay in
      // memory, so a prompt hook costs ~60 ms instead of ~1.4 s.
      const { runServe } = await import('./serve.ts');
      return runServe(layout, makeEmbedder, {
        ...(flags.idle ? { idleMs: Number(flags.idle) * 60_000 } : {}),
      });
    }

    case 'gui': {
      const { runTui } = await import('./tui.ts');
      return runTui(layout);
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
