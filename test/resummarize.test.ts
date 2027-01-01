import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import type Database from 'better-sqlite3';
import { initDatabase } from '../src/db.js';
import { indexSummaries } from '../src/summary-index.js';
import { readSummaries } from '../src/summaries-export.js';
import { openConversationSyncStateStore } from '../src/sync/index.js';
import { resummarize, type ResummarizeOptions } from '../src/resummarize.js';
import { estimateSummaryCalls, extractSummary } from '../src/summarizer.js';
import { suppressConsole } from './test-utils.js';

vi.mock('../src/embeddings.js', async importOriginal => ({
  ...(await importOriginal<typeof import('../src/embeddings.js')>()),
  generatePassageEmbedding: async () => new Array<number>(384).fill(0.05),
}));

const OLD = '<changes>old change</changes>\n<decisions>\nDecided old over new because reasons\n</decisions>';
const NEW = '<changes>new change</changes>\n<decisions>\nDecided new over old because better\n</decisions>\n<corrections>\nran all tests :: "only affected ones" :: ran affected tests\n</corrections>';
const CHECKED_CLEAN = OLD + '\n<corrections></corrections>';
const free = () => ({ ok: true as const });
const held = () => ({ ok: false as const, holder: 'pid 1' });

describe('resummarize', () => {
  let dir: string;
  let archiveDir: string;
  let db: Database.Database;
  let restoreConsole: () => void;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'em-resummarize-'));
    archiveDir = join(dir, 'archive');
    process.env.TEST_DB_PATH = join(dir, 'test.db');
    process.env.TEST_ARCHIVE_DIR = archiveDir;
    process.env.EPISODIC_MEMORY_CONFIG_DIR = join(dir, 'config');
    mkdirSync(archiveDir, { recursive: true });
    restoreConsole = suppressConsole();
    db = initDatabase();
  });

  afterEach(() => {
    restoreConsole();
    db.close();
    delete process.env.TEST_DB_PATH;
    delete process.env.TEST_ARCHIVE_DIR;
    delete process.env.EPISODIC_MEMORY_CONFIG_DIR;
    delete process.env.CONVERSATION_SEARCH_EXCLUDE_PROJECTS;
    rmSync(dir, { recursive: true, force: true });
  });

  /** An archived, indexed, finished conversation. */
  function add(name: string, opts: { project?: string; at?: string; summary?: string; question?: string } = {}): string {
    const { project = 'alpha', at = '2026-12-10T12:00:00.000Z', summary = OLD, question = `question ${name} ${'q'.repeat(600)}` } = opts;
    mkdirSync(join(archiveDir, project), { recursive: true });
    const file = join(archiveDir, project, `${name}.jsonl`);
    writeFileSync(file, [
      { type: 'user', uuid: `u-${name}`, parentUuid: null, timestamp: at, sessionId: name, isSidechain: false, message: { role: 'user', content: question } },
      { type: 'assistant', uuid: `a-${name}`, parentUuid: `u-${name}`, timestamp: at, sessionId: name, isSidechain: false, message: { role: 'assistant', content: `answer ${name}` } },
    ].map(l => JSON.stringify(l)).join('\n') + '\n');
    writeFileSync(summaryOf(file), summary);
    openConversationSyncStateStore().save(file, { kind: 'complete', lastUpdated: at });
    db.prepare(`INSERT INTO exchanges (id, project, timestamp, user_message, assistant_message, archive_path, line_start, line_end, session_id, is_sidechain)
      VALUES (?, ?, ?, ?, ?, ?, 1, 2, ?, 0)`).run(`e-${name}`, project, at, question, `answer ${name}`, file, name);
    return file;
  }

  const summaryOf = (file: string) => file.replace(/\.jsonl$/, '-summary.txt');
  const exported = (q: { since?: string; afterSeq?: number }) => JSON.parse(readSummaries(db, q));
  const maxSeq = () => exported({ since: '2000-01-01T00:00:00.000Z' }).max_seq as number;
  const stateOf = (file: string) => openConversationSyncStateStore().load(file).kind;

  function run(over: Partial<ResummarizeOptions> = {}) {
    return resummarize({ since: '2026-12-01T00:00:00.000Z', dryRun: false, archiveDir, db, acquireLock: free, summarize: async () => NEW, ...over });
  }

  it('redoes a null row and exports it again under a higher seq', async () => {
    const file = add('one');
    await indexSummaries(db, {});
    const before = maxSeq();

    const report = await run();

    expect(report).toMatchObject({ selected: 1, redone: 1, kept: [], failed: [] });
    const { sessions } = exported({ afterSeq: before });
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({
      path: file,
      decisions: ['Decided new over old because better'],
      corrections: [{ action: 'ran all tests', correction: '"only affected ones"', fix: 'ran affected tests' }],
    });
    expect(stateOf(file)).toBe('complete');
  });

  it('leaves checked-clean, older and other-project rows alone', async () => {
    add('clean', { summary: CHECKED_CLEAN });
    add('older', { at: '2026-11-30T23:59:59.000Z' });
    add('other', { project: 'beta' });
    const pick = add('pick');
    await indexSummaries(db, {});
    const seen: string[] = [];

    const report = await run({ project: 'alpha', summarize: async ex => { seen.push(ex[0].archivePath); return NEW; } });

    expect(seen).toEqual([pick]);
    expect(report.selected).toBe(1);
  });

  it('never sends excluded, marked or missing conversations to the model', async () => {
    add('secret', { project: 'private' });
    add('marked', { question: '<INSTRUCTIONS-TO-EPISODIC-MEMORY>DO NOT INDEX THIS CHAT</INSTRUCTIONS-TO-EPISODIC-MEMORY>' });
    const gone = add('gone');
    await indexSummaries(db, {});
    rmSync(gone);
    process.env.CONVERSATION_SEARCH_EXCLUDE_PROJECTS = 'private';
    const summarize = vi.fn(async () => NEW);

    expect((await run({ summarize })).selected).toBe(0);
    expect(summarize).not.toHaveBeenCalled();
  });

  it('does not write through a directory linked out of the archive', async () => {
    const outside = join(dir, 'outside');
    mkdirSync(outside);
    symlinkSync(outside, join(archiveDir, 'linked'));
    const file = add('linked-one', { project: 'linked' });
    await indexSummaries(db, {});

    expect((await run()).selected).toBe(0);
    expect(readFileSync(summaryOf(file), 'utf-8')).toBe(OLD);
  });

  it('dry run counts, takes no lock, calls no model and writes nothing', async () => {
    const file = add('one');
    await indexSummaries(db, {});
    const before = maxSeq();
    const summarize = vi.fn(async () => NEW);

    const report = await run({ dryRun: true, summarize, acquireLock: held });

    expect(report).toMatchObject({ dryRun: true, selected: 1, calls: 1, redone: 0 });
    expect(report.chars).toBe('question one '.length + 600 + 'answer one'.length);
    expect(summarize).not.toHaveBeenCalled();
    expect(readFileSync(summaryOf(file), 'utf-8')).toBe(OLD);
    expect(maxSeq()).toBe(before);
  });

  it('refuses while a sync holds the lock', async () => {
    add('one');
    await indexSummaries(db, {});
    const summarize = vi.fn(async () => NEW);
    await expect(run({ acquireLock: held, summarize })).rejects.toThrow(/sync is running \(pid 1\)/);
    expect(summarize).not.toHaveBeenCalled();
  });

  it('limit takes the newest rows and reports the rest', async () => {
    add('a', { at: '2026-12-05T00:00:00.000Z' });
    const newest = add('b', { at: '2026-12-09T00:00:00.000Z' });
    await indexSummaries(db, {});
    const seen: string[] = [];

    const report = await run({ limit: 1, summarize: async ex => { seen.push(ex[0].archivePath); return NEW; } });

    expect(seen).toEqual([newest]);
    expect(report).toMatchObject({ selected: 1, remaining: 1 });
  });

  it.each([
    ['no corrections block', OLD],
    ['trivial', 'Trivial conversation with minimal content.'],
    ['prose in place of structured decisions', 'Did things. <corrections></corrections>'],
    ['empty', ''],
    ['no decisions where the old one had some', '<changes>new change</changes><decisions></decisions><corrections></corrections>'],
  ])('keeps the old summary when the new one is worse: %s', async (_name, bad) => {
    const file = add('one');
    await indexSummaries(db, {});
    const before = maxSeq();

    const report = await run({ summarize: async () => bad });

    expect(report.redone).toBe(0);
    expect(report.kept).toHaveLength(1);
    expect(readFileSync(summaryOf(file), 'utf-8')).toBe(OLD);
    expect(exported({ afterSeq: before }).sessions).toEqual([]);
  });

  it.each([
    ['only an empty block', '<corrections></corrections>'],
    ['every tag empty', '<changes></changes><decisions></decisions><corrections></corrections>'],
    ['trivial with a block', 'Trivial conversation.\n<corrections></corrections>'],
    ['pointer with a block', 'Same session as x.\n<corrections></corrections>'],
  ])('never replaces an old prose summary with one the index drops: %s', async (_name, bad) => {
    const file = add('one', { summary: 'Renamed fetchPage to loadPage.' });
    await indexSummaries(db, {});

    const report = await run({ summarize: async () => bad });

    expect(report).toMatchObject({ redone: 0, failed: [] });
    expect(report.kept).toHaveLength(1);
    expect(readFileSync(summaryOf(file), 'utf-8')).toBe('Renamed fetchPage to loadPage.');
    expect(exported({ since: '2026-12-01T00:00:00.000Z' }).sessions).toHaveLength(1);
  });

  it('stops when ten replies in a row are unusable text, such as an outage message', async () => {
    for (let i = 0; i < 25; i++) add(`s${i}`);
    await indexSummaries(db, {});
    const summarize = vi.fn(async () => 'Service unavailable, try later');

    const report = await run({ summarize });

    expect(summarize).toHaveBeenCalledTimes(10);
    expect(report).toMatchObject({ redone: 0, stopped: true, remaining: 15 });
  });

  it('flags a small run in which no reply was usable', async () => {
    add('one');
    await indexSummaries(db, {});
    expect(await run({ summarize: async () => 'Service unavailable' })).toMatchObject({ noneUsable: true });
    expect(await run()).toMatchObject({ redone: 1, noneUsable: false });
  });

  it('flags ten unusable replies even when nothing is left to skip', async () => {
    for (let i = 0; i < 10; i++) add(`s${i}`);
    await indexSummaries(db, {});
    expect(await run({ summarize: async () => 'Service unavailable' })).toMatchObject({ stopped: true, remaining: 0 });
  });

  it('keeps a trivial conversation without calling the model', async () => {
    add('one', { question: '/clear' });
    await indexSummaries(db, {});
    const summarize = vi.fn(async () => NEW);

    expect((await run({ summarize })).kept).toHaveLength(1);
    expect(summarize).not.toHaveBeenCalled();
  });

  it('reports a row the index could not store as failed, not redone', async () => {
    const file = add('one');
    await indexSummaries(db, {});
    db.exec("CREATE TRIGGER no_insert BEFORE INSERT ON session_summaries BEGIN SELECT RAISE(ABORT, 'disk full'); END");

    const report = await run();

    expect(report.redone).toBe(0);
    expect(report.failed).toMatchObject([{ file }]);
  });

  it('reports a summary it cannot write and still redoes the others', async () => {
    const bad = add('bad', { at: '2026-12-09T00:00:00.000Z' });
    add('good');
    await indexSummaries(db, {});
    mkdirSync(`${summaryOf(bad)}.tmp.${process.pid}`);

    const report = await run();

    expect(report.redone).toBe(1);
    expect(report.failed).toMatchObject([{ file: bad }]);
    expect(readdirSync(join(archiveDir, 'alpha')).filter(f => f.includes('.tmp'))).toEqual([]);
  });

  it('does not pay again for a summary that is written but not indexed yet', async () => {
    const file = add('one');
    await indexSummaries(db, {});
    writeFileSync(summaryOf(file), NEW);
    utimesSync(summaryOf(file), new Date('2026-12-30'), new Date('2026-12-30'));
    const summarize = vi.fn(async () => NEW);

    expect((await run({ summarize })).selected).toBe(0);
    expect(summarize).not.toHaveBeenCalled();
  });

  it('re-reads a good summary that an older version indexed without its corrections', async () => {
    const file = add('one', { summary: NEW });
    await indexSummaries(db, {});
    db.prepare('UPDATE session_summaries SET corrections = NULL, change_seq = NULL').run();
    const before = maxSeq();
    const summarize = vi.fn(async () => NEW);

    expect(await run({ dryRun: true })).toMatchObject({ selected: 0, reindexed: 1 });
    expect(maxSeq()).toBe(before);
    expect(await run({ summarize })).toMatchObject({ selected: 0, reindexed: 1, failed: [] });
    expect(summarize).not.toHaveBeenCalled();
    expect(exported({ afterSeq: before }).sessions).toMatchObject([{ path: file, corrections: [{ action: 'ran all tests' }] }]);
  });

  it('marks a stale conversation complete, so sync does not summarize it again', async () => {
    const file = add('one');
    openConversationSyncStateStore().save(file, { kind: 'stale', lastUpdated: '2026-12-10T12:00:00.000Z' });
    await run();
    expect(stateOf(file)).toBe('complete');
  });

  it('selects a conversation whose summary was still waiting to be indexed', async () => {
    add('one');
    expect(await run()).toMatchObject({ selected: 1, redone: 1 });
  });

  it('dry run counts summaries still waiting for the index exactly as a real run does, writing nothing', async () => {
    add('indexed', { at: '2026-12-05T00:00:00.000Z' });
    const changed = add('changed', { at: '2026-12-06T00:00:00.000Z' });
    const vanished = add('vanished', { at: '2026-12-07T00:00:00.000Z' });
    await indexSummaries(db, {});
    writeFileSync(summaryOf(changed), CHECKED_CLEAN);
    utimesSync(summaryOf(changed), new Date('2026-12-30'), new Date('2026-12-30'));
    rmSync(summaryOf(vanished));
    add('waiting', { at: '2026-12-09T00:00:00.000Z' });
    add('waiting-clean', { summary: CHECKED_CLEAN });
    add('waiting-old', { at: '2026-11-01T00:00:00.000Z' });
    add('waiting-other', { project: 'beta' });
    const rows = () => db.prepare('SELECT archive_path, corrections, change_seq FROM session_summaries ORDER BY 1').all();
    const before = rows();

    const dry = await run({ dryRun: true, project: 'alpha', limit: 1 });

    expect(rows()).toEqual(before);
    expect(dry).toMatchObject({ selected: 1, remaining: 1, calls: 1 });
    const seen: string[] = [];
    const live = await run({ project: 'alpha', limit: 1, summarize: async ex => { seen.push(ex[0].sessionId!); return NEW; } });
    expect(seen).toEqual(['waiting']);
    const { selected, remaining, calls, chars } = dry;
    expect(live).toMatchObject({ selected, remaining, calls, chars });
  });

  it.each([
    ['purged, as backfill leaves it', 'DELETE FROM exchanges'],
    ['only from side chains', 'UPDATE exchanges SET is_sidechain = 1'],
  ])('does not pay for a conversation whose exchanges are %s', async (_name, sql) => {
    add('one');
    await indexSummaries(db, {});
    db.exec(sql);
    const summarize = vi.fn(async () => NEW);

    expect(await run({ dryRun: true })).toMatchObject({ selected: 0, calls: 0 });
    expect(await run({ summarize })).toMatchObject({ selected: 0, failed: [] });
    expect(summarize).not.toHaveBeenCalled();
  });

  it('selects a conversation skipped earlier for having no main exchange, once it has one', async () => {
    // File times say nothing about when exchanges arrive, so both predate the cutoff.
    const file = add('one');
    utimesSync(summaryOf(file), new Date('2026-11-01T00:00:00Z'), new Date('2026-11-01T00:00:00Z'));
    utimesSync(file, new Date('2026-11-01T00:00:00Z'), new Date('2026-11-01T00:00:00Z'));
    db.exec('UPDATE exchanges SET is_sidechain = 1');
    await indexSummaries(db, {});
    db.exec('UPDATE exchanges SET is_sidechain = 0');

    expect(await run({ dryRun: true })).toMatchObject({ selected: 1 });
    expect(await run()).toMatchObject({ selected: 1, redone: 1 });
  });

  it('never scans the whole exchanges table, which takes minutes on a large index', async () => {
    add('one');
    add('two', { summary: CHECKED_CLEAN });
    const prepare = vi.spyOn(db, 'prepare');
    await run({ dryRun: true });
    await run();
    const queries = [...new Set(prepare.mock.calls.map(([sql]) => sql).filter(sql => /^\s*SELECT/i.test(sql) && /\bexchanges\b/.test(sql)))];
    prepare.mockRestore();
    expect(queries.length).toBeGreaterThan(0);
    for (const sql of queries) {
      const args = Array.from({ length: (sql.match(/\?/g) ?? []).length }, () => 'x');
      const plan = (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...args) as Array<{ detail: string }>).map(r => r.detail);
      for (const step of plan) if (/SCAN/.test(step)) expect(step).toContain('COVERING INDEX');
    }
  });

  it('re-reads through a linked summary without touching its target, and survives one it cannot write', async () => {
    const linked = add('linked', { summary: NEW });
    const blocked = add('blocked', { summary: NEW });
    const outside = join(dir, 'outside.txt');
    writeFileSync(outside, NEW);
    utimesSync(outside, new Date('2026-01-01'), new Date('2026-01-01'));
    rmSync(summaryOf(linked));
    symlinkSync(outside, summaryOf(linked));
    mkdirSync(`${summaryOf(blocked)}.tmp.${process.pid}`);
    await indexSummaries(db, {});
    db.prepare('UPDATE session_summaries SET corrections = NULL').run();

    const report = await run();

    expect(report).toMatchObject({ reindexed: 1, failed: [{ file: blocked }] });
    expect(statSync(outside).mtimeMs).toBe(new Date('2026-01-01').getTime());
  });

  it('does not pay again when the written summary still cannot be indexed', async () => {
    const file = add('one');
    await indexSummaries(db, {});
    writeFileSync(summaryOf(file), NEW);
    utimesSync(summaryOf(file), new Date('2026-12-30'), new Date('2026-12-30'));
    db.exec("CREATE TRIGGER no_insert BEFORE INSERT ON session_summaries BEGIN SELECT RAISE(ABORT, 'disk full'); END");
    const summarize = vi.fn(async () => NEW);

    await run({ summarize });
    expect(summarize).not.toHaveBeenCalled();
  });

  it('honours an exclusion reached through a link to the project or the archive', async () => {
    mkdirSync(join(archiveDir, 'private'));
    symlinkSync(join(archiveDir, 'private'), join(archiveDir, 'nickname'));
    add('via-project-link', { project: 'nickname' });
    symlinkSync(archiveDir, join(dir, 'alias'));
    const real = archiveDir;
    archiveDir = join(dir, 'alias');
    add('via-root-link', { project: 'private' });
    archiveDir = real;
    await indexSummaries(db, {});
    process.env.CONVERSATION_SEARCH_EXCLUDE_PROJECTS = 'private';
    const summarize = vi.fn(async () => NEW);

    expect((await run({ summarize })).selected).toBe(0);
    expect(summarize).not.toHaveBeenCalled();
  });

  it('a failed call keeps the old summary and does not poison the conversation', async () => {
    const bad = add('bad', { at: '2026-12-09T00:00:00.000Z' });
    const good = add('good');
    await indexSummaries(db, {});

    const report = await run({
      summarize: async ex => { if (ex[0].archivePath === bad) throw new Error('rate limited'); return NEW; },
    });

    expect(report.redone).toBe(1);
    expect(report.failed).toEqual([{ file: bad, error: 'rate limited' }]);
    expect(readFileSync(summaryOf(bad), 'utf-8')).toBe(OLD);
    expect(readFileSync(summaryOf(good), 'utf-8')).toBe(NEW);
    expect(stateOf(bad)).toBe('complete');
  });

  it('stops after a batch in which every call failed', async () => {
    for (let i = 0; i < 25; i++) add(`s${i}`);
    await indexSummaries(db, {});
    const summarize = vi.fn(async () => { throw new Error('no credit'); });

    const report = await run({ summarize });

    expect(summarize).toHaveBeenCalledTimes(10);
    expect(report).toMatchObject({ redone: 0, stopped: true, remaining: 15 });
  });

  it('keeps near-identical redone summaries as rows, not pointers', async () => {
    add('one');
    add('two');
    await indexSummaries(db, {});
    expect((await run()).redone).toBe(2);
    expect(exported({ since: '2026-12-01T00:00:00.000Z' }).sessions).toHaveLength(2);
    expect(readdirSync(join(archiveDir, 'alpha')).filter(f => f.includes('.tmp'))).toEqual([]);
  });
});

describe('estimateSummaryCalls', () => {
  it('counts one call up to 15 exchanges, then one per 8 plus a synthesis', () => {
    expect([1, 15, 16, 17, 473].map(estimateSummaryCalls)).toEqual([1, 1, 3, 4, 61]);
  });
});

describe('extractSummary', () => {
  it('throws on an API error returned as text instead of storing it as a summary', () => {
    expect(() => extractSummary('API Error: 529 overloaded')).toThrow(/API Error: 529/);
    expect(extractSummary('<summary>Fixed the API Error banner.</summary>')).toBe('Fixed the API Error banner.');
    expect(extractSummary('<summary>API Error handling added to client.ts</summary>')).toBe('API Error handling added to client.ts');
  });
});
