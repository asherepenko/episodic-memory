export const STOP_WORDS = new Set([
    'a', 'an', 'and', 'are', 'as', 'at', 'be', 'but', 'by', 'can', 'did', 'do', 'does', 'for', 'from',
    'had', 'has', 'have', 'how', 'i', 'if', 'in', 'into', 'is', 'it', 'its', 'me', 'my', 'of', 'on',
    'or', 'our', 'so', 'that', 'the', 'their', 'then', 'there', 'this', 'to', 'was', 'we', 'were',
    'what', 'when', 'where', 'which', 'who', 'why', 'will', 'with', 'you', 'your',
]);
/** Query words for matching: lower-cased letter/digit/`_` runs, stop words and 1-char tokens dropped, de-duplicated. */
export function queryTokens(query) {
    const tokens = (query.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? [])
        .filter(t => t.length > 1 && !STOP_WORDS.has(t));
    return [...new Set(tokens)];
}
const CONTEXT_BEFORE = 60;
/** A token this long starts the window itself, so the window shows as much of it as fits. */
const LONG_TOKEN = 140;
/**
 * A window of `max` chars around the first query token found, searching the
 * texts in order; with no match, the start of the last text. `...` marks a cut
 * at either end, so the result is at most `max + 6` chars.
 */
export function buildSnippet(texts, query, max = 200) {
    const flat = texts.map(t => t.replace(/\s+/g, ' ').trim());
    const tokens = queryTokens(query);
    for (const text of flat) {
        const lower = text.toLowerCase();
        let at = -1;
        let length = 0;
        for (const token of tokens) {
            const i = lower.indexOf(token);
            if (i !== -1 && (at === -1 || i < at)) {
                at = i;
                length = token.length;
            }
        }
        if (at !== -1)
            return windowAt(text, length > LONG_TOKEN ? at : Math.max(0, at - CONTEXT_BEFORE), max);
    }
    return windowAt(flat[flat.length - 1] ?? '', 0, max);
}
function windowAt(text, start, max) {
    const end = start + max;
    return `${start > 0 ? '...' : ''}${text.slice(start, end)}${end < text.length ? '...' : ''}`;
}
