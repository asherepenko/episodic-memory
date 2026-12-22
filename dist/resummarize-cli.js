import path from 'path';
import { parseArgs } from 'node:util';
import { createUi, num, plural, tildify } from './cli-ui.js';
import { initDatabase } from './db.js';
import { setConsoleInfoMuted } from './logger.js';
import { getArchiveDir } from './paths.js';
import { resummarize, SyncRunningError } from './resummarize.js';
import { parseSince, UsageError } from './since.js';
import { listArchiveProjects } from './sync/index.js';
import { acquireSyncLock } from './sync-run.js';
const USAGE = 'Usage: episodic-memory index --resummarize --since <time> [--project <name>] [--limit <N>] [--concurrency <N>] [--dry-run]';
const HELP = `
${USAGE}

Write a new summary for conversations whose summary has no corrections data,
for example because an older version wrote it. Works from the archive (Codex
conversations: from the saved Codex session when it still exists); running
sessions are not touched. Summaries already checked for corrections are
left alone. The old summary stays if the new one fails or is worse.

  --since <time>      Required. Conversations that ended at or after this time,
                      e.g. 2026-01-01T00:00:00Z.
  --project <name>    Only this archive project directory (exact name).
  --limit <N>         Redo at most N conversations, newest first.
  --concurrency <N>   Parallel summaries, 1-16 (default 2). Short form: -c.
  --dry-run           Count conversations and estimate model calls; change nothing.

Each conversation costs one model call, or one per 8 exchanges plus one when it
is longer than 15 exchanges. Run --dry-run first. A large run can take hours,
and sync is skipped until it ends: use --limit to go in steps. A real run refuses
while a sync runs, and ignores EPISODIC_MEMORY_SKIP_SUMMARIES.
`;
const SHOWN = 5;
function positiveInt(flag, value, max = Number.MAX_SAFE_INTEGER) {
    if (value === undefined)
        return undefined;
    const n = Number(value);
    if (!/^\d+$/.test(value) || n < 1 || n > max)
        throw new UsageError(`invalid ${flag} "${value}"`);
    return n;
}
/** Archive project names start with a dash, which parseArgs only accepts as `--project=-name`. */
function joinProject(argv) {
    const i = argv.indexOf('--project');
    const value = argv[i + 1];
    if (i === -1 || value === undefined || value.startsWith('--'))
        return argv;
    return [...argv.slice(0, i), `--project=${value}`, ...argv.slice(i + 2)];
}
function parse(argv) {
    let v;
    try {
        v = parseArgs({
            args: joinProject(argv),
            strict: true,
            allowPositionals: false,
            options: {
                resummarize: { type: 'boolean' },
                since: { type: 'string' },
                project: { type: 'string' },
                limit: { type: 'string' },
                concurrency: { type: 'string', short: 'c' },
                'dry-run': { type: 'boolean' },
                help: { type: 'boolean', short: 'h' },
            },
        }).values;
    }
    catch (err) {
        throw new UsageError(err instanceof Error ? err.message : String(err));
    }
    if (v.help)
        return 'help';
    if (v.since === undefined)
        throw new UsageError('--since is required');
    if (v.project !== undefined && !listArchiveProjects(getArchiveDir()).includes(v.project)) {
        throw new UsageError(`no archived project named "${v.project}"`);
    }
    return {
        since: parseSince(v.since),
        project: v.project,
        limit: positiveInt('--limit', v.limit),
        concurrency: positiveInt('--concurrency', v.concurrency, 16),
        dryRun: v['dry-run'] === true,
    };
}
const succeeded = (r) => r.failed.length === 0 && !r.stopped && !r.noneUsable;
function printReport(ui, startedAt, r) {
    if (r.dryRun) {
        ui.heading('Resummarize (dry run)');
        ui.row('info', 'Would redo', plural(r.selected, 'conversation'));
        ui.row('info', 'Model calls', `about ${num(r.calls)}`);
        ui.row('info', 'Text to read', `about ${num(Math.round(r.chars / 4000))}k tokens; long conversations bill more`);
        if (r.reindexed > 0)
            ui.row('info', 'Re-read, no call', plural(r.reindexed, 'conversation'));
        if (r.remaining > 0)
            ui.row('info', 'Over the limit', plural(r.remaining, 'conversation'));
        return;
    }
    const list = (items) => {
        for (const i of items.slice(0, SHOWN))
            ui.sub(`${path.basename(i.file)}: ${i.why.split('\n')[0]}`);
        if (items.length > SHOWN)
            ui.sub(`…and ${num(items.length - SHOWN)} more`);
    };
    ui.heading('Resummarize');
    ui.row(r.redone > 0 ? 'new' : 'ok', 'Redone', plural(r.redone, 'conversation'));
    if (r.reindexed > 0)
        ui.row('new', 'Re-read, no call', plural(r.reindexed, 'conversation'));
    if (r.kept.length > 0) {
        ui.row('info', 'Kept old', plural(r.kept.length, 'conversation'));
        list(r.kept.map(k => ({ file: k.file, why: k.reason })));
    }
    if (r.failed.length > 0) {
        ui.row('fail', 'Failed', plural(r.failed.length, 'conversation'));
        list(r.failed.map(f => ({ file: f.file, why: f.error })));
    }
    if (r.stopped)
        ui.row('warn', 'Stopped', 'ten unusable replies in a row; check the model or your credit');
    else if (r.noneUsable)
        ui.row('warn', 'No usable reply', 'check the model or your credit');
    if (r.remaining > 0)
        ui.row('info', 'Not attempted', plural(r.remaining, 'conversation'));
    ui.done(startedAt, [plural(r.redone, 'conversation') + ' redone'], { ok: succeeded(r) });
}
/** `episodic-memory index --resummarize`. Returns the exit code. */
export async function resummarizeCommand(args) {
    let options;
    try {
        options = parse(args);
    }
    catch (err) {
        if (!(err instanceof UsageError))
            throw err;
        console.error(`episodic-memory index --resummarize: ${err.message}\n${USAGE}`);
        return 2;
    }
    if (options === 'help') {
        console.log(HELP);
        return 0;
    }
    const ui = createUi();
    const startedAt = Date.now();
    const archiveDir = getArchiveDir();
    ui.line(ui.paint('dim', `Archive: ${tildify(archiveDir)}`));
    if (process.stderr.isTTY)
        setConsoleInfoMuted(true);
    const db = initDatabase();
    try {
        const report = await ui.task(options.dryRun ? 'counting...' : 'writing summaries...', progress => resummarize({ ...options, archiveDir, db, acquireLock: acquireSyncLock, onProgress: (done, total) => progress.update(done, total) }));
        printReport(ui, startedAt, report);
        return succeeded(report) ? 0 : 1;
    }
    catch (err) {
        if (!(err instanceof SyncRunningError))
            throw err;
        console.error(`episodic-memory index --resummarize: ${err.message}`);
        return 1;
    }
    finally {
        db.close();
        setConsoleInfoMuted(false);
    }
}
