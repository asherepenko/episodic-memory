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
/**
 * Summary FTS and vector lists for fusion. `filter` holds the conditions built
 * for the `s` alias. The vector side scores every filtered summary exactly
 * (vec_distance_l2) instead of using vec0's KNN, which picks its k nearest
 * before any WHERE clause applies and so starves narrow filters.
 */
export declare function searchSummaries(db: Database.Database, match: string | null, vector: Buffer | undefined, filter: {
    parts: string[];
    params: unknown[];
}, k: number): SummaryLists;
