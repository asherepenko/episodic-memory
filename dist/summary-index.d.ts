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
/** Why a summary gets no row in the index, or null when it gets one. */
export declare function skipReason(parsed: ParsedSummary): 'pointer' | 'trivial' | null;
/**
 * Conversations whose summary file is new, changed or gone since it was indexed,
 * plus those skipped for want of a main exchange that has since arrived. Uses file
 * times and index lookups, so it never reads all exchange rows. Changes to a row's metadata alone are left to the full pass each sync makes.
 */
export declare function findWaitingSummaries(db: Database.Database): string[];
/** The parts of an index row that indexSummaries would leave. */
export interface PlannedRow {
    timestamp: string;
    /** undefined: the row keeps its stored corrections. */
    corrections?: Correction[] | null;
}
/** What indexSummaries would change for these paths, without writing; null: no row would be left. */
export declare function planSummaryIndex(db: Database.Database, paths: string[]): Map<string, PlannedRow | null>;
/**
 * The only writer of the summary index. Compares every summary file with the
 * index and fixes the difference: new or changed files are indexed, files that
 * became pointers or trivial, or lost their main exchanges, are removed and
 * marked, and files that vanished are deleted. Safe to kill at any point: each
 * path is one transaction. `limit` and `deadlineMs` cap embeddings only.
 */
export declare function indexSummaries(db: Database.Database, opts: {
    /** Only these conversations; default: all, which reads every exchange row. */
    paths?: string[];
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
