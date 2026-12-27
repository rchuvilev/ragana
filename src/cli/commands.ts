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
  addLink, listLinks, loadKnowledgeBase, saveKnowledgeBase, removeLink,
  layoutOf, scanDocs, type Layout,
} from './workspace.ts';
import { SearchSession } from './session.ts';
import {
  autoIndex, autoIndexEnabled, autoIndexBudgetMs, hookIndexOptions,
  searchIndexBudgetMs, searchIndexOptions,
} from './autoindex.ts';
import {
  DEFAULT_PROJECT, listProjects, renameProject, saveProjects, validateProjectName,
  loadIndexSettings, saveIndexSettings, forgetIndexSettings, DEFAULT_INDEX_SETTINGS,
  ASR_MODELS, storeDir, type AsrModel, type IndexSettings,
} from './projects.ts';
import { toolStatus } from './tools.ts';
import { VIA_LABEL } from '../core/cite.mjs';
import { assetStatus } from './setup.ts';
import type { Embedder } from './types.ts';


/** Re-exported for the callers that used to import it from here. */
export { LOG_CITATIONS } from './session.ts';

// The number itself lives in search.ts, next to the ranking that
// honours it — a static import, because `kOf` is synchronous and
// three commands call it. Measured: it adds 3.3 ms to a command that
// did not load the module, which `--status` can afford.
import { DEFAULT_K, DEFAULT_MIN_SCORE } from './search.ts';

/**
 * What a search does with no flags — as DATA, because the interface
 * has to show it.
 *
 * 🔴 NOT A SECOND COPY: every number is read from the module that
 * APPLIES it, so a panel cannot show a value the command does not
 * use. Dynamic imports keep `--status` as cheap as it was: neither
 * module is loaded by the commands that do not need them.
 */
export async function searchDefaults(): Promise<{
  k: number; minScore: number; maxChars: number;
}> {
  const { MAX_CHARS } = await import('./context.ts');
  return { k: DEFAULT_K, minScore: DEFAULT_MIN_SCORE, maxChars: MAX_CHARS };
}

/**
 * Where `--install` would write, both answers — as DATA, for the same
 * reason as `searchDefaults`: the interface offers the choice and must
 * not spell either path itself.
 */
export async function installTargets(): Promise<{ global: string; project: string }> {
  const { claudeGlobal, claudeProject } = await import('./install.ts');
  return { global: claudeGlobal(), project: claudeProject() };
}

/** 🔴 One default, read the same way by --search, --context and --hook. */
const kOf = (flags: Record<string, string | boolean>): number =>
  Number(flags.k ?? DEFAULT_K);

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

/**
 * Hands something to the system — the documents folder by default.
 *
 * 🔴 ONE VERB FOR BOTH, because it is one act: `open` on macOS and
 * `xdg-open` elsewhere take a path or a URL and neither cares which.
 * A second action for links would be a second place that knows how
 * this platform opens things — and the interface needs the URL one,
 * since it runs commands and never spawns anything itself.
 */
export async function cmdOpen(
  { layout }: CommandContext, target = '',
): Promise<number> {
  const what = target.trim() || layout.docsDir;
  const { openFolder } = await import('./open.ts');
  const r = await openFolder(what);
  if (!r.ok) {
    console.error(C.r(`could not open: ${r.error}`));
    // Printed even on refusal: the person can open it by hand, which
    // is the whole fallback — and for a URL it is a clickable line.
    console.log(what);
    return EXIT.error;
  }
  console.log(C.g(`opened: ${what}`));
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
        // 🔴 THE INTERFACE ASKS THIS AND NOTHING ELSE. What counts as
        // ready is the CLI's rule, and a screen re-deriving it from
        // the list above would be a second place that rule lives.
        ready: assets.every((a) => a.ok),
        // 🔴 THE PANEL RENDERS THESE AND SPELLS NOTHING ITSELF. What a
        // project remembers about indexing, and the numbers the search
        // commands fall back on — a second copy in the interface is
        // how a panel comes to show a value the command does not use.
        indexing: await loadIndexSettings(layout.base, layout.project),
        defaults: await searchDefaults(),
        // 🔴 WHERE `--install` WOULD WRITE, both answers, so the
        // interface can offer the choice without spelling a path of
        // its own — the same rule as `defaults` above.
        install: await installTargets(),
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
      const mark = a.ok ? C.g('ok     ') : C.r('MISSING');
      console.log(
        `  ${mark}  ${a.name.padEnd(assetWidth)}  ${C.dim(a.purpose)}`
        + `  ${C.dim(`[${a.where}]`)}`,
      );
    }
    if (assets.some((a) => !a.ok)) {
      console.log(C.y('  prepared by: ragana --setup'));
    }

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
    // EOF is an answer, and it is "no". `once('data')` alone waits
    // for a line that a closed input will never send, and the branch
    // above cannot help: a pty whose writer has gone IS a TTY.
    // ⚠️ Not reproduced here — under `script` the ^D arrives as DATA
    // and the comparison below cancels anyway — so this is the cheap
    // half of a guard rather than a fix for a measured hang. What it
    // does guarantee is the semantics: no answer is never a yes.
    const answer = await new Promise<string>((resolve) => {
      process.stdin.once('data', (d: Buffer) => resolve(d.toString()));
      process.stdin.once('end', () => resolve(''));
    });
    if (answer.trim() !== name) {
      console.log(C.dim('cancelled'));
      return EXIT.ok;
    }
  }

  const { rm } = await import('node:fs/promises');
  await rm(target.root, { recursive: true, force: true });
  await forgetIndexSettings(layout.base, name);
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

