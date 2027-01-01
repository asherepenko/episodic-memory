import type Database from 'better-sqlite3';
/** Conditions on the `e` alias, and their bound parameters in the same order. */
export interface ExchangeFilter {
    parts: string[];
    params: unknown[];
}
export declare const EXCHANGE_COLUMNS = "\n        e.id,\n        e.project,\n        e.timestamp,\n        e.user_message,\n        e.assistant_message,\n        e.archive_path,\n        e.line_start,\n        e.line_end,\n        e.parent_uuid,\n        e.is_sidechain,\n        e.harness,\n        e.session_id,\n        e.cwd,\n        e.git_branch,\n        e.claude_version,\n        e.agent_version,\n        e.model,\n        e.model_provider,\n        e.thinking_level,\n        e.thinking_disabled,\n        e.thinking_triggers";
/** Lexical list: BM25 over the FTS5 index, user side weighted double. */
export declare function exchangeTextList(db: Database.Database, match: string, filter: ExchangeFilter, limit: number): any[];
/**
 * Nearest exchanges to `vector`. A repo filter scores every matching exchange
 * exactly, up to `exactScanMax`; otherwise vec0's KNN picks candidates first.
 */
export declare function exchangeVectorList(db: Database.Database, vector: Buffer, filter: ExchangeFilter, k: number, hasRepo: boolean, exactScanMax?: number): any[];
