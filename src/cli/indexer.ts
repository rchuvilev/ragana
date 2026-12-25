// Indexing the documents folder.
//
// The order of work is set by the requirements and matters:
//   1. walk the folder, compute hashes
//   2. compare against the knowledgebase.json registry -> what was
//      added, changed, removed
//   3. for non-text files — transcribe into <name>.<ext>.md
//      WITH COORDINATES (page or timecode)
//   4. chunk the MD, embed, write into the database
//   5. update the registry
//
// Deleting old chunks happens BEFORE inserting new ones and inside a
// single transaction: otherwise both versions of a changed document
// would show up in the results.

import { join, dirname } from 'node:path';
import { mkdir, writeFile, unlink } from 'node:fs/promises';
import { chunkText, verifyOffsets } from '../core/chunk.mjs';
import { asPassage } from '../core/fusion.mjs';
import {
  extractToMarkdown, needsTranscript, transcriptPath,
  parseAnchors, anchorAt, kindOf, type MediaPolicy,
} from './extract.ts';
import {
  scanDocs, hashFile, loadKnowledgeBase, saveKnowledgeBase, applyExclusions,
  diffRegistry, describeDiff, isOwnReadme, DEFAULT_KB,
  type Layout, type Registry, type KnowledgeBase,
} from './workspace.ts';
import { RagStore } from './store.ts';
import type { Chunk, Embedder, Progress } from './types.ts';

export interface IndexOptions {
  ocrLanguages?: string;
  media?: MediaPolicy;
  asrModel?: 'tiny' | 'base' | 'small';
  chunkTarget?: number;
  chunkOverlap?: number;
  onProgress?: (p: Progress) => void;
  /**
   * Asked between files and between embedding batches. Returning true
   * stops the run at the nearest safe point.
   *
   * Between batches and not only between files on purpose: one file can
   * hold thousands of chunks, and a cancellation that waits for it reads
   * as "the button does nothing".
   */
  shouldStop?: () => boolean;
}

export interface IndexReport {
  added: number;
  changed: number;
  removed: number;
  same: number;
  chunksAdded: number;
  chunksRemoved: number;
  /** How many files were filtered out by the knowledgebase.json rules. */
  skipped: number;
  /** The run was stopped by request; what was done is recorded. */
  interrupted: boolean;
  /**
   * Files actually written to the index — never the plan.
   *
   * 🔴 `added`/`changed` are DIFF SIZES: what the scan decided needed
   * work. After an interruption they still report the whole plan, so a
   * run stopped before its first file returns `added: 5, processed: 0`.
   * `summary` was already fixed to say so in words; every numeric reader
   * was still being told the plan had happened. The budgeted hook is
   * such a reader, and it stops runs ON PURPOSE.
   */
  processed: number;
  warnings: string[];
  summary: string;
  tookMs: number;
}

/**
 * Estimating the time left by a running average.
 *
 * An average over ALL processed files rather than the last one:
 * document sizes differ by orders of magnitude, and an estimate based
 * on the last one would jump around so much as to be unusable.
 */
class Eta {
  private started = Date.now();
  private done = 0;

  tick(): void {
    this.done++;
  }

  estimate(total: number): number | undefined {
    if (this.done === 0) return undefined;
    const perItem = (Date.now() - this.started) / this.done;
    return Math.max(0, Math.round((perItem * (total - this.done)) / 1000));
  }
}

