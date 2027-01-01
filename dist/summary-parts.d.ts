/**
 * Finished part summaries of one long conversation, kept beside it in
 * `<session>-summary.parts.json`. An open chat is summarized again each time
 * it grows; only the parts whose text changed need another call to Claude.
 * Derived content: deleting the file only costs those calls again.
 */
export interface SummaryParts {
    get(prompt: string): string | undefined;
    set(prompt: string, summary: string): void;
}
export declare function openSummaryParts(archivePath: string): SummaryParts;
