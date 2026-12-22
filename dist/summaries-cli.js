import { parseArgs } from 'node:util';
import { normalizeRepo } from './search.js';
import { parseSince, UsageError } from './since.js';
import { exportSummaries } from './summaries-export.js';
const USAGE = 'Usage: episodic-memory summaries (--since <RFC3339> | --after-seq <N>) [--repo <abs-path>] --json';
const HELP = `
${USAGE}

Export session summaries as versioned JSON for other tools.
The format is documented in docs/export-contract.md.

  --since <time>    Bootstrap: sessions that ended at or after this time,
                    e.g. 2026-01-01T00:00:00Z or 2026-01-01T02:00:00+02:00.
  --after-seq <N>   Incremental: rows written after change counter N.
                    Pass the max_seq of your previous run.
  --repo <path>     Only sessions in this repo or its __worktrees checkouts.
  --json            Required. Print one JSON document on stdout.
`;
function parseQuery(argv) {
    let parsed;
    try {
        parsed = parseArgs({
            args: argv,
            strict: true,
            allowPositionals: false,
            options: {
                since: { type: 'string' },
                'after-seq': { type: 'string' },
                repo: { type: 'string', multiple: true },
                json: { type: 'boolean' },
                help: { type: 'boolean', short: 'h' },
            },
        });
    }
    catch (err) {
        throw new UsageError(err instanceof Error ? err.message : String(err));
    }
    const v = parsed.values;
    if (v.help)
        return 'help';
    if (!v.json)
        throw new UsageError('--json is required');
    if ((v.since === undefined) === (v['after-seq'] === undefined)) {
        throw new UsageError('pass exactly one of --since or --after-seq');
    }
    const q = {};
    if (v.since !== undefined)
        q.since = parseSince(v.since);
    if (v['after-seq'] !== undefined) {
        const raw = v['after-seq'];
        const n = Number(raw);
        if (!/^\d+$/.test(raw) || !Number.isSafeInteger(n))
            throw new UsageError(`invalid --after-seq "${raw}"`);
        q.afterSeq = n;
    }
    if (v.repo !== undefined) {
        if (v.repo.length !== 1)
            throw new UsageError('--repo may be given once');
        let repo;
        try {
            repo = normalizeRepo(v.repo[0]);
        }
        catch (err) {
            throw new UsageError(err instanceof Error ? err.message : String(err));
        }
        if (!repo)
            throw new UsageError('--repo / would match everything; leave --repo out');
        q.repo = repo;
    }
    return q;
}
function main() {
    let q;
    try {
        q = parseQuery(process.argv.slice(2));
    }
    catch (err) {
        if (!(err instanceof UsageError))
            throw err;
        process.stderr.write(`episodic-memory summaries: ${err.message}\n${USAGE}\n`);
        process.exit(2);
    }
    if (q === 'help') {
        console.log(HELP);
        return;
    }
    process.stdout.write(exportSummaries(q) + '\n');
}
try {
    main();
}
catch (error) {
    console.error('Error exporting summaries:', error);
    process.exit(1);
}
