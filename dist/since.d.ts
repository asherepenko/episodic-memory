/** A bad command line: the caller prints the message and usage, then exits 2. */
export declare class UsageError extends Error {
}
/** Parse a `--since` value to ISO 8601 UTC with milliseconds, the form stored in the index. */
export declare function parseSince(value: string): string;
