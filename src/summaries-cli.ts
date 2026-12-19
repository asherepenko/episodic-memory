import { parseArgs } from 'node:util';
import { initDatabase } from './db.js';
import { normalizeRepo, repoCwdClause } from './search.js';
import type { Correction } from './summary-index.js';

// Export contract v1: docs/export-contract.md. Additive fields keep version 1;
// any rename, removal or type change bumps it.
const CONTRACT_VERSION = 1;

const USAGE = 'Usage: episodic-memory summaries (--since <RFC3339> | --after-seq <N>) [--repo <abs-path>] --json';

const HELP = `
${USAGE}

Export session summaries as versioned JSON for other tools.
The format is documented in docs/export-contract.md.

  --since <time>    Bootstrap: sessions that ended at or after this time,
                    e.g. 2026-01-01T00:00:00Z or 2026-01-01T02:00:00+02:00.
  --after-seq <N>   Incremental: rows written after change counter N.
                    Pass the max_seq of your previous run.
  --repo <path>     Only sessions in this repo or its __worktrees checkouts.
  --json            Required. Print one JSON document on stdout.
`;

const SINCE = /^(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;

class UsageError extends Error {}

interface Query {
  since?: string;
  afterSeq?: number;
  repo?: string;
}

/** The literal date, before any offset, must exist on the calendar. */
function realDate(y: number, m: number, d: number): boolean {
  const t = new Date(0);
  t.setUTCFullYear(y, m - 1, d);
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

function parseSince(value: string): string {
  const m = SINCE.exec(value);
  const ms = Date.parse(value);
  if (!m || !Number.isFinite(ms) || !realDate(Number(m[1]), Number(m[2]), Number(m[3]))) {
    throw new UsageError(`invalid --since "${value}"`);
  }
  const iso = new Date(ms).toISOString();
  if (!/^\d{4}-/.test(iso)) throw new UsageError(`--since "${value}" is outside years 0000-9999`);
  return iso;
}

function parseQuery(argv: string[]): Query | 'help' {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      strict: true,
      allowPositionals: false,
      options: {
        since: { type: 'string' },
        'after-seq': { type: 'string' },
        repo: { type: 'string', multiple: true },
        json: { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
      },
    });
  } catch (err) {
    throw new UsageError(err instanceof Error ? err.message : String(err));
  }
  const v = parsed.values;
  if (v.help) return 'help';
  if (!v.json) throw new UsageError('--json is required');
  if ((v.since === undefined) === (v['after-seq'] === undefined)) {
    throw new UsageError('pass exactly one of --since or --after-seq');
  }
  const q: Query = {};
  if (v.since !== undefined) q.since = parseSince(v.since);
  if (v['after-seq'] !== undefined) {
    const raw = v['after-seq'];
    const n = Number(raw);
    if (!/^\d+$/.test(raw) || !Number.isSafeInteger(n)) throw new UsageError(`invalid --after-seq "${raw}"`);
    q.afterSeq = n;
  }
  if (v.repo !== undefined) {
    if (v.repo.length !== 1) throw new UsageError('--repo may be given once');
    let repo: string | undefined;
    try {
      repo = normalizeRepo(v.repo[0]);
    } catch (err) {
      throw new UsageError(err instanceof Error ? err.message : String(err));
    }
    if (!repo) throw new UsageError('--repo / would match everything; leave --repo out');
    q.repo = repo;
  }
  return q;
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

function exportSummaries(q: Query): string {
  const db = initDatabase();
  try {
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
    const { rows, maxSeq } = db.transaction(() => ({
      rows: select.all(...params) as Row[],
      maxSeq: ((counter.get() as { value: number } | undefined)?.value) ?? 0,
    }))();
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
  } finally {
    db.close();
  }
}

function main(): void {
  let q: Query | 'help';
  try {
    q = parseQuery(process.argv.slice(2));
  } catch (err) {
    if (!(err instanceof UsageError)) throw err;
    process.stderr.write(`episodic-memory summaries: ${err.message}\n${USAGE}\n`);
    process.exit(2);
  }
  if (q === 'help') {
    console.log(HELP);
    return;
  }
  process.stdout.write(exportSummaries(q) + '\n');
}

try {
  main();
} catch (error) {
  console.error('Error exporting summaries:', error);
  process.exit(1);
}
