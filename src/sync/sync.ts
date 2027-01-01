import fs from 'fs';
import path from 'path';
import { SUMMARIZER_CONTEXT_MARKER } from '../constants.js';
import { copyDistilled } from '../archive-distill.js';
import { getExcludedProjects, findJsonlFiles, entryIsDirectory } from '../paths.js';
import { log } from '../logger.js';
import { areSummariesSkipped } from '../env-switches.js';
import { openSummaryParts } from '../summary-parts.js';
import {
  openConversationSyncStateStore,
  isCompleteBySize,
  isRetriable,
  MAX_ATTEMPTS,
  SyncState,
  type ConversationSyncStateStore,
} from './conversation-sync-state.js';

const EXCLUSION_MARKERS = [
  '<INSTRUCTIONS-TO-EPISODIC-MEMORY>DO NOT INDEX THIS CHAT</INSTRUCTIONS-TO-EPISODIC-MEMORY>',
  'Only use NO_INSIGHTS_FOUND',
  SUMMARIZER_CONTEXT_MARKER,
];

// Markers always appear in the system prompt or first user turn — well
// inside the first 32 KB of any transcript. Reading the entire JSONL is
// wasteful for multi-megabyte conversations.
const MARKER_SCAN_BYTES = 32 * 1024;

export function shouldSkipConversation(filePath: string): boolean {
  let fd: number | undefined;
  try {
    fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(MARKER_SCAN_BYTES);
    const bytesRead = fs.readSync(fd, buf, 0, MARKER_SCAN_BYTES, 0);
    const head = buf.subarray(0, bytesRead).toString('utf-8');
    return EXCLUSION_MARKERS.some(marker => head.includes(marker));
  } catch {
    return false;
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
  }
}

export interface SyncResult {
  copied: number;
  skipped: number;
  indexed: number;
  summarized: number;
  errors: Array<{ file: string; error: string }>;
}

/**
 * Progress events for terminal rendering. One project-start/project-done pair
 * per project (copy + index), then one summary-start/summary-done pair per
 * summarized conversation. `index` is 1-based within `total`; summary-done is
 * numbered in completion order. `label` overrides the displayed name and
 * `worktrees` counts worktree dirs folded into the row.
 */
export type SyncEvent =
  | { type: 'project-start'; project: string; index: number; total: number; label?: string }
  | { type: 'project-progress'; project: string; index: number; total: number; done: number; of: number; label?: string }
  | { type: 'project-done'; project: string; index: number; total: number; copied: number; indexed: number; exchanges: number; errors: number; label?: string; worktrees?: number }
  | { type: 'summary-start'; file: string; project: string; index: number; total: number }
  | { type: 'summary-done'; file: string; project: string; index: number; total: number; ms: number; ok: boolean; error?: string };

export interface SyncOptions {
  skipIndex?: boolean;
  skipSummaries?: boolean;
  summaryLimit?: number; // Max summaries to generate per run (default: DEFAULT_SUMMARY_LIMIT)
  summaryBudgetMs?: number; // Stop starting summaries after this long; overrides EPISODIC_MEMORY_SUMMARY_BUDGET_SEC (Infinity = none)
  concurrency?: number;  // Parallel summary workers; overrides EPISODIC_MEMORY_CONCURRENCY (default: 2)
  hasClaude?: boolean; // Passed to summarizeConversation
  onEvent?: (event: SyncEvent) => void;
}

export interface IndexArchiveOptions {
  /** Archive project dirs already handled by a source pass this run. */
  skipProjects?: ReadonlySet<string>;
  onEvent?: (event: SyncEvent) => void;
}

/**
 * Resolve the parallel-summary-worker count.
 * Precedence: explicit option (the `--concurrency` flag) > EPISODIC_MEMORY_CONCURRENCY env > default 2.
 * Non-positive or non-numeric inputs fall through to the next source.
 */
export function resolveSummaryConcurrency(
  optionConcurrency: number | undefined,
  envValue: string | undefined,
): number {
  if (optionConcurrency !== undefined && optionConcurrency > 0) return optionConcurrency;
  const env = parseInt(envValue ?? '', 10);
  if (Number.isFinite(env) && env > 0) return env;
  return 2;
}

