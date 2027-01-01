import type Database from 'better-sqlite3';

/** One session-summary match, keyed by the exchange it maps to in fusion. */
export interface SummaryHit {
  id: string;
  archivePath: string;
  timestamp: string;
  decisions: string[];
  distance?: number;
}

export interface SummaryLists {
  fts: SummaryHit[];
  vec: SummaryHit[];
}

const SUMMARY_COLUMNS = 's.exchange_id AS id, s.archive_path, s.timestamp, s.decisions';

function hitFromRow(row: any): SummaryHit {
  return {
    id: row.id,
    archivePath: row.archive_path,
    timestamp: row.timestamp,
    decisions: row.decisions ? String(row.decisions).split('\n').filter(Boolean) : [],
    distance: typeof row.distance === 'number' ? row.distance : undefined,
  };
}

/**
 * Summary FTS and vector lists for fusion. `filter` holds the conditions built
 * for the `s` alias. The vector side scores every filtered summary exactly
 * (vec_distance_l2) instead of using vec0's KNN, which picks its k nearest
 * before any WHERE clause applies and so starves narrow filters.
 */
export function searchSummaries(
  db: Database.Database,
  match: string | null,
  vector: Buffer | undefined,
  filter: { parts: string[]; params: unknown[] },
  k: number,
): SummaryLists {
  const conditions = filter.parts.map(part => `AND ${part}`).join(' ');
  const fts = match === null ? [] : db.prepare(`
    SELECT ${SUMMARY_COLUMNS}
    FROM session_summaries_fts AS f
    JOIN session_summaries AS s ON s.id = f.rowid
    WHERE session_summaries_fts MATCH ?
      AND s.exchange_id IS NOT NULL
      ${conditions}
    ORDER BY bm25(session_summaries_fts, 3.0, 1.0, 1.0)
    LIMIT ?
  `).all(match, ...filter.params, k).map(hitFromRow);

  const vec = vector === undefined ? [] : db.prepare(`
    SELECT ${SUMMARY_COLUMNS}, vec_distance_l2(v.embedding, ?) AS distance
    FROM session_summaries AS s
    JOIN vec_session_summaries AS v ON v.id = s.archive_path
    WHERE s.exchange_id IS NOT NULL
      ${conditions}
    ORDER BY distance ASC
    LIMIT ?
  `).all(vector, ...filter.params, k).map(hitFromRow);

  return { fts, vec };
}
