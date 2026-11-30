// The application's commands — one function each.
//
// Pulled out of main(), where they lived as one 191-line switch. The
// reason is not aesthetics: at that length you cannot see what a single
// command does without scrolling past its neighbours, and shared
// variables start leaking between branches.
//
// Every command returns an EXIT CODE: the tool is meant for pipelines,
// where the calling script has to tell "nothing found" (4) from "empty
// index" (3) and from a real error (1).

import { C } from './colors.ts';
import { RagStore } from './store.ts';
import {
  addLink, listLinks, loadKnowledgeBase, saveKnowledgeBase,
  layoutOf, scanDocs, type Layout,
} from './workspace.ts';
import { SearchSession } from './session.ts';
import {
  DEFAULT_PROJECT, listProjects, saveProjects, validateProjectName,
} from './projects.ts';
import { toolStatus } from './tools.ts';
import { assetStatus, REMOTE_MODEL } from './setup.ts';
import type { Embedder } from './types.ts';

/** Re-exported for the callers that used to import it from here. */
export { LOG_CITATIONS } from './session.ts';

/** Exit codes — part of the contract for pipelines. */
export const EXIT = {
  ok: 0,
  error: 1,
  badUsage: 2,
  emptyIndex: 3,
  notFound: 4,
  /** Stopped at the user's request (Esc in the TUI, Ctrl+C in a terminal). */
  cancelled: 130,
} as const;

export interface CommandContext {
  layout: Layout;
  flags: Record<string, string | boolean>;
  makeEmbedder: (dbFile: string) => Promise<Embedder>;
}

const str = (v: unknown, fallback: string): string =>
  typeof v === 'string' ? v : fallback;

// ---------- open the folder ----------

export async function cmdOpen({ layout }: CommandContext): Promise<number> {
  const { openFolder } = await import('./open.ts');
  const r = await openFolder(layout.docsDir);
  if (!r.ok) {
    console.error(C.r(`could not open: ${r.error}`));
    // The path is printed even on refusal: the user can open it by hand
    console.log(layout.docsDir);
    return EXIT.error;
  }
  console.log(C.g(`opened: ${layout.docsDir}`));
  return EXIT.ok;
}

// ---------- status ----------

export async function cmdStatus({ layout, flags }: CommandContext): Promise<number> {
  const store = new RagStore(layout.dbFile, 384);
  try {
    const files = store.fileCount();
    const chunks = store.chunkCount();
    // Where the added folders lead cannot be told from the names inside
    // knowledgebase, and the path to the original is the first thing a
    // person looks for after seeing an unfamiliar name in the results.
    const links = await listLinks(layout.docsDir);
    const tools = toolStatus();
    const assets = await assetStatus();

    if (flags.json) {
      console.log(JSON.stringify({
        project: layout.project,
        root: layout.root,
        docsDir: layout.docsDir,
        files, chunks,
        model: store.getMeta('model'),
        links,
        tools,
        assets,
        remoteModel: REMOTE_MODEL,
      }, null, 2));
      return EXIT.ok;
    }

    console.log(`${C.b('project')} ${layout.project}`);
    console.log(`${C.b('folder')}  ${layout.docsDir}`);
    console.log(`${C.b('files')}   ${files}`);
    console.log(`${C.b('chunks')}  ${chunks}`);

    if (links.length > 0) {
      console.log();
      console.log(C.b('links'));
      const width = Math.max(...links.map((l) => l.name.length));
      for (const l of links) {
        console.log(
          `  ${l.name.padEnd(width)}  ${C.dim('->')} ${l.target}`
          // A broken link silently drops out of indexing, so it has to
          // be said: otherwise files "just stop being found".
          + (l.broken ? `  ${C.r('target missing')}` : ''),
        );
      }
    }

    // The list is shown IN FULL, not only what is missing: otherwise you
    // cannot tell that the check checks anything at all, and "empty"
    // reads as "all good".
    console.log();
    console.log(C.b('programs'));
    const nameWidth = Math.max(...tools.map((t) => t.name.length));
    for (const t of tools) {
      const mark = t.ok ? C.g('ok     ') : C.r('MISSING');
      console.log(`  ${mark}  ${t.name.padEnd(nameWidth)}  ${C.dim(t.purpose)}`);
    }
    const absent = tools.filter((t) => !t.ok);
    if (absent.length > 0) {
      // Install commands are not repeated: one package gives several programs
      const commands = [...new Set(absent.map((t) => t.install).filter(Boolean))];
      for (const cmd of commands) console.log(C.y(`  install: ${cmd}`));
      console.log(C.dim('  or all at once: npm run setup'));
    }
    // Models and the runtime are the same kind of dependency as the
    // programs, only an embedded one. Without them nothing works at all,
    // so they belong in the same report, not "somewhere in the docs".
    console.log();
    console.log(C.b('models and runtime'));
    const assetWidth = Math.max(...assets.map((a) => a.name.length));
    for (const a of assets) {
      // An optional asset that is absent is not a fault: only the
      // feature needing it refuses, and colouring it red would send
      // people to download 275 MB they have no use for.
      const mark = a.ok ? C.g('ok     ') : a.optional ? C.y('absent ') : C.r('MISSING');
      console.log(
        `  ${mark}  ${a.name.padEnd(assetWidth)}  ${C.dim(a.purpose)}`
        + `  ${C.dim(`[${a.where}]`)}`,
      );
    }
    if (assets.some((a) => !a.ok && !a.optional)) {
      console.log(C.y('  prepared by: npm run setup'));
    }
    // Whisper stands apart: it is neither embedded nor installed ahead of time.
    console.log(
      `  ${C.dim('—      ')}  ${REMOTE_MODEL.name.padEnd(assetWidth)}  `
      + `${C.dim(REMOTE_MODEL.purpose)}  ${C.dim(`[${REMOTE_MODEL.note}]`)}`,
    );

    if (files === 0) {
      console.log(C.y('\nempty — put documents in and run ragana --index'));
    }
    return EXIT.ok;
  } finally {
    store.close();
  }
}