export const DEFAULT_SUMMARY_LIMIT = 50;

/** After this many chats in a row that Claude could not answer, a sync stops asking it. */
const UNAVAILABLE_LIMIT = 3;
const DEFAULT_SUMMARY_BUDGET_SEC = 300;

/**
 * How long a run may keep starting new summaries. Precedence: explicit option
 * (ms) > EPISODIC_MEMORY_SUMMARY_BUDGET_SEC (seconds; 0 = no budget) > 5 min.
 */
export function resolveSummaryBudgetMs(optionMs: number | undefined, envValue: string | undefined): number {
  if (optionMs !== undefined && optionMs > 0) return optionMs;
  const env = parseInt(envValue ?? '', 10);
  if (Number.isFinite(env) && env >= 0) return env === 0 ? Infinity : env * 1000;
  return DEFAULT_SUMMARY_BUDGET_SEC * 1000;
}

function safeMtime(file: string): number | undefined {
  try {
    return fs.statSync(file).mtimeMs;
  } catch {
    return undefined;
  }
}

/** Newest conversations first, so a capped run captions recent work before old backlog. */
export function orderNewestFirst<T extends { path: string }>(files: T[], mtime: (file: string) => number | undefined = safeMtime): T[] {
  const time = new Map(files.map(f => [f.path, mtime(f.path) ?? -Infinity]));
  return [...files].sort((a, b) => time.get(b.path)! - time.get(a.path)!);
}

interface ArchiveIndexer {
  indexProject(projectDir: string, project: string, onProgress?: (done: number, of: number) => void): Promise<{ indexed: number; exchanges: number; errors: Array<{ file: string; error: string }> }>;
  /** Every conversation with at least one indexed exchange. */
  listConversations(): Promise<string[]>;
  /** Drop a rewritten file's rows so the next indexProject indexes it from scratch. */
  purge(file: string): Promise<void>;
  close(): void;
}

/**
 * Indexes archived transcripts that indexed_files says are missing or stale.
 * Opens the DB on first use and loads the embedding model only when a file
 * actually needs indexing, so an up-to-date sync stays cheap.
 */
function createArchiveIndexer(excludedDirSet: ReadonlySet<string>): ArchiveIndexer {
  let state: {
    db: import('better-sqlite3').Database;
    mtimes: Map<string, number>;
    markFileIndexed: typeof import('../db.js').markFileIndexed;
    insertExchange: typeof import('../db.js').insertExchange;
    purgeArchivePath: typeof import('../db.js').purgeArchivePath;
  } | undefined;
  let embeddingsReady = false;

  async function open() {
    if (state) return state;
    const { initDatabase, insertExchange, getIndexedFileMtimes, markFileIndexed, purgeArchivePath } = await import('../db.js');
    const db = initDatabase();
    state = { db, mtimes: getIndexedFileMtimes(db), markFileIndexed, insertExchange, purgeArchivePath };
    return state;
  }

  return {
    async indexProject(projectDir, project, onProgress) {
      const out = { indexed: 0, exchanges: 0, errors: [] as Array<{ file: string; error: string }> };
      if (!fs.existsSync(projectDir)) return out;
      const { db, mtimes, markFileIndexed, insertExchange } = await open();

      const pending: Array<{ file: string; mtimeMs: number }> = [];
      for (const rel of findJsonlFiles(projectDir, excludedDirSet)) {
        const file = path.join(projectDir, rel);
        try {
          const mtimeMs = fs.statSync(file).mtimeMs;
          const indexedAt = mtimes.get(file);
          if (indexedAt === undefined || mtimeMs > indexedAt) pending.push({ file, mtimeMs });
        } catch {
          // vanished between walk and stat
        }
      }
      if (pending.length === 0) return out;

      const { generateExchangeEmbedding, initEmbeddings } = await import('../embeddings.js');
      const { parseConversation } = await import('../parser.js');

      for (const [i, { file, mtimeMs }] of pending.entries()) {
        onProgress?.(i, pending.length);
        try {
          if (shouldSkipConversation(file)) {
            markFileIndexed(db, file, mtimeMs, 0);
            mtimes.set(file, mtimeMs);
            continue;
          }
          const exchanges = await parseConversation(file, project, file);
          if (exchanges.length > 0 && !embeddingsReady) {
            await initEmbeddings();
            embeddingsReady = true;
          }
          for (const exchange of exchanges) {
            const toolNames = exchange.toolCalls?.map(tc => tc.toolName);
            const embedding = await generateExchangeEmbedding(exchange.userMessage, exchange.assistantMessage, toolNames);
            insertExchange(db, exchange, embedding, toolNames);
          }
          // Recorded only after every exchange landed: a crash mid-file leaves
          // no row, so the next run retries it (inserts are idempotent by id).
          markFileIndexed(db, file, mtimeMs, exchanges.length);
          mtimes.set(file, mtimeMs);
          out.indexed++;
          out.exchanges += exchanges.length;
        } catch (error) {
          out.errors.push({ file, error: error instanceof Error ? error.message : String(error) });
        }
      }
      onProgress?.(pending.length, pending.length);
      return out;
    },
    async purge(file) {
      const { db, mtimes, purgeArchivePath } = await open();
      purgeArchivePath(db, file);
      mtimes.delete(file);
    },
    async listConversations() {
      const { db } = await open();
      return (db.prepare('SELECT DISTINCT archive_path FROM exchanges').all() as Array<{ archive_path: string }>).map(r => r.archive_path);
    },
    close() {
      state?.db.close();
      state = undefined;
    },
  };
}

