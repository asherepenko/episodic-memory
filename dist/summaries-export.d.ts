import type Database from 'better-sqlite3';
export interface Query {
    since?: string;
    afterSeq?: number;
    repo?: string;
}
export declare function exportSummaries(q: Query): string;
/** `afterRows` runs between the two reads; tests use it to write from another connection. */
export declare function readSummaries(db: Database.Database, q: Query, hooks?: {
    afterRows?: () => void;
}): string;
