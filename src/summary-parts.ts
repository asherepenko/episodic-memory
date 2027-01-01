import fs from 'fs';
import { createHash } from 'crypto';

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

export function openSummaryParts(archivePath: string): SummaryParts {
  const file = archivePath.replace(/\.jsonl$/, '-summary.parts.json');
  let saved: Record<string, string> = {};
  try {
    saved = JSON.parse(fs.readFileSync(file, 'utf-8'));
  } catch {
    // none yet, or unreadable: start over
  }
  // Parts this run did not ask for are dropped on the next write: the last part
  // of a growing chat gets new text, and so a new key, every time.
  const used: Record<string, string> = {};
  const keyOf = (prompt: string) => createHash('sha256').update(prompt).digest('hex').slice(0, 32);

  return {
    get(prompt) {
      const key = keyOf(prompt);
      if (typeof saved[key] !== 'string') return undefined;
      return (used[key] = saved[key]);
    },
    set(prompt, summary) {
      used[keyOf(prompt)] = summary;
      try {
        fs.writeFileSync(`${file}.tmp`, JSON.stringify(used), 'utf-8');
        fs.renameSync(`${file}.tmp`, file);
      } catch {
        // not saved: the next run asks Claude for it again
      }
    },
  };
}