/**
 * Indexed conversations still waiting for a summary: not complete, file still
 * on disk, not already queued, not excluded. Cheap checks only — the marker
 * scan reads each file, so it runs later on just the files a run picks.
 */
export function collectSummaryBacklog(
  conversations: Iterable<string>,
  store: Pick<ConversationSyncStateStore, 'load'>,
  queued: ReadonlySet<string>,
  isExcluded: (file: string) => boolean,
): Array<{ path: string; state: SyncState }> {
  const backlog: Array<{ path: string; state: SyncState }> = [];
  for (const file of conversations) {
    if (queued.has(file) || isExcluded(file) || isCompleteBySize(file) || !fs.existsSync(file)) continue;
    const state = store.load(file);
    if (state.kind !== 'complete') backlog.push({ path: file, state });
  }
  return backlog;
}

export function extractSessionIdFromPath(filePath: string): string | null {
  // Extract session ID from filename. Handles two formats:
  //  - Plain Claude UUID:        /path/to/abc-123-def.jsonl -> abc-123-def
  //  - Codex rollout filename:   /path/rollout-2026-05-12T18-00-00-<uuid>.jsonl -> <uuid>
  const basename = path.basename(filePath, '.jsonl');
  const uuidRe = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(basename)) {
    return basename;
  }
  if (basename.startsWith('rollout-')) {
    const match = basename.match(uuidRe);
    if (match) return match[0];
  }
  return null;
}

export interface ProjectOutcome {
  copied: number;
  indexed: number;
  exchanges: number;
  errors: number;
}

/**
 * One sync run over a shared archive, driven one project at a time so a caller
 * can order and group projects across sources. Summaries are collected while
 * projects sync and generated once, by summarize(), at the end.
 */
export interface SyncSession {
  /** Copy a source project's transcripts into the archive, then index its archive dir. */
  syncProject(sourceDir: string, project: string, onProgress?: (done: number, of: number) => void): Promise<ProjectOutcome>;
  /** Index an archive-only project dir (its live transcripts are gone). */
  indexProject(project: string, onProgress?: (done: number, of: number) => void): Promise<ProjectOutcome>;
  summarize(): Promise<void>;
  readonly result: SyncResult;
  close(): void;
}

