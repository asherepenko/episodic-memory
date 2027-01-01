import type Database from 'better-sqlite3';

/** Up to this many repo-filtered exchanges are scored exactly instead of through vec0's KNN. */
const EXACT_SCAN_MAX = 20000;

/** KNN candidates when a repo filter matches too many exchanges for an exact scan. */
const KNN_K_MAX = 4096;

/** Conditions on the `e` alias, and their bound parameters in the same order. */
export interface ExchangeFilter {
  parts: string[];
  params: unknown[];
}

export const EXCHANGE_COLUMNS = `
        e.id,
        e.project,
        e.timestamp,
        e.user_message,
        e.assistant_message,
        e.archive_path,
        e.line_start,
        e.line_end,
        e.parent_uuid,
        e.is_sidechain,
        e.harness,
        e.session_id,
        e.cwd,
        e.git_branch,
        e.claude_version,
        e.agent_version,
        e.model,
        e.model_provider,
        e.thinking_level,
        e.thinking_disabled,
        e.thinking_triggers`;

/**
 * Main-thread rowids that pass the filter, as a condition on `rowid`. Every
 * condition gets its own subquery so that each is answered from its own index:
 * is_sidechain, cwd, session_id and git_branch are stored after the message
 * text, so reading them from the table opens every candidate's whole message,
 * which took 25-40 s on a cold 3.4 GB index. (idx_exchanges_cwd appears with
 * the first summary indexing; until then a repo filter does read the table.)
 * The unary + keeps SQLite from using rowid to drive the FTS5 or vec0 scan.
 */
function allowed(rowid: string, filter: ExchangeFilter): string {
  return ['e.is_sidechain = 0', ...filter.parts]
    .map(part => `+${rowid} IN (SELECT e.rowid FROM exchanges AS e WHERE ${part})`)
    .join(' AND ');
}

/** Load full rows for an already ranked and limited list of (rid, rank) pairs. */
function loadRanked(ranked: string, distance: string): string {
  return `
    SELECT ${EXCHANGE_COLUMNS}, ${distance} AS distance
    FROM (${ranked}) AS h
    JOIN exchanges AS e ON e.rowid = h.rid
    ORDER BY h.rank
  `;
}

/** Lexical list: BM25 over the FTS5 index, user side weighted double. */
export function exchangeTextList(db: Database.Database, match: string, filter: ExchangeFilter, limit: number): any[] {
  return db.prepare(loadRanked(`
    SELECT f.rowid AS rid, bm25(exchanges_fts, 2.0, 1.0) AS rank
    FROM exchanges_fts AS f
    WHERE exchanges_fts MATCH ? AND ${allowed('f.rowid', filter)}
    ORDER BY rank
    LIMIT ?
  `, '0')).all(match, ...filter.params, limit);
}

/**
 * Nearest exchanges to `vector`. A repo filter scores every matching exchange
 * exactly, up to `exactScanMax`; otherwise vec0's KNN picks candidates first.
 */
export function exchangeVectorList(
  db: Database.Database, vector: Buffer, filter: ExchangeFilter, k: number, hasRepo: boolean,
  exactScanMax = EXACT_SCAN_MAX,
): any[] {
  const scoped = !hasRepo ? 0 : (db.prepare(`
    SELECT COUNT(*) AS n FROM exchanges AS e WHERE ${allowed('e.rowid', filter)}
  `).get(...filter.params) as { n: number }).n;
  if (hasRepo && scoped <= exactScanMax) {
    return db.prepare(loadRanked(`
      SELECT e.rowid AS rid, vec_distance_l2(vec.embedding, ?) AS rank
      FROM exchanges AS e
      JOIN vec_exchanges AS vec ON vec.id = e.id
      WHERE ${allowed('e.rowid', filter)}
      ORDER BY rank, rid
      LIMIT ?
    `, 'h.rank')).all(vector, ...filter.params, k);
  }
  // vec0 refuses `k = ?` plus LIMIT on its own; the join keeps LIMIT away from it.
  return db.prepare(loadRanked(`
    SELECT e.rowid AS rid, vec.distance AS rank
    FROM vec_exchanges AS vec
    JOIN exchanges AS e ON vec.id = e.id
    WHERE vec.embedding MATCH ? AND k = ? AND ${allowed('e.rowid', filter)}
    ORDER BY rank
    LIMIT ?
  `, 'h.rank')).all(vector, hasRepo ? KNN_K_MAX : k, ...filter.params, k);
}
