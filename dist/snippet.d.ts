export declare const STOP_WORDS: Set<string>;
/** Query words for matching: lower-cased letter/digit/`_` runs, stop words and 1-char tokens dropped, de-duplicated. */
export declare function queryTokens(query: string): string[];
/**
 * A window of `max` chars around the first query token found, searching the
 * texts in order; with no match, the start of the last text. `...` marks a cut
 * at either end, so the result is at most `max + 6` chars.
 */
export declare function buildSnippet(texts: string[], query: string, max?: number): string;
