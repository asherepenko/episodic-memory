import { formatDateRange, formatSummaryIndex, type IndexStats } from './stats.js';
import { createUi, formatAgo, formatBar, num, plural, tildify, type Status, type Ui } from './cli-ui.js';
import { VERSION } from './version.js';

/**
 * Everything `status` needs, gathered by status-cli and passed in so the
 * report formatting stays pure and unit-testable (mirrors doctor.ts).
 */
export interface StatusInput {
  dbPath: string;
  dbExists: boolean;
  nativeBindingOk: boolean;
  nativeBindingError?: string;
  stats: IndexStats;
  staleEmbeddings: number;
  /** conversations permanently skipped (attempts >= MAX_ATTEMPTS) */
  poison: number;
  /** ANTHROPIC_API_KEY or EPISODIC_MEMORY_API_BASE_URL present */
  apiEnvSet: boolean;
  /** ISO timestamp of the most recent sync run, if known */
  lastSync?: string;
  /** ISO "now" for relative-age formatting (injected for testability) */
  now: string;
}

export interface StatusReport {
  text: string;
  ok: boolean;
}

const COL = 12;
const HEADER_WIDTH = 52;

/**
 * Draw the at-a-glance dashboard. Facts sit in one aligned column; anything
 * that needs Andrew's attention is repeated at the bottom with its fix.
 * Returns `ok`, which reflects the core engine (native binding loads +
 * database present) — an empty index and pending summaries are normal early
 * states, not failures.
 */
export function renderStatus(ui: Ui, input: StatusInput): boolean {
  const { stats } = input;
  const ok = input.nativeBindingOk && input.dbExists;
  const field = (label: string, value: string) => ui.line(` ${label.padEnd(COL)}${value}`);
  const more = (value: string) => ui.line(` ${' '.repeat(COL)}${value}`);
  const mark = (good: boolean) => (good ? ui.paint('green', '✓') : ui.paint('red', '✗'));

  const title = `Episodic Memory v${VERSION}`;
  const health = ok ? ui.paint('green', '● healthy') : ui.paint('red', '● unhealthy');
  ui.line(` ${ui.paint('bold', 'Episodic Memory')} ${ui.paint('dim', `v${VERSION}`)}${' '.repeat(Math.max(2, HEADER_WIDTH - title.length))}${health}`);
  ui.line();

  const syncedAt = input.lastSync ? Date.parse(input.lastSync) : NaN;
  const synced = !input.lastSync ? 'never synced'
    : Number.isFinite(syncedAt) ? `synced ${formatAgo(syncedAt, Date.parse(input.now))}`
    : `synced ${input.lastSync}`;

  if (stats.totalConversations === 0) {
    field('Index', `none indexed yet · ${synced}`);
  } else {
    field('Index', `${plural(stats.totalConversations, 'conversation')} · ${plural(stats.totalExchanges, 'exchange')}`);
    more([stats.dateRange ? formatDateRange(stats.dateRange.earliest, stats.dateRange.latest) : undefined, synced].filter(Boolean).join(' · '));

    const done = stats.conversationsUpToDate;
    // Conversations that will never get a summary (the summarizer's own chats,
    // transcripts that are gone) are left out of the bar, so it can reach 100%.
    const waiting = stats.conversationsWaiting;
    const wanted = done + waiting + input.poison;
    const pct = wanted === 0 ? 100 : Math.floor((done / wanted) * 100);
    field('Summaries', `${ui.paint('green', formatBar(done, wanted))} ${pct}%`);
    const notNeeded = Math.max(0, stats.totalConversations - wanted);
    const parts = [`${num(done)} done`, `${num(waiting)} waiting`];
    if (notNeeded > 0) parts.push(`${num(notNeeded)} not needed`);
    if (input.poison > 0) parts.push(ui.paint('yellow', `${num(input.poison)} failed`));
    more(parts.join(' · '));
  }

  if (stats.summaryIndex) field('Decisions', formatSummaryIndex(stats.summaryIndex));

  field('Embeddings', input.staleEmbeddings > 0
    ? `${ui.paint('yellow', '⚠')} ${plural(input.staleEmbeddings, 'exchange')} on an old model`
    : `${mark(true)} all current`);
  field('Engine', `${mark(input.nativeBindingOk)} SQLite ${input.nativeBindingOk ? 'loaded' : 'not loaded'} · ${input.dbExists ? mark(true) : ui.paint('yellow', '⚠')} database`);
  field('Summary API', `${ui.paint('dim', '·')} ${input.apiEnvSet ? 'API key from env' : 'Claude Code auth'}`);

  // Problems, each with the one command that fixes it.
  const problems: Array<[Status, string, string]> = [];
  if (!input.nativeBindingOk) {
    problems.push(['fail', `SQLite binding not loaded${input.nativeBindingError ? ` — ${input.nativeBindingError}` : ''}`, 'fix: cd <plugin-dir> && npm rebuild better-sqlite3']);
  }
  if (!input.dbExists) {
    problems.push(['warn', `index database not created yet (${tildify(input.dbPath)})`, 'run: episodic-memory sync']);
  }
  if (input.staleEmbeddings > 0) {
    problems.push(['warn', `${plural(input.staleEmbeddings, 'exchange')} on an old embedding model`, 're-embedding a batch on each sync']);
  }
  if (input.poison > 0) {
    problems.push(['warn', `${plural(input.poison, 'summary', 'summaries')} failed for good`, 'retry: EPISODIC_MEMORY_RETRY_ALL=1 episodic-memory sync']);
  }
  for (const [status, text, fix] of problems) {
    ui.line();
    ui.line(` ${status === 'fail' ? ui.paint('red', '✗') : ui.paint('yellow', '⚠')} ${text}`);
    ui.line(`   ${ui.paint('dim', fix)}`);
  }

  return ok;
}

/** Plain-text rendering (no color, no animation); same layout as the terminal. */
export function buildStatusReport(input: StatusInput): StatusReport {
  const chunks: string[] = [];
  const ok = renderStatus(createUi({ out: { write: s => chunks.push(s) }, live: { write: () => {} }, color: false }), input);
  return { text: chunks.join(''), ok };
}