/**
 * Renaming the project that is current, because the directory IS the
 * name: `ragana --project work --rename-project job`.
 *
 * One argument and not two: the project to act on is already chosen by
 * `--project`, and a second way of naming it would be a second thing to
 * get wrong.
 */
export async function cmdRenameProject(
  { layout, flags }: CommandContext, name: string,
): Promise<number> {
  if (!name) {
    console.error(C.r('a name is required: ragana --rename-project <new name>'));
    return EXIT.badUsage;
  }
  const problem = await renameProject(layout.base, layout.project, name);
  if (problem) {
    console.error(C.r(problem));
    return EXIT.badUsage;
  }
  if (flags.json) {
    console.log(JSON.stringify({ from: layout.project, to: name }, null, 2));
    return EXIT.ok;
  }
  console.log(C.g(`renamed: ${layout.project} -> ${name}`));
  return EXIT.ok;
}

/**
 * Removing a link added by --add.
 *
 * The documents it pointed at are untouched — that is the whole point
 * of a link — and the chunks leave the index on the next --index, the
 * same way a vanished file's do.
 */
export async function cmdRmLink(
  { layout, flags }: CommandContext, name: string,
): Promise<number> {
  if (!name) {
    console.error(C.r('a name is required: ragana --rm-link <name>'));
    return EXIT.badUsage;
  }
  try {
    await removeLink(layout.docsDir, name);
  } catch (e) {
    console.error(C.r((e as Error).message));
    return EXIT.badUsage;
  }
  if (flags.json) {
    console.log(JSON.stringify({ removed: name }, null, 2));
    return EXIT.ok;
  }
  console.log(C.g(`removed: ${name}`) + C.dim(' — reindex to drop its excerpts'));
  return EXIT.ok;
}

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

/**
 * The saved searches: the list, or one of them in full.
 *
 * 🔴 THE INTERFACE CANNOT READ THE DIRECTORY ITSELF. `src/tui/` spawns
 * this program and renders what comes back — that is the rule that
 * keeps a second surface from growing its own idea of what a search
 * was. So "what did I search for" is a command, like everything else,
 * and the Results screen is a renderer of its JSON.
 *
 * With a name it answers that one log; without, the newest fifty.
 */
