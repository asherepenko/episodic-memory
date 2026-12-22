import fs from 'fs';
import type Database from 'better-sqlite3';
import { generatePassageEmbedding } from './embeddings.js';

export type SummaryKind = 'structured' | 'prose' | 'pointer' | 'trivial';

export interface Correction {
  action: string;
  correction: string;
  fix: string;
}

export interface ParsedSummary {
  kind: SummaryKind;
  decisions: string[];
  changes: string;
  body: string;
  /** null: no corrections data (no block, or a block left unclosed); []: checked, none. */
  corrections: Correction[] | null;
}

const ANY_TAG = /<\/?[A-Za-z][^<>]*>/g;
const BULLET = /^[-*] /;
const CORRECTIONS_OPEN = /<corrections\s*>/gi;
const SECTION_OPEN = /<(?:corrections|changes|decisions|blockers)\s*>/i;
const CORRECTIONS_CLOSE = /<\/corrections\s*>/i;

// A section ends at its close tag or at the next tag of any kind, so a
// summary truncated mid-output still yields the sections that were written.
function sectionText(text: string, tag: string): string {
  const open = new RegExp(`<${tag}\\s*>`, 'i').exec(text);
  if (!open) return '';
  const rest = text.slice(open.index + open[0].length);
  const end = rest.search(/<\/?[A-Za-z]/);
  return end === -1 ? rest : rest.slice(0, end);
}

