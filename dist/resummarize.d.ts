import type Database from 'better-sqlite3';
import type { ConversationExchange } from './types.js';
export interface ResummarizeOptions {
    /** ISO 8601 UTC; conversations that ended at or after this time. */
    since: string;
    /** Limit to one top-level archive project directory (exact name). */
    project?: string;
    /** Redo at most this many, newest first. */
    limit?: number;
    dryRun: boolean;
    concurrency?: number;
    archiveDir: string;
    db: Database.Database;
    /** Single-instance sync lock; a real run refuses while a sync holds it. */
    acquireLock: () => {
        ok: true;
    } | {
        ok: false;
        holder: string;
    };
    summarize?: (exchanges: ConversationExchange[]) => Promise<string>;
    onProgress?: (done: number, total: number) => void;
}
export interface ResummarizeReport {
    dryRun: boolean;
    selected: number;
    /** Estimated model calls and conversation characters for the selected rows. */
    calls: number;
    chars: number;
    redone: number;
    /** Summary file already has corrections and only the index row lacks them; re-read without a model call. */
    reindexed: number;
    /** The new summary was not better, so the old one stays. */
    kept: Array<{
        file: string;
        reason: string;
    }>;
    failed: Array<{
        file: string;
        error: string;
    }>;
    /** Matching rows not attempted: over the limit, or left when the run stopped. */
    remaining: number;
    /** Too many unusable replies in a row (outage, no credit), so the run gave up. */
    stopped: boolean;
    /** The model was called and no reply had a readable corrections block. */
    noneUsable: boolean;
}
/** Expected refusal; the CLI prints the message without a stack trace. */
export declare class SyncRunningError extends Error {
}
/**
 * Write new summaries for conversations whose summary has no corrections data.
 * Skips dedup: a "Same session as" pointer would drop the row and its decisions.
 * Never marks a conversation failed: it already has a summary.
 */
export declare function resummarize(options: ResummarizeOptions): Promise<ResummarizeReport>;
