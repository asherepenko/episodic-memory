import fs from 'fs';
import path from 'path';
import type Database from 'better-sqlite3';
import { parseConversation } from './parser.js';
import { getExcludedProjects } from './paths.js';
import { detectTrivial, estimateSummaryCalls, summarizeConversation } from './summarizer.js';
import { findWaitingSummaries, indexSummaries, parseSummary, planSummaryIndex, skipReason, summaryPathFor, type PlannedRow } from './summary-index.js';
import { openConversationSyncStateStore, resolveSummaryConcurrency } from './sync/index.js';
import { shouldSkipConversation } from './sync/sync.js';
import type { ConversationExchange } from './types.js';

/** Summaries written and indexed together; an interrupted run loses at most this many. */
const BATCH = 10;
const NOT_INDEXED = 'summary written but not indexed; run: episodic-memory index --summaries';

export interface ResummarizeOptions {
  /** ISO 8601 UTC; conversations that ended at or after this time. */
  since: string;
  /** Limit to one top-level archive project directory (exact name). */
  project?: string;
  /** Redo at most this many, newest first. */
  limit?: number;
  dryRun: boolean;
  concurrency?: number;
  archiveDir: string;
  db: Database.Database;
  /** Single-instance sync lock; a real run refuses while a sync holds it. */
  acquireLock: () => { ok: true } | { ok: false; holder: string };
  summarize?: (exchanges: ConversationExchange[]) => Promise<string>;
  onProgress?: (done: number, total: number) => void;
}

export interface ResummarizeReport {
  dryRun: boolean;
  selected: number;
  /** Estimated model calls and conversation characters for the selected rows. */
  calls: number;
  chars: number;
  redone: number;
  /** Summary file already has corrections and only the index row lacks them; re-read without a model call. */
  reindexed: number;
  /** The new summary was not better, so the old one stays. */
  kept: Array<{ file: string; reason: string }>;
  failed: Array<{ file: string; error: string }>;
  /** Matching rows not attempted: over the limit, or left when the run stopped. */
  remaining: number;
  /** Too many unusable replies in a row (outage, no credit), so the run gave up. */
  stopped: boolean;
  /** The model was called and no reply had a readable corrections block. */
  noneUsable: boolean;
}

/** Expected refusal; the CLI prints the message without a stack trace. */
export class SyncRunningError extends Error {}

interface Candidate {
  file: string;
  exchanges: number;
  chars: number;
}

/** Rows with no corrections data, newest first, that sync would be allowed to summarize. */
function selectCandidates(options: ResummarizeOptions): { redo: Candidate[]; reindex: Array<{ file: string; summary: string }> } {
  // A real run indexes waiting summaries first. A dry run must not write, so it
  // applies the same changes in memory and counts the same conversations.
  const planned = options.dryRun ? planSummaryIndex(options.db, findWaitingSummaries(options.db)) : new Map<string, PlannedRow | null>();
  const ended = new Map<string, string>();
  for (const row of options.db.prepare(
    'SELECT archive_path AS file, timestamp FROM session_summaries WHERE corrections IS NULL',
  ).all() as Array<{ file: string; timestamp: string }>) {
    const change = planned.get(row.file);
    if (change === undefined) ended.set(row.file, row.timestamp);
    else if (change && change.corrections === undefined) ended.set(row.file, change.timestamp);
  }
  for (const [file, change] of planned) {
    if (change && change.corrections === null) ended.set(file, change.timestamp);
  }
  const size = options.db.prepare(`
    SELECT COUNT(*) AS exchanges, COALESCE(SUM(COALESCE(is_sidechain, 0) = 0), 0) AS main, COALESCE(SUM(LENGTH(user_message) + LENGTH(assistant_message)), 0) AS chars
    FROM exchanges WHERE archive_path = ?`);
  const rows = [...ended]
    .filter(([, timestamp]) => timestamp >= options.since)
    .sort(([fileA, a], [fileB, b]) => (a === b ? (fileA < fileB ? -1 : 1) : a < b ? 1 : -1))
    .map(([file]) => ({ file, ...(size.get(file) as { exchanges: number; main: number; chars: number }) }))
    // Without a main exchange the index would drop the row, and a paid redo with it.
    .filter(c => c.main > 0);

  const excluded = new Set(getExcludedProjects());
  const root = fs.realpathSync(options.archiveDir);
  const reindex: Array<{ file: string; summary: string }> = [];
  const redo = rows.filter(({ file }) => {
    const listed = path.relative(options.archiveDir, file).split(path.sep);
    if (options.project !== undefined && listed[0] !== options.project) return false;
    let real: string[];
    try {
      real = path.relative(root, fs.realpathSync(file)).split(path.sep);
    } catch {
      return false;
    }
    // A linked directory can lead out of the archive (never write there) or
    // give an excluded project a second name.
    if (real[0] === '..' || path.isAbsolute(real[0])) return false;
    if ([...listed, ...real].some(name => excluded.has(name))) return false;
    if (shouldSkipConversation(file)) return false;
    try {
      const summary = fs.readFileSync(summaryPathFor(file), 'utf-8');
      if (parseSummary(summary).corrections === null) return true;
      reindex.push({ file, summary });
      return false;
    } catch {
      return false;
    }
  });
  return { redo, reindex };
}

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** Why the old summary should stay, or null when the new one is good. */
function whyKeepOld(oldText: string, newText: string): string | null {
  const old = parseSummary(oldText);
  const next = parseSummary(newText);
  if (next.corrections === null) return 'new summary has no usable corrections block';
  if (skipReason(next)) return 'new summary is empty or trivial';
  if (old.decisions.length > 0 && next.decisions.length === 0) return 'new summary lost the decisions';
  if (old.kind === 'structured' && next.kind !== 'structured') return 'new summary lost the changes';
  return null;
}