function collapse(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

function parseCorrectionLine(line: string): Correction | null {
  const parts = line.trim().replace(BULLET, '').split(' :: ').map(p => p.trim());
  if (parts.length < 3) return null;
  const [action, correction, ...rest] = parts;
  const fix = rest.join(' :: ').trim();
  return action && correction && fix ? { action, correction, fix } : null;
}

// Scans left to right. A block is closed only by a closer that comes before
// the next section opener, so an unclosed block never swallows a later
// section. Every block, closed or not, is cut out of the returned text.
function extractCorrections(text: string): { rest: string; corrections: Correction[] | null } {
  let rest = '';
  let pos = 0;
  let found = false;
  let unclosed = false;
  let nonBlank = false;
  const items: Correction[] = [];
  const opener = new RegExp(CORRECTIONS_OPEN.source, 'gi');
  for (let open = opener.exec(text); open; open = opener.exec(text)) {
    found = true;
    rest += text.slice(pos, open.index);
    const start = open.index + open[0].length;
    const after = text.slice(start);
    const next = after.search(SECTION_OPEN);
    const close = CORRECTIONS_CLOSE.exec(after);
    if (close && (next === -1 || close.index < next)) {
      for (const line of after.slice(0, close.index).split('\n')) {
        if (line.trim() !== '') nonBlank = true;
        const item = parseCorrectionLine(line);
        if (item) items.push(item);
      }
      pos = start + close.index + close[0].length;
    } else {
      unclosed = true;
      pos = next === -1 ? text.length : start + next;
    }
    opener.lastIndex = pos;
  }
  rest += text.slice(pos);
  // Text the model wrote but we could not parse is unknown, not "none".
  const unparsed = nonBlank && items.length === 0;
  return { rest, corrections: !found || unclosed || unparsed ? null : items };
}

export function parseSummary(raw: string): ParsedSummary {
  const { rest: text, corrections } = extractCorrections(raw);
  const decisions = sectionText(text, 'decisions')
    .split('\n')
    .map(line => line.trim().replace(BULLET, '').trim())
    .filter(line => line.length > 0);
  const changes = sectionText(text, 'changes').trim();
  const body = collapse(text.replace(ANY_TAG, ' '));

  let kind: SummaryKind = 'prose';
  const trimmed = text.trim();
  if (decisions.length > 0 || changes.length > 0) kind = 'structured';
  else if (trimmed.startsWith('Same session as')) kind = 'pointer';
  else if (trimmed.startsWith('Trivial conversation')) kind = 'trivial';

  return { kind, decisions, changes, body, corrections };
}

export interface IndexSummariesResult {
  indexed: number;
  skipped: Record<string, number>;
  deleted: number;
  embedFailed: number;
  remaining: number;
}

interface MainExchange {
  exchange_id: string;
  session_id: string | null;
  project: string | null;
  cwd: string | null;
  timestamp: string;
}

interface IndexedRow extends MainExchange {
  summary_mtime_ms: number;
}

interface Marker {
  summary_mtime_ms: number;
  reason: string;
}

type Action =
  | { kind: 'delete'; path: string; hadRow: boolean }
  | { kind: 'skip'; path: string; reason: string; mtime: number }
  | { kind: 'meta'; path: string; meta: MainExchange }
  | { kind: 'index'; path: string; mtime: number; meta: MainExchange; parsed: ParsedSummary; text: string };

const META_FIELDS = ['exchange_id', 'session_id', 'project', 'cwd', 'timestamp'] as const;

export function summaryPathFor(archivePath: string): string {
  return (archivePath.endsWith('.jsonl') ? archivePath.slice(0, -'.jsonl'.length) : archivePath) + '-summary.txt';
}

/** Why a summary gets no row in the index, or null when it gets one. */
export function skipReason(parsed: ParsedSummary): 'pointer' | 'trivial' | null {
  if (parsed.kind === 'pointer') return 'pointer';
  if (parsed.kind === 'trivial' || (parsed.kind === 'prose' && parsed.body === '')) return 'trivial';
  return null;
}

function sameMeta(a: MainExchange, b: MainExchange): boolean {
  return META_FIELDS.every(f => (a[f] ?? null) === (b[f] ?? null));
}

function embedText(parsed: ParsedSummary): string {
  return parsed.kind === 'structured'
    ? `Decisions: ${parsed.decisions.join('\n')}\n\nChanges: ${parsed.changes}`
    : parsed.body;
}

function statMtime(file: string): number | undefined {
  try {
    return Math.trunc(fs.statSync(file).mtimeMs);
  } catch {
    return undefined;
  }
}

interface Snapshot {
  paths: string[];
  rows: Map<string, IndexedRow>;
  markers: Map<string, Marker>;
  vecIds: Set<string>;
  mains: Map<string, MainExchange>;
}

function takeSnapshot(db: Database.Database): Snapshot {
  const newestFirst = (db.prepare(
    'SELECT archive_path FROM exchanges GROUP BY archive_path ORDER BY MAX(timestamp) DESC',
  ).all() as Array<{ archive_path: string }>).map(r => r.archive_path);

  const rows = new Map<string, IndexedRow>();
  for (const r of db.prepare(
    'SELECT archive_path, exchange_id, session_id, project, cwd, timestamp, summary_mtime_ms FROM session_summaries',
  ).all() as Array<IndexedRow & { archive_path: string }>) rows.set(r.archive_path, r);

  const markers = new Map<string, Marker>();
  for (const m of db.prepare(
    'SELECT archive_path, summary_mtime_ms, reason FROM session_summary_skips',
  ).all() as Array<Marker & { archive_path: string }>) markers.set(m.archive_path, m);

  const vecIds = new Set((db.prepare('SELECT id FROM vec_session_summaries').all() as Array<{ id: string }>).map(r => r.id));

  const mains = new Map<string, MainExchange>();
  for (const r of db.prepare(`
    SELECT e.archive_path AS path, e.id AS exchange_id, e.session_id, e.project, e.cwd, m.max_ts AS timestamp
    FROM exchanges e
    JOIN (
      SELECT archive_path, MIN(line_start) AS first_line, MAX(timestamp) AS max_ts
      FROM exchanges WHERE COALESCE(is_sidechain, 0) = 0 GROUP BY archive_path
    ) m ON m.archive_path = e.archive_path AND e.line_start = m.first_line
    WHERE COALESCE(e.is_sidechain, 0) = 0
    ORDER BY e.id
  `).all() as Array<MainExchange & { path: string }>) {
    if (!mains.has(r.path)) mains.set(r.path, r);
  }

  // Paths no exchange mentions any more still need their rows and markers reconciled.
  const seen = new Set(newestFirst);
  const paths = [...newestFirst];
  for (const p of [...rows.keys(), ...markers.keys()]) {
    if (!seen.has(p)) {
      seen.add(p);
      paths.push(p);
    }
  }
  return { paths, rows, markers, vecIds, mains };
}

/** The snapshot for a few paths, read by index lookups instead of a full pass over exchanges. */
function takeSnapshotOf(db: Database.Database, paths: string[]): Snapshot {
  const row = db.prepare('SELECT exchange_id, session_id, project, cwd, timestamp, summary_mtime_ms FROM session_summaries WHERE archive_path = ?');
  const marker = db.prepare('SELECT summary_mtime_ms, reason FROM session_summary_skips WHERE archive_path = ?');
  const vec = db.prepare('SELECT id FROM vec_session_summaries WHERE id = ?');
  const main = db.prepare(`
    SELECT id AS exchange_id, session_id, project, cwd,
      (SELECT MAX(timestamp) FROM exchanges WHERE archive_path = ? AND COALESCE(is_sidechain, 0) = 0) AS timestamp
    FROM exchanges WHERE archive_path = ? AND COALESCE(is_sidechain, 0) = 0
    ORDER BY line_start, id LIMIT 1`);
  const snap: Snapshot = { paths, rows: new Map(), markers: new Map(), vecIds: new Set(), mains: new Map() };
  for (const p of paths) {
    const r = row.get(p) as IndexedRow | undefined;
    if (r) snap.rows.set(p, r);
    const m = marker.get(p) as Marker | undefined;
    if (m) snap.markers.set(p, m);
    if (vec.get(p)) snap.vecIds.add(p);
    const e = main.get(p, p) as MainExchange | undefined;
    if (e) snap.mains.set(p, e);
  }
  return snap;
}

/**
 * Conversations whose summary file is new, changed or gone since it was indexed,
 * plus those skipped for want of a main exchange that has since arrived. Uses file
 * times and index lookups, so it never reads all exchange rows. Changes to a row's metadata alone are left to the full pass each sync makes.
 */
export function findWaitingSummaries(db: Database.Database): string[] {
  const seen = new Map<string, number>();
  const arrived = new Set<string>();
  const hasMain = db.prepare('SELECT 1 FROM exchanges WHERE archive_path = ? AND COALESCE(is_sidechain, 0) = 0 LIMIT 1');
  for (const m of db.prepare('SELECT archive_path, summary_mtime_ms, reason FROM session_summary_skips').all() as Array<Marker & { archive_path: string }>) {
    seen.set(m.archive_path, m.summary_mtime_ms);
    if (m.reason === 'no-main-exchange' && hasMain.get(m.archive_path)) arrived.add(m.archive_path);
  }
  for (const r of db.prepare('SELECT archive_path, summary_mtime_ms FROM session_summaries').all() as Array<{ archive_path: string; summary_mtime_ms: number }>) {
    seen.set(r.archive_path, r.summary_mtime_ms);
  }
  const paths = new Set(seen.keys());
  for (const r of db.prepare('SELECT DISTINCT archive_path FROM exchanges').all() as Array<{ archive_path: string }>) paths.add(r.archive_path);
  return [...paths].filter(p => !/[\\/]subagents[\\/]/.test(p)
    && (arrived.has(p) || statMtime(summaryPathFor(p)) !== seen.get(p)));
}

function planPath(snap: Snapshot, archivePath: string): Action | null {
  const row = snap.rows.get(archivePath);
  const marker = snap.markers.get(archivePath);
  const known = row !== undefined || marker !== undefined;
  const summaryFile = summaryPathFor(archivePath);
  const mtime = statMtime(summaryFile);

  if (mtime === undefined || !fs.existsSync(archivePath)) {
    return known ? { kind: 'delete', path: archivePath, hadRow: row !== undefined } : null;
  }

  const skip = (reason: string): Action | null =>
    !row && marker?.reason === reason && marker.summary_mtime_ms === mtime
      ? null
      : { kind: 'skip', path: archivePath, reason, mtime };

  if (/[\\/]subagents[\\/]/.test(archivePath)) return skip('subagents');
  const meta = snap.mains.get(archivePath);
  if (!meta) return skip('no-main-exchange');

  const fileUnchanged = row?.summary_mtime_ms === mtime;
  const markerUnchanged = !row && marker?.summary_mtime_ms === mtime && marker.reason !== 'no-main-exchange';
  if (markerUnchanged) return null;
  if (row && fileUnchanged && snap.vecIds.has(archivePath)) {
    return sameMeta(row, meta) ? null : { kind: 'meta', path: archivePath, meta };
  }

  let raw: string;
  try {
    raw = fs.readFileSync(summaryFile, 'utf-8');
  } catch {
    return skip('unreadable');
  }
  const parsed = parseSummary(raw);
  const reason = skipReason(parsed);
  if (reason) return skip(reason);
  return { kind: 'index', path: archivePath, mtime, meta, parsed, text: embedText(parsed) };
}

function planActions(db: Database.Database, paths?: string[]): Action[] {
  const snap = paths ? takeSnapshotOf(db, paths) : takeSnapshot(db);
  const actions: Action[] = [];
  for (const p of snap.paths) {
    const action = planPath(snap, p);
    if (action) actions.push(action);
  }
  return actions;
}

/** The parts of an index row that indexSummaries would leave. */
export interface PlannedRow {
  timestamp: string;
  /** undefined: the row keeps its stored corrections. */
  corrections?: Correction[] | null;
}

/** What indexSummaries would change for these paths, without writing; null: no row would be left. */
export function planSummaryIndex(db: Database.Database, paths: string[]): Map<string, PlannedRow | null> {
  return new Map(planActions(db, paths).map(a => [
    a.path,
    a.kind === 'index' ? { timestamp: a.meta.timestamp, corrections: a.parsed.corrections }
      : a.kind === 'meta' ? { timestamp: a.meta.timestamp }
      : null,
  ]));
}

function prepareWrites(db: Database.Database) {
  const delRow = db.prepare('DELETE FROM session_summaries WHERE archive_path = ?');
  const delVec = db.prepare('DELETE FROM vec_session_summaries WHERE id = ?');
  const delMarker = db.prepare('DELETE FROM session_summary_skips WHERE archive_path = ?');
  const insMarker = db.prepare('INSERT INTO session_summary_skips (archive_path, summary_mtime_ms, reason) VALUES (?, ?, ?)');
  const insRow = db.prepare(`INSERT INTO session_summaries
    (archive_path, exchange_id, session_id, project, cwd, timestamp, decisions, changes, body, summary_mtime_ms,
     corrections, change_seq)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const bump = db.prepare('UPDATE summary_change_seq SET value = value + 1 WHERE id = 1 RETURNING value');
  const nextSeq = (): number => (bump.get() as { value: number }).value;
  const insVec = db.prepare('INSERT INTO vec_session_summaries (id, embedding) VALUES (?, ?)');
  const updMeta = db.prepare(`UPDATE session_summaries
    SET exchange_id = ?, session_id = ?, project = ?, cwd = ?, timestamp = ?, change_seq = ? WHERE archive_path = ?`);

  const clear = (p: string) => {
    delRow.run(p);
    delVec.run(p);
    delMarker.run(p);
  };

  return (action: Action, vec: number[] | null): void => {
    if (action.kind === 'meta') {
      const m = action.meta;
      updMeta.run(m.exchange_id, m.session_id, m.project, m.cwd, m.timestamp, nextSeq(), action.path);
      return;
    }
    clear(action.path);
    if (action.kind === 'skip') {
      insMarker.run(action.path, action.mtime, action.reason);
    } else if (action.kind === 'index') {
      const { meta, parsed } = action;
      insRow.run(action.path, meta.exchange_id, meta.session_id, meta.project, meta.cwd, meta.timestamp,
        parsed.decisions.join('\n'), parsed.changes, parsed.body, action.mtime,
        parsed.corrections === null ? null : JSON.stringify(parsed.corrections), nextSeq());
      if (vec) insVec.run(action.path, Buffer.from(new Float32Array(vec).buffer));
    }
  };
}

/**
 * The only writer of the summary index. Compares every summary file with the
 * index and fixes the difference: new or changed files are indexed, files that
 * became pointers or trivial, or lost their main exchanges, are removed and
 * marked, and files that vanished are deleted. Safe to kill at any point: each
 * path is one transaction. `limit` and `deadlineMs` cap embeddings only.
 */
export async function indexSummaries(
  db: Database.Database,
  opts: {
    /** Only these conversations; default: all, which reads every exchange row. */
    paths?: string[];
    limit?: number;
    deadlineMs?: number;
    /** paths written per transaction; the sync phase uses 1, the CLI 50 */
    batchSize?: number;
    onProgress?: (p: { indexed: number; total: number; remaining: number }) => void;
  },
): Promise<IndexSummariesResult> {
  db.exec('CREATE INDEX IF NOT EXISTS idx_exchanges_cwd ON exchanges(cwd)');

  const actions = planActions(db, opts.paths);

  const limit = opts.limit ?? Infinity;
  const deadlineMs = opts.deadlineMs ?? Infinity;
  const batchSize = Math.max(1, opts.batchSize ?? 1);
  const startedAt = Date.now();
  const total = actions.filter(a => a.kind === 'index').length;
  const result: IndexSummariesResult = { indexed: 0, skipped: {}, deleted: 0, embedFailed: 0, remaining: 0 };
  const write = prepareWrites(db);
  let embedded = 0;

  for (let i = 0; i < actions.length; i += batchSize) {
    const batch: Array<{ action: Action; vec: number[] | null }> = [];
    for (const action of actions.slice(i, i + batchSize)) {
      let vec: number[] | null = null;
      if (action.kind === 'index') {
        if (embedded >= limit || Date.now() - startedAt >= deadlineMs) {
          result.remaining++;
          continue;
        }
        embedded++;
        try {
          vec = await generatePassageEmbedding(action.text);
        } catch (err) {
          result.embedFailed++;
          console.error(`episodic-memory: embedding failed for ${action.path}: ${err instanceof Error ? err.message : err}`);
        }
      }
      batch.push({ action, vec });
    }

    db.transaction(() => {
      for (const { action, vec } of batch) {
        try {
          db.transaction(() => write(action, vec))();
        } catch (err) {
          result.skipped['write-failed'] = (result.skipped['write-failed'] ?? 0) + 1;
          console.error(`episodic-memory: summary write failed for ${action.path}: ${err instanceof Error ? err.message : err}`);
          continue;
        }
        if (action.kind === 'index') result.indexed++;
        else if (action.kind === 'delete' && action.hadRow) result.deleted++;
        else if (action.kind === 'skip') result.skipped[action.reason] = (result.skipped[action.reason] ?? 0) + 1;
      }
    })();

    opts.onProgress?.({ indexed: result.indexed, total, remaining: result.remaining });
  }

  return result;
}

export function formatSummaryIndexLine(r: IndexSummariesResult): string {
  const skipped = Object.values(r.skipped).reduce((a, b) => a + b, 0);
  return `summaries: indexed ${r.indexed}, skipped ${skipped}, deleted ${r.deleted}, embed failures ${r.embedFailed}, remaining ${r.remaining}`;
}
