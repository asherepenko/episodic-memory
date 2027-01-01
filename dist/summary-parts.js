import fs from 'fs';
import { createHash } from 'crypto';
export function openSummaryParts(archivePath) {
    const file = archivePath.replace(/\.jsonl$/, '-summary.parts.json');
    let saved = {};
    try {
        saved = JSON.parse(fs.readFileSync(file, 'utf-8'));
    }
    catch {
        // none yet, or unreadable: start over
    }
    // Parts this run did not ask for are dropped on the next write: the last part
    // of a growing chat gets new text, and so a new key, every time.
    const used = {};
    const keyOf = (prompt) => createHash('sha256').update(prompt).digest('hex').slice(0, 32);
    return {
        get(prompt) {
            const key = keyOf(prompt);
            if (typeof saved[key] !== 'string')
                return undefined;
            return (used[key] = saved[key]);
        },
        set(prompt, summary) {
            used[keyOf(prompt)] = summary;
            try {
                fs.writeFileSync(`${file}.tmp`, JSON.stringify(used), 'utf-8');
                fs.renameSync(`${file}.tmp`, file);
            }
            catch {
                // not saved: the next run asks Claude for it again
            }
        },
    };
}