export function createSyncSession(destDir: string, options: SyncOptions = {}): SyncSession {
  const result: SyncResult = { copied: 0, skipped: 0, indexed: 0, summarized: 0, errors: [] };
  const store = openConversationSyncStateStore();
  const emit = options.onEvent ?? (() => {});
  const skipSummaries = options.skipSummaries === true || areSummariesSkipped();
  const excludedDirSet = new Set(getExcludedProjects());
  const indexer = createArchiveIndexer(excludedDirSet);
  const filesToSummarize: Array<{ path: string; state: SyncState }> = [];
  const inExcludedProject = (file: string) => excludedDirSet.has(path.relative(destDir, file).split(path.sep)[0]);

  // Index everything in the project's archive dir that indexed_files lacks —
  // not just what was copied now. A run that dies between copy and index
  // (e.g. a broken native binding) is healed here on the next run.
  async function indexInto(outcome: ProjectOutcome, project: string, onProgress?: (done: number, of: number) => void) {
    if (options.skipIndex) return;
    try {
      const r = await indexer.indexProject(path.join(destDir, project), project, onProgress);
      outcome.indexed += r.indexed;
      outcome.exchanges += r.exchanges;
      outcome.errors += r.errors.length;
      result.indexed += r.indexed;
      result.errors.push(...r.errors);
    } catch (error) {
      outcome.errors++;
      result.errors.push({ file: path.join(destDir, project), error: error instanceof Error ? error.message : String(error) });
    }
  }

  return {
    result,

    async syncProject(sourceDir, project, onProgress) {
      const outcome: ProjectOutcome = { copied: 0, indexed: 0, exchanges: 0, errors: 0 };
      const projectPath = path.join(sourceDir, project);

      for (const file of findJsonlFiles(projectPath, excludedDirSet)) {
        const srcFile = path.join(projectPath, file);
        const destFile = path.join(destDir, project, file);

        try {
          const { copied: wasCopied, shifted } = copyDistilled(srcFile, destFile);
          // The archive's old lines moved (e.g. a raw copy from before distill):
          // its indexed exchange ids no longer match, so re-index it whole.
          if (shifted) await indexer.purge(destFile);
          let state: SyncState;
          if (wasCopied) {
            result.copied++;
            outcome.copied++;
            state = store.markStale(destFile);
          } else {
            result.skipped++;
            if (isCompleteBySize(destFile)) continue;
            state = store.load(destFile);
          }

          // Check if this file needs a summary (whether newly copied or existing)
          if (!skipSummaries && state.kind !== 'complete' && !shouldSkipConversation(destFile)) {
            filesToSummarize.push({ path: destFile, state });
          }
        } catch (error) {
          outcome.errors++;
          result.errors.push({
            file: srcFile,
            error: error instanceof Error ? error.message : String(error)
          });
        }
      }

      await indexInto(outcome, project, onProgress);
      return outcome;
    },

    async indexProject(project, onProgress) {
      const outcome: ProjectOutcome = { copied: 0, indexed: 0, exchanges: 0, errors: 0 };
      await indexInto(outcome, project, onProgress);
      return outcome;
    },

    async summarize() {
      if (skipSummaries) return;
      // Plus every indexed conversation still unsummarized — archive-only
      // projects and subagent files never pass through syncProject's queue.
      try {
        const queued = new Set(filesToSummarize.map(f => f.path));
        filesToSummarize.push(...collectSummaryBacklog(await indexer.listConversations(), store, queued, inExcludedProject));
      } catch (error) {
        log.warn(`Could not read the summary backlog: ${error instanceof Error ? error.message : String(error)}`);
      }
      if (filesToSummarize.length === 0) return;
      const { parseConversation } = await import('../parser.js');
      const { detectTrivial, summarizeConversation, ClaudeUnavailableError } = await import('../summarizer.js');
      const { dedupAgainstSiblings } = await import('../dedup.js');

      const beforeFilter = filesToSummarize.length;
      const eligible = filesToSummarize.filter(f => f.state.kind !== 'poison' || isRetriable(f.state));
      const skippedPoison = beforeFilter - eligible.length;
      if (skippedPoison > 0) {
        log.info(`Skipping ${skippedPoison} file(s) that exceeded ${MAX_ATTEMPTS} retries (set EPISODIC_MEMORY_RETRY_ALL=1 to retry).`);
      }

      const summaryLimit = options.summaryLimit ?? DEFAULT_SUMMARY_LIMIT;
      const toSummarize: typeof eligible = [];
      for (const file of orderNewestFirst(eligible)) {
        if (toSummarize.length >= summaryLimit) break;
        // Backlog entries skipped the marker scan; do it now, only for picks.
        if (shouldSkipConversation(file.path)) {
          store.save(file.path, { kind: 'complete', lastUpdated: new Date().toISOString() });
          continue;
        }
        toSummarize.push(file);
      }
      const budgetMs = resolveSummaryBudgetMs(options.summaryBudgetMs, process.env.EPISODIC_MEMORY_SUMMARY_BUDGET_SEC);
      const budgetStartedAt = Date.now();
      const remaining = eligible.length - toSummarize.length;

      const concurrency = resolveSummaryConcurrency(
        options.concurrency,
        process.env.EPISODIC_MEMORY_CONCURRENCY,
      );

      log.info(`Generating summaries for ${toSummarize.length} conversation(s) (concurrency=${concurrency})...`);
      if (remaining > 0) {
        log.info(`  (${remaining} more need summaries - will process on next sync)`);
      }

      const total = toSummarize.length;
      let finished = 0;
      // A usage limit or a lost login fails every chat alike, at the price of one
      // `claude` start each. Counted in a row, so a chat that alone makes the
      // server fail does not hold up the others. Codex and trivial chats need no
      // Claude, so they go on, and their success says nothing about it.
      let unavailableInARow = 0;
      let hasClaude = options.hasClaude;

      async function summarizeOne(filePath: string, index: number): Promise<void> {
        const startedAt = Date.now();
        const project = path.basename(path.dirname(filePath));
        emit({ type: 'summary-start', file: filePath, project, index, total });
        // Rows are numbered in completion order so parallel workers print 1, 2, 3...
        const done = (ok: boolean, error?: string) =>
          emit({ type: 'summary-done', file: filePath, project, index: ++finished, total, ms: Date.now() - startedAt, ok, error });
        try {
          const exchanges = await parseConversation(filePath, project, filePath);

          if (exchanges.length === 0) {
            // Zero-exchange / metadata-only file (#91). Mark the state terminal
            // so it isn't re-parsed and re-queued on every sync run. If the file
            // later grows, copyIfNewer → markStale re-opens it for summarization.
            store.save(filePath, { kind: 'complete', lastUpdated: new Date().toISOString() });
            done(true);
            return;
          }

          log.info(`  Summarizing ${path.basename(filePath)} (${exchanges.length} exchanges)...`);
          const rawSummary = await summarizeConversation(exchanges, {
            hasClaude,
            parts: openSummaryParts(filePath),
          });

          if (detectTrivial(exchanges) === null && !exchanges.some(e => e.harness === 'codex')) unavailableInARow = 0;

          const summaryPath = filePath.replace('.jsonl', '-summary.txt');
          const { summary, deduped, similarity } = await dedupAgainstSiblings(rawSummary, summaryPath);
          if (deduped) {
            log.info(`    deduped ${path.basename(filePath)} (similarity=${similarity?.toFixed(3)})`);
          }
          const tmpSummaryPath = `${summaryPath}.tmp.${process.pid}`;
          fs.writeFileSync(tmpSummaryPath, summary, 'utf-8');
          fs.renameSync(tmpSummaryPath, summaryPath);
          result.summarized++;
          store.clearFailure(filePath);
          store.save(filePath, { kind: 'complete', lastUpdated: new Date().toISOString() });
          log.info(`    done ${path.basename(filePath)} in ${Date.now() - startedAt}ms`);
          done(true);
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error);
          if (error instanceof ClaudeUnavailableError) {
            if (++unavailableInARow === UNAVAILABLE_LIMIT) {
              hasClaude = false;
              log.warn(`Claude was unavailable ${UNAVAILABLE_LIMIT} times in a row; not asking it again in this sync.`);
            }
            done(false, msg);
            return;
          }
          unavailableInARow = 0;
          const newState = store.recordFailure(filePath, msg);
          const attempts = newState.kind === 'poison' ? newState.attempts : 0;
          log.warn(`    failed ${path.basename(filePath)} after ${Date.now() - startedAt}ms (attempt ${attempts}/${MAX_ATTEMPTS}): ${msg}`);
          result.errors.push({
            file: filePath,
            error: `Summary generation failed: ${msg}`
          });
          done(false, msg);
        }
      }

      // Bounded-concurrency pool: each worker pulls next file index until queue drained.
      let cursor = 0;
      const queue = toSummarize;
      const workers = Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
        while (true) {
          // In-flight summaries finish; no new one starts once the budget is spent.
          if (Date.now() - budgetStartedAt >= budgetMs) return;
          const i = cursor++;
          if (i >= queue.length) return;
          await summarizeOne(queue[i].path, i + 1);
        }
      });
      await Promise.all(workers);
      const unstarted = queue.length - Math.min(cursor, queue.length);
      if (unstarted > 0) {
        log.info(`Summary time budget (${Math.round(budgetMs / 1000)}s) spent; ${unstarted} left for the next sync.`);
      }
      const poisonCount = store.countPoison();
      if (poisonCount > 0) {
        log.info(`State: ${poisonCount} file(s) recorded as poison-pill (≥${MAX_ATTEMPTS} attempts).`);
      }
    },

    close() {
      indexer.close();
    },
  };
}

