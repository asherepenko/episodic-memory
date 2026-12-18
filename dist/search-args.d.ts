export interface SearchArgs {
    mode: 'vector' | 'text' | 'both';
    after?: string;
    before?: string;
    project?: string;
    sessionId?: string;
    gitBranch?: string;
    repo?: string;
    limit: number;
    minScore?: number;
    rerank?: boolean;
    allExchanges: boolean;
    queries: string[];
    help: boolean;
    /** set when an argument is invalid; the CLI prints it and exits 2 */
    error?: string;
}
/** Parse `episodic-memory search` arguments. `--` ends options: later words are query terms. */
export declare function parseSearchArgs(args: string[]): SearchArgs;