/**
 * Write new summaries for conversations whose summary has no corrections data.
 * Skips dedup: a "Same session as" pointer would drop the row and its decisions.
 * Never marks a conversation failed: it already has a summary.
 */
export async function resummarize(options: ResummarizeOptions): Promise<ResummarizeReport> {
  const { db, dryRun } = options;
  if (!dryRun) {
    const lock = options.acquireLock();
    if (!lock.ok) throw new SyncRunningError(`sync is running (${lock.holder}); try again when it finishes`);
    // Summaries still waiting for the index have no row to select yet.
    await indexSummaries(db, { paths: findWaitingSummaries(db) });
  }

  const { redo: all, reindex } = selectCandidates(options);
  const picked = all.slice(0, options.limit ?? all.length);
  const report: ResummarizeReport = {
    dryRun,
    selected: picked.length,
    calls: picked.reduce((sum, c) => sum + estimateSummaryCalls(c.exchanges), 0),
    chars: picked.reduce((sum, c) => sum + c.chars, 0),
    redone: 0,
    reindexed: reindex.length,
    kept: [],
    failed: [],
    remaining: all.length - picked.length,
    stopped: false,
    noneUsable: false,
  };
  if (dryRun) return report;

  const summarize = options.summarize ?? (exchanges => summarizeConversation(exchanges, { requireSynthesis: true }));
  const concurrency = resolveSummaryConcurrency(options.concurrency, process.env.EPISODIC_MEMORY_CONCURRENCY);
  const states = openConversationSyncStateStore({ archiveDir: options.archiveDir });
  const stored = db.prepare('SELECT 1 FROM session_summaries WHERE archive_path = ? AND corrections IS NOT NULL');

  /**
   * Write summaries and index them back to back, under the lock: a sync from an
   * older plugin version would index a new file without its corrections, for good.
   * Returns how many were stored; the rest are reported as failed. A re-read keeps
   * the sync state: its text may predate the newest part of the conversation.
   */
  const store = async (items: Array<{ file: string; summary: string }>, markComplete: boolean): Promise<number> => {
    const written: string[] = [];
    for (const { file, summary } of items) {
      const target = summaryPathFor(file);
      const temp = `${target}.tmp.${process.pid}`;
      try {
        fs.writeFileSync(temp, summary, 'utf-8');
        fs.renameSync(temp, target);
        written.push(file);
        if (markComplete) states.save(file, { kind: 'complete', lastUpdated: new Date().toISOString() });
      } catch (error) {
        try { fs.rmSync(temp, { recursive: true, force: true }); } catch { /* the write error is reported below */ }
        report.failed.push({ file, error: errorText(error) });
      }
    }
    if (written.length > 0) await indexSummaries(db, { paths: written });
    const missing = written.filter(file => !stored.get(file));
    for (const file of missing) report.failed.push({ file, error: NOT_INDEXED });
    return written.length - missing.length;
  };

  // Rewriting the same text gives the file a new mtime, so the index reads it again.
  report.reindexed = await store(reindex, false);

  let attempted = 0;
  let unusableInARow = 0;
  let calls = 0;
  let usable = 0;

  for (let start = 0; start < picked.length; start += BATCH) {
    const queue = picked.slice(start, start + BATCH);
    const ready: Array<{ file: string; summary: string }> = [];

    let cursor = 0;
    const worker = async () => {
      while (cursor < queue.length) {
        const { file } = queue[cursor++];
        try {
          const project = path.relative(options.archiveDir, file).split(path.sep)[0];
          const exchanges = await parseConversation(file, project, file);
          if (detectTrivial(exchanges) !== null) {
            report.kept.push({ file, reason: 'conversation is trivial' });
          } else {
            calls++;
            const summary = await summarize(exchanges);
            const reason = whyKeepOld(fs.readFileSync(summaryPathFor(file), 'utf-8'), summary);
            if (reason) report.kept.push({ file, reason });
            else ready.push({ file, summary });
            // An outage can come back as plain text, which only shows as a missing block.
            if (parseSummary(summary).corrections === null) unusableInARow++;
            else {
              unusableInARow = 0;
              usable++;
            }
          }
        } catch (error) {
          unusableInARow++;
          report.failed.push({ file, error: errorText(error) });
        }
        attempted++;
        options.onProgress?.(attempted, picked.length);
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, worker));

    report.redone += await store(ready, true);

    if (unusableInARow >= BATCH) {
      report.stopped = true;
      break;
    }
  }
  report.remaining += picked.length - attempted;
  report.noneUsable = calls > 0 && usable === 0;
  return report;
}