// ---------- projects ----------

/**
 * The project list.
 *
 * The counts come from each project's own database, opened one at a
 * time: holding several open would mean several WAL files for a listing
 * nobody waits on.
 */
export async function cmdProjects({ layout, flags }: CommandContext): Promise<number> {
  const names = await listProjects(layout.base);
  const rows = names.map((name) => {
    const l = layoutOf(layout.base, name);
    let files = 0;
    let chunks = 0;
    try {
      const store = new RagStore(l.dbFile, 384);
      try {
        files = store.fileCount();
        chunks = store.chunkCount();
      } finally {
        store.close();
      }
    } catch { /* a project that has never been indexed */ }
    return { name, files, chunks, current: name === layout.project, root: l.root };
  });

  if (flags.json) {
    console.log(JSON.stringify(rows, null, 2));
    return EXIT.ok;
  }
  if (rows.length === 0) {
    console.log(C.y('no projects yet — any command creates one'));
    return EXIT.ok;
  }
  const width = Math.max(...rows.map((r) => r.name.length));
  for (const r of rows) {
    console.log(
      `  ${r.current ? C.g('*') : ' '} ${r.name.padEnd(width)}  `
      + C.dim(`files ${r.files}  chunks ${r.chunks}`),
    );
  }
  console.log(C.dim('\n  switch: ragana --project <name>'));
  return EXIT.ok;
}

/**
 * Deleting a project.
 *
 * This is the ONLY command that destroys documents a person put there
 * by hand, so it names what will be lost and asks. Without a terminal
 * to ask through it demands --force: a script has to say out loud that
 * it meant this.
 */
export async function cmdRmProject(
  { layout, flags }: CommandContext, name: string,
): Promise<number> {
  if (!name) {
    console.error(C.r('a name is required: ragana --rm-project <name>'));
    return EXIT.badUsage;
  }
  const problem = validateProjectName(name);
  if (problem) {
    console.error(C.r(problem));
    return EXIT.badUsage;
  }
  const names = await listProjects(layout.base);
  if (!names.includes(name)) {
    console.error(C.r(`no such project: ${name}`));
    return EXIT.badUsage;
  }

  const target = layoutOf(layout.base, name);
  const docs = await scanDocs(target.docsDir).catch(() => []);

  if (flags.force !== true) {
    if (process.stdin.isTTY !== true) {
      console.error(C.r(
        `refusing to delete "${name}" with ${docs.length} documents without --force`,
      ));
      return EXIT.badUsage;
    }
    process.stdout.write(
      C.y(`delete the project "${name}" with ${docs.length} documents in ${target.root}?\n`)
      + C.dim('type the name to confirm: '),
    );
    const answer = await new Promise<string>((resolve) => {
      process.stdin.once('data', (d: Buffer) => resolve(d.toString()));
    });
    if (answer.trim() !== name) {
      console.log(C.dim('cancelled'));
      return EXIT.ok;
    }
  }

  const { rm } = await import('node:fs/promises');
  await rm(target.root, { recursive: true, force: true });
  if (layout.project === name) {
    // The current project has just stopped existing; leaving the choice
    // pointing at it would recreate an empty one on the next run, which
    // reads as data loss rather than as a deletion.
    await saveProjects(layout.base, { current: DEFAULT_PROJECT });
  }
  console.log(C.g(`deleted: ${name}`));
  return EXIT.ok;
}

