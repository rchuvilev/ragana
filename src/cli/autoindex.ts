/**
 * Indexing from inside the hook, under a time budget.
 *
 * 🔴 WHY THIS IS NOT JUST A CALL TO `runIndex`. Measured on a
 * 71-document corpus (2026-12-26):
 *
 *   hook, no indexing           5.3–5.6 s
 *   --index, nothing changed    5.4–6.3 s  — 4.5 s model, 0.3 s scan
 *   --index, ONE new 18 KB doc  62.7 s     — 57.1 s embedding 41 chunks
 *
 * The SCAN is nearly free here, because the hook has already loaded the
 * model it needs in order to search: finding out that 71 files are
 * unchanged costs 0.3 s. The EMBEDDING is not free at all — one
 * ordinary document costs a minute, and the hook `--install` writes
 * carries `timeout: 15`. An unconditional `runIndex` would therefore be
 * KILLED mid-prompt the first time somebody dropped files into the
 * folder, and a killed hook attaches no context and reports nothing.
 * Silence is the hook's only failure mode, so it must not be scheduled.
 *
 * Hence: always scan, embed only while budget remains, and leave the
 * rest to an explicit `--index`. What was embedded before the budget ran
 * out is kept — `runIndex` writes as it goes and stops at a safe point.
 */

import type { Embedder, Layout } from './types.ts';
import type { IndexOptions, IndexReport } from './indexer.ts';

export interface AutoIndexOptions {
  /** Off switch. Absent means on: the feature is a default, not a mode. */
  enabled?: boolean;
  /**
   * Wall-clock milliseconds the indexing step may take before it stops
   * at the nearest safe point. It is checked between files and between
   * embedding batches, so a single huge file can still overshoot by one
   * batch — which is why the budget is well under the hook timeout.
   */
  budgetMs: number;
  /** Passed through so the hook indexes exactly like `--index` does. */
  index?: IndexOptions;
}

export interface AutoIndexResult {
  /** False when it was switched off, or when it could not run at all. */
  ran: boolean;
  report?: IndexReport;
  /** Set instead of thrown: see below. */
  error?: string;
  tookMs: number;
  /** True when the budget cut the run short and work remains. */
  partial: boolean;
}

/**
 * The hook's indexing budget, in milliseconds.
 *
 * Well under the `timeout: 15` that `--install` writes into
 * settings.json: the budget is checked BETWEEN files and between
 * embedding batches, so a run can overshoot it by one batch, and the
 * search still has to happen afterwards. 6 s leaves room for both.
 */
export const HOOK_INDEX_BUDGET_MS = 6_000;

type Flags = Record<string, unknown>;

/** `--no-auto-index` switches it off; it is on by default. */
export function autoIndexEnabled(flags: Flags): boolean {
  if (flags['no-auto-index'] === true) return false;
  if (flags['auto-index'] === false) return false;
  return true;
}

export function autoIndexBudgetMs(flags: Flags): number {
  const raw = flags['index-budget'];
  const n = typeof raw === 'string' ? Number(raw) : typeof raw === 'number' ? raw : NaN;
  return Number.isFinite(n) && n >= 0 ? n : HOOK_INDEX_BUDGET_MS;
}

/**
 * Indexing options for the hook.
 *
 * 🔴 MEDIA IS ALWAYS SKIPPED HERE, whatever the project's settings say.
 * OCR and transcription are minutes of work per file — tesseract and
 * whisper, not a vector lookup — and no budget short enough to protect
 * the prompt could ever finish one. They stay the job of an explicit
 * `--index`, where somebody is watching a progress bar.
 */
export function hookIndexOptions(): IndexOptions {
  return { media: 'skip' };
}

/**
 * How long an EXPLICIT search may spend catching the index up.
 *
 * 🔴 LARGER THAN THE HOOK'S, ON PURPOSE. The hook runs on every prompt
 * nobody asked to search, so being cut short there costs nothing: the
 * documents land on the next prompt. A search is something the user is
 * waiting for, and returning stale results to someone who just added a
 * file is the failure this exists to prevent.
 *
 * Measured on the real 82-file corpus: an unchanged pass is 1.0 s, one
 * changed file 1.4 s, one new file 2.1 s — against a search that costs
 * ~10.5 s end to end, because loading the model dominates and the
 * indexing reuses the model the session must load anyway. Comparing the
 * hook with and without auto-indexing came out at -0.7 s, inside
 * run-to-run noise.
 */
export const SEARCH_INDEX_BUDGET_MS = 15_000;

export function searchIndexBudgetMs(flags: Flags): number {
  const raw = flags['index-budget'];
  const n = typeof raw === 'string' ? Number(raw) : typeof raw === 'number' ? raw : NaN;
  return Number.isFinite(n) && n >= 0 ? n : SEARCH_INDEX_BUDGET_MS;
}

/**
 * Index options for an explicit search.
 *
 * Media stays SKIPPED even here: OCR and speech-to-text run for tens of
 * seconds per file, and a search that waits on whisper is a search that
 * looks hung. Those are what `ragana --index` is for.
 */
export function searchIndexOptions(): IndexOptions {
  return { media: 'skip' };
}

export async function autoIndex(
  layout: Layout,
  embedder: Embedder,
  opts: AutoIndexOptions,
): Promise<AutoIndexResult> {
  const t0 = Date.now();
  if (opts.enabled === false) return { ran: false, tookMs: 0, partial: false };

  try {
    const { runIndex } = await import('./indexer.ts');
    const deadline = t0 + Math.max(0, opts.budgetMs);
    // 🔴 The budget is enforced through `shouldStop`, the mechanism the
    // TUI's cancel already uses, rather than a race against a timer.
    // A timer would return while the indexer kept writing to the same
    // database the search is about to read.
    let cut = false;
    const report = await runIndex(layout, embedder, {
      ...opts.index,
      shouldStop: () => {
        if (opts.index?.shouldStop?.() === true) return true;
        if (Date.now() >= deadline) { cut = true; return true; }
        return false;
      },
    });
    return { ran: true, report, tookMs: Date.now() - t0, partial: cut };
  } catch (e) {
    // 🔴 NEVER THROWS. The hook's contract is that it cannot break the
    // prompt; indexing is an improvement layered on top of that and
    // inherits the contract instead of weakening it. A missing folder,
    // a locked database or a half-written file must cost the user their
    // fresh documents, not their search.
    return { ran: false, error: (e as Error).message, tookMs: Date.now() - t0, partial: false };
  }
}
