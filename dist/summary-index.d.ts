import type Database from 'better-sqlite3';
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
export declare function parseSummary(raw: string): ParsedSummary;
export interface IndexSummariesResult {
    indexed: number;
    skipped: Record<string, number>;
    deleted: number;
    embedFailed: number;
    remaining: number;
}
export declare function summaryPathFor(archivePath: string): string;
/**
 * The only writer of the summary index. Compares every summary file with the
 * index and fixes the difference: new or changed files are indexed, files that
 * became pointers or trivial, or lost their main exchanges, are removed and
 * marked, and files that vanished are deleted. Safe to kill at any point: each
 * path is one transaction. `limit` and `deadlineMs` cap embeddings only.
 */
export declare function indexSummaries(db: Database.Database, opts: {
    limit?: number;
    deadlineMs?: number;
    /** paths written per transaction; the sync phase uses 1, the CLI 50 */
    batchSize?: number;
    onProgress?: (p: {
        indexed: number;
        total: number;
        remaining: number;
    }) => void;
}): Promise<IndexSummariesResult>;
export declare function formatSummaryIndexLine(r: IndexSummariesResult): string;