// ---------- adding a folder or a file ----------

export async function cmdAdd(
  { layout, flags }: CommandContext, target: string,
): Promise<number> {
  if (!target) {
    console.error(C.r('a path is required: ragana --add /path/to/folder'));
    return EXIT.badUsage;
  }

  let link;
  try {
    link = await addLink(layout.docsDir, target);
  } catch (e) {
    console.error(C.r(`not added: ${(e as Error).message}`));
    return EXIT.error;
  }

  if (flags.json) {
    console.log(JSON.stringify(link, null, 2));
    return EXIT.ok;
  }

  console.log(link.already
    ? C.y(`already added: ${link.name}`)
    : C.g(`added (${link.isDir ? 'folder' : 'file'}): `)
      + `${link.name} ${C.dim('->')} ${link.target}`);
  // Where the transcripts land is not a detail: for a folder they appear
  // in someone else's directory, and a person deserves to know up front.
  console.log(C.dim(link.isDir
    ? '  transcripts (.md) will land next to the originals, inside that folder'
    : '  the transcript (.md) will land next to the link, in the documents folder'));
  console.log(C.dim('  next: ragana --index'));
  return EXIT.ok;
}

// ---------- indexing ----------

export async function cmdIndex(ctx: CommandContext): Promise<number> {
  const { layout, flags, makeEmbedder } = ctx;
  const { runIndex } = await import('./indexer.ts');
  const { renderProgress } = await import('./progress.ts');

  process.stdout.write('loading the model... ');
  const t0 = Date.now();
  const embedder = await makeEmbedder(layout.dbFile);
  console.log(C.dim(`${((Date.now() - t0) / 1000).toFixed(1)} s`));

  // 🔴 THE SIGNAL HANDLER LIVES ONLY AROUND runIndex. Installing one
  // process-wide would disable the default behaviour for every other
  // command: a search that ignores the flag would simply stop dying on
  // SIGTERM, and the TUI's cancel would hang instead of cancelling.
  //
  // Indexing is the one command worth stopping gracefully — it runs for
  // tens of minutes, and what it managed to do has to stay in the index.
  let stop = false;
  const onSignal = (): void => {
    // A second signal means "right now": the graceful stop waits for the
    // current embedding batch, and a person pressing twice has decided.
    if (stop) process.exit(EXIT.cancelled);
    stop = true;
  };
  process.on('SIGTERM', onSignal);
  process.on('SIGINT', onSignal);

  let report;
  try {
    report = await runIndex(layout, embedder, {
      ocrLanguages: str(flags.lang, 'rus+eng'),
      ocrEngine: str(flags.ocr, 'auto') as 'tesseract' | 'florence' | 'auto',
      media: flags.media ? 'transcribe' : 'skip',
      asrModel: str(flags.asr, 'tiny') as 'tiny' | 'base' | 'small',
      shouldStop: () => stop,
      ...(flags.quiet ? {} : { onProgress: renderProgress }),
    });
  } finally {
    process.off('SIGTERM', onSignal);
    process.off('SIGINT', onSignal);
  }

  if (flags.json) {
    console.log(JSON.stringify(report, null, 2));
    return EXIT.ok;
  }

  console.log(report.interrupted
    ? C.y('stopped: ') + report.summary
    : C.g('done: ') + report.summary);
  console.log(C.dim(
    `chunks +${report.chunksAdded} -${report.chunksRemoved}, `
    + `time ${(report.tookMs / 1000).toFixed(1)} s`,
  ));
  if (report.skipped > 0) {
    console.log(C.dim(
      `filtered out by the rules: ${report.skipped} `
      + `(excludeFileRegex / excludeFileMoreXMb in knowledgebase.json)`,
    ));
  }
  // Warnings are capped at ten: a large archive can produce hundreds,
  // and they would push the result itself off the screen
  for (const w of report.warnings.slice(0, 10)) console.log(C.y(`  ! ${w}`));
  if (report.warnings.length > 10) {
    console.log(C.dim(`  ${report.warnings.length - 10} more warnings`));
  }
  return report.interrupted ? EXIT.cancelled : EXIT.ok;
}

// ---------- search ----------

