import { normalizeRepo } from './search.js';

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
  allExchanges: boolean;
  queries: string[];
  help: boolean;
  /** set when an argument is invalid; the CLI prints it and exits 2 */
  error?: string;
}

/** Parse `episodic-memory search` arguments. `--` ends options: later words are query terms. */
export function parseSearchArgs(args: string[]): SearchArgs {
  const out: SearchArgs = { mode: 'both', limit: 10, allExchanges: false, queries: [], help: false };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--') {
      out.queries.push(...args.slice(i + 1));
      break;
    }
    if (arg === '--help' || arg === '-h') out.help = true;
    else if (arg === '--vector') out.mode = 'vector';
    else if (arg === '--text') out.mode = 'text';
    else if (arg === '--after') out.after = args[++i];
    else if (arg === '--before') out.before = args[++i];
    else if (arg === '--project') out.project = args[++i];
    else if (arg === '--session-id') out.sessionId = args[++i];
    else if (arg === '--git-branch') out.gitBranch = args[++i];
    else if (arg === '--repo') {
      try {
        out.repo = normalizeRepo(args[++i] ?? '');
      } catch (err) {
        out.error = err instanceof Error ? err.message : String(err);
      }
    }
    else if (arg === '--limit') out.limit = parseInt(args[++i]);
    else if (arg === '--min-score') {
      const v = parseFloat(args[++i]);
      if (Number.isFinite(v) && v >= 0 && v <= 1) out.minScore = v;
    }
    else if (arg === '--rerank') out.error = '--rerank was removed in 1.16.0: it ranked no better and was much slower';
    else if (arg === '--all-exchanges') out.allExchanges = true;
    else out.queries.push(arg);
  }
  return out;
}