/** Project dirs in a source, minus excluded ones, sorted. */
export function listSourceProjects(sourceDir: string): string[] {
  if (!fs.existsSync(sourceDir)) return [];
  const excluded = new Set(getExcludedProjects());
  return fs.readdirSync(sourceDir, { withFileTypes: true })
    // Dirent.isDirectory() does not follow symlinks — worktree symlinks are skipped automatically
    .filter(entry => entry.isDirectory() && !excluded.has(entry.name))
    .map(entry => entry.name)
    .sort();
}

/** Archive project dirs, minus excluded ones, sorted. */
export function listArchiveProjects(destDir: string): string[] {
  if (!fs.existsSync(destDir)) return [];
  const excluded = new Set(getExcludedProjects());
  return fs.readdirSync(destDir, { withFileTypes: true })
    .filter(entry => entryIsDirectory(destDir, entry) && !excluded.has(entry.name))
    .map(entry => entry.name)
    .sort();
}

async function runProjects(
  projects: string[],
  session: SyncSession,
  onEvent: SyncOptions['onEvent'],
  run: (project: string, onProgress: (done: number, of: number) => void) => Promise<ProjectOutcome>,
): Promise<void> {
  const emit = onEvent ?? (() => {});
  for (const [i, project] of projects.entries()) {
    const index = i + 1;
    const total = projects.length;
    emit({ type: 'project-start', project, index, total });
    const outcome = await run(project, (done, of) => emit({ type: 'project-progress', project, index, total, done, of }));
    emit({ type: 'project-done', project, index, total, ...outcome });
  }
}

/**
 * Index archive project dirs that no source pass covered — typically projects
 * whose live transcripts Claude Code has already deleted.
 */
export async function indexArchive(destDir: string, options: IndexArchiveOptions = {}): Promise<SyncResult> {
  const projects = listArchiveProjects(destDir).filter(name => !options.skipProjects?.has(name));
  const session = createSyncSession(destDir, { skipSummaries: true });
  try {
    await runProjects(projects, session, options.onEvent, (project, onProgress) => session.indexProject(project, onProgress));
  } finally {
    session.close();
  }
  return session.result;
}

export async function syncConversations(
  sourceDir: string,
  destDir: string,
  options: SyncOptions = {}
): Promise<SyncResult> {
  const session = createSyncSession(destDir, options);
  try {
    await runProjects(listSourceProjects(sourceDir), session, options.onEvent, (project, onProgress) =>
      session.syncProject(sourceDir, project, onProgress));
  } finally {
    session.close();
  }
  await session.summarize();
  return session.result;
}