export async function cmdSearch(ctx: CommandContext, prompt: string): Promise<number> {
  const { layout, flags, makeEmbedder } = ctx;

  if (!prompt) {
    console.error(C.r('a query is required: ragana --search "your question"'));
    return EXIT.badUsage;
  }

  const session = new SearchSession(layout, makeEmbedder);
  try {
    if (session.chunkCount() === 0) {
      console.error(C.y('the index is empty — run ragana --index first'));
      return EXIT.emptyIndex;
    }

    // Progress is silent for --json and --quiet: in a pipeline the
    // output has to parse, and a progress line in the middle of JSON
    // breaks that.
    const { renderProgress } = await import('./progress.ts');
    const quiet = flags.json === true || flags.quiet === true;
    const report = (p: Parameters<typeof renderProgress>[0]) => {
      if (!quiet) renderProgress(p);
    };

    const k = Number(flags.k ?? 5);
    const out = await session.search(prompt, {
      k,
      expand: flags['no-expand'] !== true,
      mode: str(flags.mode, 'hybrid') as 'hybrid' | 'vector' | 'lexical',
      cooc: flags.cooc === true,
      onProgress: report,
      ...(flags['min-score'] ? { minScore: Number(flags['min-score']) } : {}),
    });
    const res = out.result;
    const shown = out.citations;
    report({ phase: 'done', done: 1, total: 1 });

    if (flags.json) {
      console.log(JSON.stringify({
        prompt: res.prompt,
        query: res.query,
        queries: res.queries,
        added: res.added,
        tookMs: res.tookMs,
        log: out.log,
        citations: shown,
      }, null, 2));
      return shown.length > 0 ? EXIT.ok : EXIT.notFound;
    }

    // The split is shown: otherwise the results for a compound question
    // look inexplicable
    if (res.queries.length > 1) {
      console.log(C.dim(`split into ${res.queries.length}: ${res.queries.join(' | ')}`));
    }
    if (res.added.length) console.log(C.dim(`+ ${res.added.join(' ')}`));

    if (shown.length === 0) {
      console.log(C.y('nothing found'));
      return EXIT.notFound;
    }

    const { sourceOf } = await import('./search.ts');
    console.log();
    res.citations.slice(0, shown.length).forEach((c, i) => {
      const via = c.via === 'hybrid' ? C.g('both')
        : c.via === 'lexical' ? C.y('words') : C.c('meaning');
      console.log(
        `${C.b(`[${i + 1}]`)} ${C.b(sourceOf(c.chunk))}  `
        + C.dim(`${via} ${c.score.toFixed(4)}`),
      );
      console.log(`    ${c.chunk.text.replace(/\n/g, '\n    ')}`);
      console.log();
    });
    console.log(C.dim(
      `${shown.length} citations in ${res.tookMs} ms · ${out.log}`
      + (res.citations.length > shown.length
        ? ` (${res.citations.length} in the log)` : ''),
    ));
    if (res.dropped.length) {
      console.log(C.r(`dangling references: ${res.dropped.length} — reindex`));
    }
    return EXIT.ok;
  } finally {
    session.close();
  }
}

// ---------- the agent surfaces ----------

/**
 * Below this a prompt is an acknowledgement ("ok", "go on"), not a
 * question.
 *
 * It matters more than it looks: every prompt that passes this line
 * costs ~1.4 s and 2.4 GB of peak memory, because the search runs in
 * this very process (see src/session.ts for why there is no daemon).
 */
const MIN_PROMPT_CHARS = 8;

/**
 * The context block on stdout — for piping into any model.
 *
 *   ragana --context "question" | …
 */
export async function cmdContext(
  { layout, flags, makeEmbedder }: CommandContext, prompt: string,
): Promise<number> {
  if (!prompt) {
    console.error(C.r('a query is required: ragana --context "your question"'));
    return EXIT.badUsage;
  }
  const { renderContext } = await import('./context.ts');
  const session = new SearchSession(layout, makeEmbedder);
  try {
    if (session.chunkCount() === 0) {
      console.error(C.y('the index is empty — run ragana --index first'));
      return EXIT.emptyIndex;
    }
    const k = Number(flags.k ?? 5);
    const out = await session.search(prompt, {
      k,
      ...(flags['min-score'] ? { minScore: Number(flags['min-score']) } : {}),
    });

    if (flags.json) {
      // The raw result, unfiltered: --json is the escape hatch for a
      // caller that wants to judge the weak leads itself.
      console.log(JSON.stringify({
        project: out.project,
        query: prompt,
        tookMs: out.tookMs,
        log: out.log,
        citations: out.citations,
      }, null, 2));
      return out.citations.length > 0 ? EXIT.ok : EXIT.notFound;
    }

    const block = renderContext(out, prompt, {
      maxChunks: k,
      ...(flags['max-chars'] ? { maxChars: Number(flags['max-chars']) } : {}),
    });
    if (!block) return EXIT.notFound;
    console.log(block);
    return EXIT.ok;
  } finally {
    session.close();
  }
}