export async function runIndex(
  layout: Layout,
  embedder: Embedder,
  opts: IndexOptions = {},
): Promise<IndexReport> {
  const {
    ocrLanguages = 'rus+eng',
    media = 'skip',
    asrModel = 'tiny',
    chunkTarget = 900,
    chunkOverlap = 150,
    onProgress,
    shouldStop,
  } = opts;
  const stop = (): boolean => shouldStop?.() === true;
  let interrupted = false;

  const t0 = Date.now();
  const warnings: string[] = [];
  const store = new RagStore(layout.dbFile, embedder.dim);
  // 🔴 AN INDEX BUILT BY AN OLDER VERSION CARRIES A VOCABULARY THAT IS
  // GONE. The corpus co-occurrence table was built here on every run,
  // for a feature that was off by default and measured WORSE on a
  // small corpus (MRR 0.89 -> 0.85); on a real base it had grown to
  // 15.6 million rows of a 1.6 GB database. Dropping it is a one-shot
  // migration and belongs here, the one place that opens the file for
  // writing and can afford the VACUUM.
  store.dropLegacyVocabulary();
  // The registry is declared OUTSIDE the try because it is also saved
  // in finally.
  let kb: KnowledgeBase = { ...DEFAULT_KB, filesProcessed: {} };
  // The same object as kb.filesProcessed: registry edits go into kb,
  // and saving kb is enough.
  let registry: Registry = kb.filesProcessed;
  // 🔴 Without this flag a crash BEFORE the registry is read (walking
  // the folder, hashing) would make finally write an empty {} over the
  // real registry — that is, an error in one file would erase the
  // history of the whole indexing effort.
  let registryLoaded = false;

  try {
    // Changing the model invalidates every vector: they come from a
    // different space. Mixing them silently would break ranking without
    // a single error.
    const modelKey = `e5:${embedder.dim}`;
    const knownModel = store.getMeta('model');
    if (knownModel !== null && knownModel !== modelKey) {
      warnings.push(
        `the model changed (${knownModel} -> ${modelKey}), the index was rebuilt from scratch`,
      );
      store.clear();
    }
    store.setMeta('model', modelKey);

    // The rules are read BEFORE the walk: filtered-out files do not even
    // need hashing.
    kb = await loadKnowledgeBase(layout.registryFile);
    registry = kb.filesProcessed;
    registryLoaded = true;

    /**
     * 🔴 THE REGISTRY IS NOT THE INDEX, AND WHEN THEY DISAGREE IT IS
     * THE REGISTRY THAT LIES. They are two files, and only one of them
     * can go missing — a workspace copied without the sqlite, a
     * database deleted by hand or by somebody else's test run, and
     * `store.clear()` three lines above, which empties the database
     * while this file still lists every document in it.
     *
     * Believed, it deadlocks the program against itself: `--index`
     * answers "everything is up to date: 1333 files" and `--search`
     * answers "the index is empty — run --index first", so the user is
     * sent to the one command that refuses to do anything. Observed on
     * a base of 1333 files; four commands reproduce it.
     *
     * One SELECT per run is the whole price, and it makes the registry
     * self-healing: whatever the database has forgotten is simply new
     * work again.
     */
    const stored = store.allFiles();
    const forgotten = Object.keys(registry).filter((rel) => !stored.has(rel));
    for (const rel of forgotten) delete registry[rel];
    if (forgotten.length > 0) {
      warnings.push(
        `the database does not hold ${forgotten.length} files the registry claimed `
        + '(deleted, or an index rebuilt from scratch); indexing them again',
      );
    }

    onProgress?.({ phase: 'scan', done: 0, total: 0, note: 'walking the folder' });
    const scanned = await scanDocs(layout.docsDir);
    const { keep: kept, skipped, problem } = applyExclusions(scanned, kb);

    // 🔴 OUR OWN HINT IS NOT ONE OF THE USER'S DOCUMENTS. `ensureWorkspace`
    // writes a README into `knowledgebase/` saying what to put there, and
    // indexing it makes the program quote its own instructions back at a
    // model — which is exactly what happened in a project that held
    // nothing else. Dropped here rather than counted as a skip: the
    // counters are about the user's documents, and a yellow line naming
    // a file the program wrote itself would be on every run forever.
    // It leaves the registry like any file that vanished, so a copy
    // already in the database goes on this run.
    const files: typeof kept = [];
    for (const f of kept) {
      if (!await isOwnReadme(layout.docsDir, f)) files.push(f);
    }

    if (problem) warnings.push(problem);
    if (skipped.length > 0) {
      // A silent skip would read as "everything was indexed", so the
      // filtering is always visible — with examples, but without a wall
      // of text.
      const sample = skipped.slice(0, 3)
        .map((s) => `${s.rel} (${s.reason})`).join('; ');
      warnings.push(
        `skipped by the knowledgebase.json rules: ${skipped.length} — ${sample}`
        + (skipped.length > 3 ? ' …' : ''),
      );
    }

    const current = new Map<string, string>();
    for (let i = 0; i < files.length; i++) {
      const f = files[i]!;
      current.set(f.rel, await hashFile(f.abs));
      onProgress?.({
        phase: 'scan', done: i + 1, total: files.length, file: f.rel,
      });
    }

    const diff = diffRegistry(current, registry);

    /**
     * Saving the registry AS THE WORK GOES.
     *
     * 🔴 IT USED TO BE WRITTEN ONLY AT THE END, so a crash at 45% meant
     * an hour of work was gone: the chunks were already in the database,
     * but no knowledge of which files had been processed remained, and
     * the next run started from scratch. Ctrl+C did the same — and
     * indexing runs for tens of minutes, so it gets interrupted often.
     *
     * No more than once a second: on an archive of 50,000 files the
     * registry weighs megabytes, and writing it after EVERY document
     * would cost hundreds of gigabytes of extra I/O for the same one
     * second of protected work. So killing the process loses at most a
     * second.
     */
    let lastSaved = 0;
    const persist = async (force = false): Promise<void> => {
      if (!force && Date.now() - lastSaved < 1000) return;
      await saveKnowledgeBase(layout.registryFile, kb);
      lastSaved = Date.now();
    };

    // Deletion: first the chunks from the database, then the transcript,
    // then the key.
    let chunksRemoved = 0;
    for (const rel of diff.removed) {
      chunksRemoved += store.deleteFile(rel);
      // The transcript is orphaned — remove it, otherwise the folder
      // fills with files that have nothing left to describe.
      const md = transcriptPath(join(layout.docsDir, rel));
      try { await unlink(md); } catch { /* it may never have existed */ }
      delete registry[rel];
    }

    const toIndex = [...diff.added, ...diff.changed];
    const byRel = new Map(files.map((f) => [f.rel, f]));
    const eta = new Eta();
    let chunksAdded = 0;
    /** Files actually recorded — the only honest number after a stop. */
    let processed = 0;

    for (let i = 0; i < toIndex.length; i++) {
      if (stop()) { interrupted = true; break; }
      const rel = toIndex[i]!;
      const file = byRel.get(rel);
      if (!file) continue;

      // 🔴 A SINGLE BROKEN FILE MUST NOT KILL AN HOUR-LONG INDEXING RUN.
      // That is exactly what happened on a real archive: a minified
      // styles.txt crashed the embedder, and everything processed
      // before it would have had to be computed again.
      //
      // A failing file does NOT enter the registry, so it will be
      // retried on the next run, and the reason is visible in the
      // warnings. Broken coordinates still cannot produce a wrong
      // citation: the file simply is not indexed at all.
      try {
        const report = (phase: Progress['phase'], note?: string) =>
          onProgress?.({
            phase, done: i, total: toIndex.length, file: rel,
            ...(note ? { note } : {}),
            ...(eta.estimate(toIndex.length) !== undefined
              ? { etaSec: eta.estimate(toIndex.length)! } : {}),
          });

        report('extract', 'transcribing');

        // 1. The text: either the file itself or its MD transcript
        let sourceText: string;
        let mdPath: string | null = null;
        let method = 'as is';
        let units = 1;

        if (needsTranscript(rel)) {
          const res = await extractToMarkdown(file.abs, {
            ocrLanguages, media, asrModel,
            onProgress: (n) => report('extract', n),
          });
          for (const w of res.warnings) warnings.push(`${rel}: ${w}`);
          if (res.markdown.trim().length === 0) {
            // Nothing to index — but the file IS REMEMBERED, otherwise
            // every run would try to transcribe it again.
            //
            // 🔴 REMEMBERED IN THE DATABASE AND NOT ONLY IN THE
            // REGISTRY, which is what it used to be. The run now
            // reconciles the registry against the `files` table (see
            // `forgotten` above), so a file recorded in one place and
            // not the other reads as lost — and a video with
            // `media: skip` would have been handed back to ffmpeg on
            // every single run, warning again each time. Zero chunks
            // is what this table already holds for a document whose
            // chunks were all too short to keep, so nothing new is
            // being claimed by the row.
            store.putFile({
              rel, hash: current.get(rel)!, size: file.size, mtime: file.mtime,
              kind: kindOf(rel), method: res.method || 'nothing extracted', units: 0,
              chunks: 0, indexedAt: Date.now(),
            });
            registry[rel] = current.get(rel)!;
            processed++;
            await persist();
            eta.tick();
            continue;
          }
          mdPath = transcriptPath(file.abs);
          await mkdir(dirname(mdPath), { recursive: true });
          await writeFile(mdPath, res.markdown, 'utf8');
          sourceText = res.markdown;
          method = res.method;
          units = res.units;
        } else {
          sourceText = await Bun.file(file.abs).text();
        }

        // 2. Chunking with coordinates attached.
        //
        // 🔴 The BODY of the transcript is indexed, not the whole MD.
        // The first version took the file as a whole, and chunks like
        // "<!-- ragana transcript --> # scan.png - source: /path/..."
        // ended up in the results, i.e. the service header competed
        // with the real content. The anchors are still counted over the
        // FULL text, otherwise the coordinates would shift by the
        // header's length.
        report('chunk', 'splitting');
        const anchors = parseAnchors(sourceText);
        const bodyFrom = anchors.length > 0 ? anchors[0]!.offset : 0;
        const rawChunks = chunkText(sourceText.slice(bodyFrom), {
          path: rel, target: chunkTarget, overlap: chunkOverlap,
        }).map((c: any) => ({
          ...c,
          // bring the offsets back into the full file's coordinates
          start: c.start + bodyFrom,
          end: c.end + bodyFrom,
        }));

        const bad = verifyOffsets(sourceText, rawChunks);
        if (bad.length > 0) {
          // Broken coordinates have to fail immediately: otherwise they
          // surface as a wrong citation a month later, and the cause
          // will be impossible to find.
          throw new Error(`broken coordinates in ${rel}: ${bad[0]}`);
        }

        // 🔴 Anchor headings are CUT OUT of the chunk text: the chunker
        // sees them as ordinary lines, and fragments like "1]" leaked
        // into the results (a heading cut by a chunk boundary). The
        // coordinate has already been extracted into anchors by then,
        // so no information is lost — it moves out of the text and into
        // the page/label fields.
        const stripAnchors = (t: string): string =>
          t.replace(/^#{1,6} \[[^\]]*\]\s*$/gm, '')
           .replace(/^\s*\d+\]\s*$/gm, '')   // tail of a cut heading
           .replace(/\n{3,}/g, '\n\n')
           .trim();

        const chunks: Chunk[] = rawChunks.map((c: any) => {
          const a = anchorAt(anchors, c.start);
          return {
            id: c.id, path: rel, ord: c.ord, text: stripAnchors(c.text),
            start: c.start, end: c.end,
            ...(a?.page !== undefined ? { page: a.page } : {}),
            ...(a?.startSec !== undefined ? { startSec: a.startSec } : {}),
            ...(a?.endSec !== undefined ? { endSec: a.endSec } : {}),
            ...(a?.label !== undefined ? { label: a.label } : {}),
            // 🔴 THIS OBJECT IS REBUILT FIELD BY FIELD, so every new
            // chunk field has to be listed here or it is silently
            // dropped. That is exactly how `heading` arrived in the
            // database as NULL while the chunker's own test was green.
            ...(c.heading ? { heading: c.heading } : {}),
          };
        });

        // Chunks with nothing left after the anchors were cut out are
        // dropped: an empty citation is worse than no citation.
        const kept = chunks.filter((c) => c.text.length >= 20);

        // 3. Embedding in batches of 24 — the size was chosen by
        // measurement (1 text 227 ms, 12 -> 130, 24 -> 139, 48 -> 128
        // ms per text)
        const BATCH = 24;
        const vectors: Float32Array[] = [];
        for (let b = 0; b < kept.length; b += BATCH) {
          if (stop()) break;
          const slice = kept.slice(b, b + BATCH);
          report('embed', `${Math.min(b + BATCH, kept.length)}/${kept.length}`);
          const vecs = await embedder.embed(slice.map((c) => asPassage(c.text)));
          vectors.push(...vecs);
        }

        // 🔴 An interrupted file is NOT written: half of its vectors
        // would mean a document indexed in part, and nothing would ever
        // say so. It stays out of the registry, so the next run takes
        // it from the beginning.
        if (stop()) { interrupted = true; break; }

        report('store', 'writing');
        store.putChunks(rel, kept, vectors);
        store.putFile({
          rel, hash: current.get(rel)!, size: file.size, mtime: file.mtime,
          kind: kindOf(rel), method, units,
          chunks: kept.length, indexedAt: Date.now(),
        });

        registry[rel] = current.get(rel)!;
        processed++;
        // The file is processed and its chunks are already in the
        // database — record that in the registry right away, not an
        // hour later at the end of the walk.
        await persist();
        chunksAdded += kept.length;
        eta.tick();
      } catch (e) {
        warnings.push(`${rel}: ${(e as Error).message}`);
        eta.tick();
      }
    }

    // Refresh the hashes of unchanged files: the registry could have
    // fallen behind if the previous run was interrupted halfway.
    for (const rel of diff.same) registry[rel] = current.get(rel)!;

    if (interrupted) {
      warnings.push(
        'interrupted at your request; what was processed is in the index, '
        + 'the rest is picked up by the next --index',
      );
    }

    await persist(true);
    onProgress?.({ phase: 'done', done: toIndex.length, total: toIndex.length });

    return {
      added: diff.added.length,
      changed: diff.changed.length,
      removed: diff.removed.length,
      same: diff.same.length,
      chunksAdded, chunksRemoved, warnings,
      skipped: skipped.length,
      interrupted,
      processed,
      // 🔴 After a stop describeDiff would report the PLANNED work
      // ("new 201") while 22 files were done — a number that reads as a
      // lie. What was actually recorded is reported instead.
      summary: interrupted
        ? `interrupted: ${processed} of ${toIndex.length} files processed`
        : describeDiff(diff),
      tookMs: Date.now() - t0,
    };
  } finally {
    // The registry is committed EVEN ON A CRASH: the chunks of the
    // processed files are already in the database, and losing the
    // knowledge of them because of an error in one document would mean
    // computing everything again.
    if (registryLoaded) {
      await saveKnowledgeBase(layout.registryFile, kb).catch(() => {});
    }
    store.close();
  }
}
