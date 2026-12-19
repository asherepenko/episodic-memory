import type Database from 'better-sqlite3';
import { initDatabase } from './db.js';
import { repoCwdClause } from './search.js';
import type { Correction } from './summary-index.js';

// Export contract v1: docs/export-contract.md. Additive fields keep version 1;
// any rename, removal or type change bumps it.
const CONTRACT_VERSION = 1;

export interface Query {
  since?: string;
  afterSeq?: number;
  repo?: string;
}

interface Row {
  archive_path: string;
  session_id: string | null;
  cwd: string | null;
  timestamp: string | null;
  change_seq: number | null;
  decisions: string | null;
  corrections: string | null;
}

function isCorrection(x: unknown): x is Correction {
  if (typeof x !== 'object' || x === null) return false;
  const c = x as Record<string, unknown>;
  return ['action', 'correction', 'fix'].every(k => typeof c[k] === 'string' && (c[k] as string).trim() !== '');
}

function corrections(stored: string | null): Correction[] | null {
  if (stored === null) return null;
  try {
    const value: unknown = JSON.parse(stored);
    if (!Array.isArray(value) || !value.every(isCorrection)) return null;
    return value.map(c => ({ action: c.action, correction: c.correction, fix: c.fix }));
  } catch {
    return null;
  }
}

export function exportSummaries(q: Query): string {
  const db = initDatabase();
  try {
    return readSummaries(db, q);
  } finally {
    db.close();
  }
}

/** `afterRows` runs between the two reads; tests use it to write from another connection. */
export function readSummaries(db: Database.Database, q: Query, hooks: { afterRows?: () => void } = {}): string {
  const where: string[] = [];
  const params: unknown[] = [];
  let order: string;
  if (q.afterSeq !== undefined) {
    where.push('s.change_seq > ?');
    params.push(q.afterSeq);
    order = 's.change_seq ASC';
  } else {
    where.push('s.timestamp >= ?');
    params.push(q.since);
    order = 's.timestamp ASC, s.archive_path ASC';
  }
  if (q.repo) {
    const clause = repoCwdClause('s', q.repo);
    where.push(clause.sql);
    params.push(...clause.params);
  }
  const select = db.prepare(`SELECT s.archive_path, s.session_id, s.cwd, s.timestamp, s.change_seq, s.decisions, s.corrections
    FROM session_summaries s WHERE ${where.join(' AND ')} ORDER BY ${order}`);
  const counter = db.prepare('SELECT value FROM summary_change_seq WHERE id = 1');
  // One read transaction: rows and max_seq come from the same WAL snapshot.
  const { rows, maxSeq } = db.transaction(() => {
    const found = select.all(...params) as Row[];
    hooks.afterRows?.();
    const maxSeq = (counter.get() as { value: number } | undefined)?.value ?? 0;
    return { rows: found, maxSeq };
  })();
  return JSON.stringify({
    version: CONTRACT_VERSION,
    max_seq: maxSeq,
    sessions: rows.map(r => ({
      session_id: r.session_id,
      path: r.archive_path,
      cwd: r.cwd,
      ended_at: r.timestamp,
      seq: r.change_seq,
      decisions: (r.decisions ?? '').split('\n').map(d => d.trim()).filter(d => d.length > 0),
      corrections: corrections(r.corrections),
    })),
  });
}