/**
 * The Claude Code prompt hook.
 *
 * 🔴 ITS ONLY EXIT CODE IS 0 AND ITS ONLY FAILURE MODE IS SILENCE. The
 * hook sits between a developer and their own message; anything it does
 * other than attach context is damage. So: no stderr, no non-zero code,
 * no waiting past the deadline — and the reason for a failure goes to a
 * log file, because stdout IS the model's context.
 *
 * The event's JSON arrives on stdin.
 */
export async function cmdHook(
  { layout, flags, makeEmbedder }: CommandContext,
): Promise<number> {
  let session: SearchSession | null = null;
  try {
    const raw = await new Response(Bun.stdin.stream()).text();
    let prompt: string;
    try {
      prompt = String((JSON.parse(raw) as { prompt?: unknown }).prompt ?? '');
    } catch {
      prompt = raw;   // fed by hand, or by a harness that pipes plain text
    }
    prompt = prompt.trim();
    if (prompt.length < MIN_PROMPT_CHARS) return EXIT.ok;

    const { renderContext } = await import('./context.ts');
    const k = Number(flags.k ?? 5);
    session = new SearchSession(layout, makeEmbedder);
    // An empty index costs nothing to check and saves the 1.4 s the
    // model would otherwise take to load for no answer.
    if (session.chunkCount() === 0) return EXIT.ok;

    const out = await session.search(prompt, { k });
    const block = renderContext(out, prompt, { maxChunks: k });
    if (block) process.stdout.write(block + '\n');
    return EXIT.ok;
  } catch (e) {
    await Bun.write(
      `${layout.root}/hook.log`,
      `${new Date().toISOString()} ${(e as Error).message}\n`,
    ).catch(() => { /* even the log is best-effort here */ });
    return EXIT.ok;
  } finally {
    session?.close();
  }
}

/** Wiring ragana into an agent's configuration. */
export async function cmdInstall(
  { layout }: CommandContext, target: string,
): Promise<number> {
  if (target !== 'claude') {
    console.error(C.r('supported: ragana --install claude'));
    console.error(C.dim(
      '  anything else: ragana --context "…" in a pipe — the block on stdout',
    ));
    return EXIT.badUsage;
  }
  const { installClaude, selfCommand } = await import('./install.ts');
  const { settingsFile, skillFile, added } = await installClaude({
    dir: process.cwd(),
    project: layout.project,
    command: selfCommand(),
    home: layout.base,
  });
  if (added.length === 0) {
    console.log(C.y('already installed') + C.dim(` -> ${settingsFile}`));
  } else {
    console.log(C.g(`installed: ${added.join(', ')}`));
    console.log(C.dim(`  ${settingsFile}`));
    console.log(C.dim(`  ${skillFile}`));
  }
  // The two halves do different jobs, and a person should know which is
  // which: the hook never asks, the skill is reached for.
  console.log(C.dim(
    `  project: ${layout.project} · the hook attaches excerpts to every prompt,`,
  ));
  console.log(C.dim('  the skill lets the model search on its own'));
  console.log(C.dim('  restart Claude Code to load them'));
  return EXIT.ok;
}

// ---------- reset ----------

export async function cmdReset({ layout, flags }: CommandContext): Promise<number> {
  // --reset --cooc drops ONLY the corpus vocabulary and keeps the
  // index. That is the case that actually arises: the vocabulary grew
  // to 44.7 million rows (3.7 GB of a 3.77 GB database) for a feature
  // that is off by default, and reindexing twenty thousand chunks to
  // reclaim it would be absurd.
  if (flags.cooc) {
    const store = new RagStore(layout.dbFile, 384);
    try {
      store.dropCooccurrence();
    } finally {
      store.close();
    }
    console.log(C.g('co-occurrence vocabulary dropped') + C.dim(' (index untouched)'));
    return EXIT.ok;
  }

  const { rm } = await import('node:fs/promises');
  // Only the database and the registry are deleted: the user's documents
  // are never touched under any circumstances.
  await rm(layout.dbFile, { force: true });
  await rm(`${layout.dbFile}-wal`, { force: true });
  await rm(`${layout.dbFile}-shm`, { force: true });
  // Only the processed list is cleared: the filtering rules are a setting
  // of the knowledge base, not index state, and --reset must not lose them.
  const kb = await loadKnowledgeBase(layout.registryFile);
  await saveKnowledgeBase(layout.registryFile, { ...kb, filesProcessed: {} });
  console.log(C.g('index reset') + C.dim(' (documents untouched)'));
  return EXIT.ok;
}