export async function cmdSearches(
  { layout, flags }: CommandContext, file: string,
): Promise<number> {
  const { listSearches, readSearch } = await import('./workspace.ts');

  if (file) {
    const log = await readSearch(layout.searchesDir, file);
    if (!log) {
      console.error(C.r(`no such search: ${file}`));
      return EXIT.badUsage;
    }
    if (flags.json) {
      console.log(JSON.stringify(log, null, 2));
      return EXIT.ok;
    }
    console.log(`${C.c(log.prompt)}  ${C.dim(log.at)}`);
    for (const item of log.items) {
      console.log(`\n${C.g(item.source)}\n${item.text}`);
    }
    return EXIT.ok;
  }

  const rows = await listSearches(layout.searchesDir);
  if (flags.json) {
    console.log(JSON.stringify(rows, null, 2));
    return EXIT.ok;
  }
  if (rows.length === 0) {
    console.log(C.dim('nothing searched yet'));
    return EXIT.ok;
  }
  for (const row of rows) {
    console.log(`${C.dim(row.at)}  ${row.prompt}  ${C.dim(`${row.sources} sources`)}`);
  }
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
    // 🔴 THE PROJECT'S OWN SETTINGS ARE THE DEFAULTS, and a flag wins
    // for this run WITHOUT being remembered — `--settings` is the one
    // thing that writes. Which languages the scans are in belongs to
    // the corpus, so it must survive a restart of the interface; a
    // `--lang` typed into a terminal is about the command being typed.
    const saved = await loadIndexSettings(layout.base, layout.project);
    const media = flags['no-media'] === true ? false : flags.media === true || saved.media;
    report = await runIndex(layout, embedder, {
      ...(flags.lang || saved.lang
        ? { ocrLanguages: str(flags.lang, saved.lang) } : {}),
      media: media ? 'transcribe' : 'skip',
      asrModel: str(flags.asr, saved.asr) as AsrModel,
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
    // 🔴 CATCH THE INDEX UP FIRST. A search that answers from a stale
    // index is worse than a slow one: the user has just added the file
    // they are asking about. Measured on the 82-file corpus — unchanged
    // 1.0 s, one changed file 1.4 s, one new file 2.1 s — against ~10.5 s
    // for the search itself, which is dominated by loading the model
    // this pass reuses. Checked BEFORE the empty-index guard: on a first
    // run the index is empty until it is not.
    if (autoIndexEnabled(flags)) {
      await autoIndex(layout, await session.embedderFor(), {
        budgetMs: searchIndexBudgetMs(flags),
        index: searchIndexOptions(),
      });
    }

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

    const k = kOf(flags);
    const out = await session.search(prompt, {
      k,
      expand: flags['no-expand'] !== true,
      onProgress: report,
      ...(flags['min-score'] ? { minScore: Number(flags['min-score']) } : {}),
    });
    const res = out.result;
    // 🔴 WHAT BOTH METHODS AGREED ON, like the hook and --context.
    // Measured on an 81-file base: the junk question "рецепт борща"
    // returned a lead scoring 0.0164 here while `--hook` returned ZERO
    // BYTES for the same words. The threshold was never the difference
    // — `renderContext` keeps only `via === 'hybrid'` and this command
    // did not call it, so the two surfaces disagreed about what counts
    // as an answer and the looser one was the one a person reads.
    //
    // With a single search mode, agreement is always a real signal.
    // `--json` stays raw below: that is the documented escape hatch for
    // a caller that wants to judge weak leads itself (`find`).
    const shown = flags.json
      ? out.citations
      : out.citations.filter((c) => c.via === 'hybrid');
    // The printing loop below reads `res.citations` (which carry
    // `.chunk`), so the same filter has to be applied to THAT list —
    // `out.citations` are the flattened wire shape and have no chunk.
    const printable = res.citations.filter((c) => c.via === 'hybrid');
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
    printable.slice(0, shown.length).forEach((c, i) => {
      // The same words as the block and the screen use (core/cite.mjs);
      // a third vocabulary for the same three cases is a third thing to
      // keep in step.
      const label = VIA_LABEL[c.via] ?? c.via;
      const via = c.via === 'hybrid' ? C.g(label)
        : c.via === 'lexical' ? C.y(label) : C.c(label);
      console.log(
        `${C.b(`[${i + 1}]`)} ${C.b(sourceOf(c.chunk))}  `
        + C.dim(`${via} ${c.score.toFixed(4)}`),
      );
      console.log(`    ${c.chunk.text.replace(/\n/g, '\n    ')}`);
      console.log();
    });
    console.log(C.dim(
      `${shown.length} citations in ${res.tookMs} ms`
      + (out.log ? ` · ${out.log}` : '')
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
export const MIN_PROMPT_CHARS = 8;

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
    // 🔴 CATCH THE INDEX UP FIRST. A search that answers from a stale
    // index is worse than a slow one: the user has just added the file
    // they are asking about. Measured on the 82-file corpus — unchanged
    // 1.0 s, one changed file 1.4 s, one new file 2.1 s — against ~10.5 s
    // for the search itself, which is dominated by loading the model
    // this pass reuses. Checked BEFORE the empty-index guard: on a first
    // run the index is empty until it is not.
    if (autoIndexEnabled(flags)) {
      await autoIndex(layout, await session.embedderFor(), {
        budgetMs: searchIndexBudgetMs(flags),
        index: searchIndexOptions(),
      });
    }

    if (session.chunkCount() === 0) {
      console.error(C.y('the index is empty — run ragana --index first'));
      return EXIT.emptyIndex;
    }
    const k = kOf(flags);
    // 🔴 --no-expand REACHES THIS COMMAND. It did not, and nothing
    // said so. (`--mode` used to be here too; there is one mode now.)
    const out = await session.search(prompt, {
      k,
      expand: flags['no-expand'] !== true,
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

    const { renderContext, worthAttaching } = await import('./context.ts');
    const k = kOf(flags);
    session = new SearchSession(layout, makeEmbedder);

    // Fresh documents become searchable on the prompt that follows
    // them, instead of waiting for somebody to remember `--index`.
    //
    // 🔴 UNDER A BUDGET, AND THE BUDGET IS THE WHOLE POINT. Measured on
    // a 71-document corpus: scanning unchanged files costs 0.3 s on top
    // of the model the search loads anyway, but embedding ONE new 18 KB
    // document costs 57 s — and `--install` writes `timeout: 15`. An
    // unconditional index would be killed mid-prompt the first time
    // somebody dropped a folder in, and a killed hook attaches nothing
    // and says nothing. What does not fit is left for `--index`.
    //
    // The embedder is taken from the session so the model is loaded
    // ONCE and serves both the indexing and the search.
    if (autoIndexEnabled(flags)) {
      await autoIndex(layout, await session.embedderFor(), {
        budgetMs: autoIndexBudgetMs(flags),
        index: hookIndexOptions(),
      });
    }

    // An empty index costs nothing to check and saves the 1.4 s the
    // model would otherwise take to load for no answer. Checked AFTER
    // indexing: on a first run the index is empty until it is not.
    if (session.chunkCount() === 0) return EXIT.ok;

    // No log: see SessionSearchOptions.log. The hook searches on every
    // prompt, and the history belongs to what somebody asked for.
    const out = await session.search(prompt, { k, log: false });
    // 🔴 Nobody asked to search here, so one agreeing document is not
    // enough: that is the exact shape of every junk query that still
    // got through on the agent corpus, and of none of the 20 real ones.
    if (!worthAttaching(out.agreedFound, session.chunkCount(), out.agreedTop)) {
      return EXIT.ok;
    }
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
  { layout, flags }: CommandContext, target: string,
): Promise<number> {
  const TARGETS = ['claude', 'command', 'codex'];
  if (!TARGETS.includes(target)) {
    console.error(C.r(`supported: ragana --install ${TARGETS.join(' | ')}`));
    console.error(C.dim(
      '  anything else: ragana ask "…" in a pipe — the block on stdout',
    ));
    return EXIT.badUsage;
  }
  const {
    claudeGlobal, claudeProject,
    installClaude, installCommand, installCodexCommand, selfCommand, skillCommand,
  } = await import('./install.ts');

  // 🔴 GLOBAL UNLESS ASKED OTHERWISE. The hook and the skill carry the
  // project they were installed with, so a copy per repository buys
  // nothing and leaves stale ones running in every folder it was ever
  // run in. `--local` is the deliberate exception.
  const claudeDir = flags.local ? claudeProject() : claudeGlobal();

  // The slash command is its own half: a person types it, so it needs
  // neither the hook's settings nor the skill's judgement. Claude Code
  // takes it per project, Codex keeps its commands in the home
  // directory — so the same command, written twice, in two places.
  if (target === 'command' || target === 'codex') {
    const { file, written } = target === 'command'
      ? await installCommand({ command: skillCommand(), claudeDir })
      : await installCodexCommand({ command: skillCommand() });
    console.log(written ? C.g('installed: /ragana-search') : C.y('already installed'));
    console.log(C.dim(`  ${file}`));
    console.log(C.dim(`  restart ${target === 'codex' ? 'Codex' : 'Claude Code'} to load it`));
    return EXIT.ok;
  }
  const { settingsFile, skillFile, added } = await installClaude({
    claudeDir,
    project: layout.project,
    command: selfCommand(),
    skill: skillCommand(),
    // 🔴 ONLY WHEN IT IS NOT THE DEFAULT. The base used to follow the
    // working directory, so the hook had to carry it — it runs with
    // the editor's cwd, not the one it was installed from. Now the
    // default is a fixed path, and writing it in would pin every
    // installed hook to a COPY of that default, which is how a hook
    // comes to search a place the program has stopped using.
    ...(layout.base === storeDir() ? {} : { workspace: layout.base }),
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

/**
 * Taking it all back out again.
 *
 * 🔴 IT HAD NO COUNTERPART. `--install` wrote a hook into the user's
 * settings.json and there was no supported way to remove it: measured
 * 2026-12-25, `--uninstall`, `--remove` and `--install none` all exited
 * 2 as unknown usage. The only remedy was hand-editing the file that
 * holds their own hooks and permissions.
 *
 * It sweeps BOTH places Claude Code reads (the home directory and the
 * project's own `.claude`) and Codex's commands, because the one
 * question a person asks here is "is it gone?" — and an answer that
 * depends on remembering which scope it was installed into is not an
 * answer. `--local` narrows it to the project when that is wanted.
 */
export async function cmdUninstall(
  { flags }: CommandContext, target?: string,
): Promise<number> {
  const TARGETS = ['claude', 'command', 'codex', 'all'];
  if (target && !TARGETS.includes(target)) {
    console.error(C.r(`supported: ragana --uninstall [${TARGETS.join(' | ')}]`));
    return EXIT.badUsage;
  }
  const { claudeGlobal, claudeProject, uninstallClaude, uninstallCodexCommand } =
    await import('./install.ts');

  const scopes = flags.local ? [claudeProject()] : [claudeGlobal(), claudeProject()];
  const removed: string[] = [];
  for (const claudeDir of scopes) {
    const res = await uninstallClaude({ claudeDir });
    for (const r of res.removed) removed.push(`${r} · ${claudeDir}`);
  }
  if (!target || target === 'codex' || target === 'all') {
    for (const file of await uninstallCodexCommand({})) {
      removed.push(`/ragana-search command · ${file}`);
    }
  }

  if (removed.length === 0) {
    console.log(C.y('nothing installed'));
    console.log(C.dim('  the documents and the index are untouched either way'));
    return EXIT.ok;
  }
  console.log(C.g('removed:'));
  for (const r of removed) console.log(C.dim(`  ${r}`));
  // The thing people actually worry about when uninstalling.
  console.log(C.dim('  your documents and the index are untouched'));
  console.log(C.dim('  restart Claude Code to let it go'));
  return EXIT.ok;
}

// ---------- preparing the environment ----------

/**
 * The models, the runtime and the external programs — on demand.
 *
 * 🔴 IT EXISTS BECAUSE THE INTERFACE NEEDS A COMMAND TO CALL. `gui`
 * used to be in `NEEDS_ASSETS`, so an unprepared machine downloaded
 * 113 MB before the first frame and the person saw a shell script
 * where they expected a program. The interface now starts, notices
 * `ready: false` in `--status --json`, and offers a button that runs
 * this — the same preparation, with the progress on screen.
 */
export async function cmdSetup({ flags }: CommandContext): Promise<number> {
  const { runSetup, missingAssets } = await import('./setup.ts');
  const code = await runSetup();
  if (code !== 0) return EXIT.error;
  const left = await missingAssets();
  if (left.length > 0) {
    console.error(C.r(`still missing: ${left.join(', ')}`));
    return EXIT.error;
  }
  if (!flags.quiet) console.log(C.g('everything is installed'));
  return EXIT.ok;
}

// ---------- the project's indexing settings ----------

/**
 * Reading and writing what a project remembers about indexing.
 *
 * 🔴 THE INTERFACE CHANGES THEM THROUGH THIS COMMAND, like everything
 * else it does — it never touches `projects.json` itself. That is the
 * rule that keeps the panel from becoming a second implementation of
 * what a setting means, and it is why the flags here are the SAME ones
 * `--index` takes rather than a parallel vocabulary.
 *
 * ⚠️ WITH NO SETTING FLAG IT PRINTS; with one it REPLACES the whole
 * block. A half-write would need a way to say "leave this alone" for
 * every field, and the one caller that writes always sends all three.
 * `--no-media` therefore exists for the CLI: with the default now on,
 * absence of `--media` cannot mean "off" when nothing is being written.
 */
export async function cmdSettings({ layout, flags }: CommandContext): Promise<number> {
  const touches = ['media', 'no-media', 'asr', 'lang'].some((f) => flags[f] !== undefined);

  if (touches) {
    const asr = str(flags.asr, DEFAULT_INDEX_SETTINGS.asr);
    if (!ASR_MODELS.includes(asr as AsrModel)) {
      console.error(C.r(`--asr must be one of: ${ASR_MODELS.join(' | ')}`));
      return EXIT.badUsage;
    }
    const next: IndexSettings = {
      media: flags['no-media'] !== true && flags.media === true,
      asr: asr as AsrModel,
      lang: typeof flags.lang === 'string' ? flags.lang.trim() : '',
    };
    await saveIndexSettings(layout.base, layout.project, next);
    if (!flags.quiet) console.log(C.g(`saved for ${layout.project}`));
  }

  const current = await loadIndexSettings(layout.base, layout.project);
  if (flags.json) {
    console.log(JSON.stringify(current, null, 2));
    return EXIT.ok;
  }
  if (!touches) {
    console.log(`${C.b('project')} ${layout.project}`);
    console.log(`  speech        ${current.media ? C.g('on') : C.dim('off')}`);
    console.log(`  speech model  ${current.asr}`);
    console.log(`  ocr languages ${current.lang || C.dim('rus+eng (the command\'s own)')}`);
  }
  return EXIT.ok;
}

// ---------- reset ----------

export async function cmdReset({ layout }: CommandContext): Promise<number> {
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

/**
 * The MCP server: start it, or stop the one that is running.
 *
 * 🔴 IT RUNS IN THE FOREGROUND and does not daemonise itself. A CLI
 * that forks leaves a process nobody can see and that no shell will
 * report; the TUI backgrounds it deliberately (see the mcp action),
 * and a person running `--mcp` in a terminal gets a server they can
 * stop with Ctrl+C, which is what a terminal is for.
 */
export async function cmdMcp(ctx: CommandContext): Promise<number> {
  const { layout, flags, makeEmbedder } = ctx;
  const {
    DEFAULT_PORT, stopServer, status, writeRecord, clearRecord,
  } = await import('../mcp-server/control.ts');

  if (flags.stop === true) {
    const r = await stopServer(layout.base);
    if (flags.json) { console.log(JSON.stringify(r, null, 2)); return r.stopped ? EXIT.ok : EXIT.error; }
    if (r.stopped) { console.log(C.g(`MCP server stopped (port ${r.port})`)); return EXIT.ok; }
    console.error(C.r(r.reason ?? 'could not stop the MCP server'));
    return EXIT.error;
  }

  const port = Number(str(flags.port, String(DEFAULT_PORT)));
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    console.error(C.r(`not a port: ${String(flags.port)}`));
    return EXIT.badUsage;
  }

  // 🔴 REFUSE RATHER THAN FIGHT FOR THE PORT. Two servers on one
  // workspace would leave two records and one of them wrong, and the
  // second bind fails anyway — this says why instead of printing a
  // stack trace about EADDRINUSE.
  const existing = await status(layout.base);
  if (existing.running) {
    console.error(C.r(`already running on port ${existing.port} (pid ${existing.pid})`));
    console.error(C.dim('  stop it:  ragana --mcp --stop'));
    return EXIT.error;
  }

  const { startMcpServer, setServerVersion } = await import('../mcp-server/mcp.ts');
  const pkg = await import('../../package.json', { with: { type: 'json' } });
  setServerVersion((pkg.default as { version: string }).version);

  let handle;
  try {
    handle = await startMcpServer({ layout, port, makeEmbedder, k: kOf(flags) });
  } catch (e) {
    console.error(C.r(`cannot listen on ${port}: ${(e as Error).message}`));
    return EXIT.error;
  }

  await writeRecord(layout.base, {
    pid: process.pid, port: handle.port, project: layout.project,
    startedAt: new Date().toISOString(),
  });

  const bye = async (): Promise<void> => {
    await clearRecord(layout.base);
    handle.stop();
    process.exit(EXIT.ok);
  };
  process.on('SIGTERM', () => { void bye(); });
  process.on('SIGINT', () => { void bye(); });

  if (flags.json) {
    console.log(JSON.stringify({ url: handle.url, port: handle.port, project: layout.project }));
  } else {
    console.log(C.g(`MCP server on ${handle.url}`));
    console.log(C.dim(`  project ${layout.project} · tool ragana_search · Ctrl+C to stop`));
  }

  // Hold the process open: Bun.serve keeps the loop alive on its own,
  // but an explicit never-resolving promise says so to the reader.
  await new Promise<void>(() => { /* until a signal */ });
  return EXIT.ok;
}
