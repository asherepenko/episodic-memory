import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { parseSummary, indexSummaries } from '../src/summary-index.js';
import { initDatabase } from '../src/db.js';
import { runSync, summariesCommand } from '../src/sync-run.js';
import { getIndexStats } from '../src/stats.js';
import { buildStatusReport } from '../src/status.js';
import { EMBEDDING_VERSION } from '../src/embeddings.js';
import { acquireFileLock, releaseFileLock } from '../src/file-lock.js';
import { getSyncLogPath } from '../src/logging.js';
import type Database from 'better-sqlite3';
import { suppressConsole } from './test-utils.js';
import fs from 'fs';
import path from 'path';
import os from 'os';

const embedState = vi.hoisted(() => ({ calls: [] as string[], failOn: null as RegExp | null }));

vi.mock('../src/embeddings.js', async importOriginal => ({
  ...(await importOriginal<typeof import('../src/embeddings.js')>()),
  generatePassageEmbedding: async (text: string) => {
    embedState.calls.push(text);
    if (embedState.failOn?.test(text)) throw new Error('embedder down');
    const v = new Array<number>(384).fill(0);
    for (let i = 0; i < text.length; i++) v[(text.charCodeAt(i) * 7 + i) % 384] += 1;
    const norm = Math.sqrt(v.reduce((a, b) => a + b * b, 0)) || 1;
    return v.map(x => x / norm);
  },
}));

describe('parseSummary corrections', () => {
  it('parses corrections as action :: correction :: fix lines', () => {
    const text = '<decisions>- Picked A over B because C</decisions>\n<corrections>\n- ran npm test on all :: Andrew: only affected tests :: ran agentctl affected-tests\nbroken line\n</corrections>';
    expect(parseSummary(text).corrections).toEqual([
      { action: 'ran npm test on all', correction: 'Andrew: only affected tests', fix: 'ran agentctl affected-tests' },
    ]);
    expect(parseSummary('<decisions>x</decisions>').corrections).toBeNull();
    expect(parseSummary('<corrections></corrections>').corrections).toEqual([]);
  });

  it('strips * bullets, joins extra parts into fix, drops lines with empty parts', () => {
    const s = parseSummary('<Corrections>\n* a :: b :: c :: d\na :: :: c\n:: b :: c\na :: b\n  - x :: y :: z  \n</CORRECTIONS>');
    expect(s.corrections).toEqual([
      { action: 'a', correction: 'b', fix: 'c :: d' },
      { action: 'x', correction: 'y', fix: 'z' },
    ]);
  });

  it('gives null for a closed block whose lines are all malformed', () => {
    expect(parseSummary('<corrections>\nnope\na :: :: c\n</corrections>').corrections).toBeNull();
    expect(parseSummary('<corrections>a::b::c</corrections>').corrections).toBeNull();
  });

  it('gives [] for a whitespace-only block', () => {
    expect(parseSummary('<corrections>\n  \n\t\n</corrections>').corrections).toEqual([]);
  });

  it('keeps correction text out of body and never changes kind', () => {
    const s = parseSummary('Fixed the login bug.\n<corrections>\n- a1 :: c1 :: f1\n</corrections>');
    expect(s.kind).toBe('prose');
    expect(s.body).toBe('Fixed the login bug.');
    expect(s.corrections).toEqual([{ action: 'a1', correction: 'c1', fix: 'f1' }]);
    const t = parseSummary('<changes>did x</changes>\n<corrections>- a :: b :: c</corrections>\n<decisions>- d</decisions>');
    expect(t.kind).toBe('structured');
    expect(t.body).toBe('did x - d');
    expect(t.decisions).toEqual(['d']);
  });

  it('concatenates several closed blocks in order', () => {
    const s = parseSummary('<corrections>a :: b :: c</corrections> mid <corrections>d :: e :: f</corrections>');
    expect(s.corrections?.map(c => c.action)).toEqual(['a', 'd']);
    expect(s.body).toBe('mid');
  });

  it('treats an unclosed block as null and keeps the following sections', () => {
    const s = parseSummary('<corrections>\n- a :: b :: c\n<decisions>- keep me</decisions>');
    expect(s.corrections).toBeNull();
    expect(s.decisions).toEqual(['keep me']);
    expect(s.body).toBe('- keep me');
  });

  it('does not pair an unclosed opener with a later block closer', () => {
    const s = parseSummary('<corrections>\n- lost :: b :: c\n<decisions>x</decisions>\n<corrections>\n- a :: b :: c\n</corrections>');
    expect(s.decisions).toEqual(['x']);
    expect(s.corrections).toBeNull();
    expect(s.body).toBe('x');
  });

  it('strips a stray closer like any other tag', () => {
    const s = parseSummary('hello </corrections> world');
    expect(s.corrections).toBeNull();
    expect(s.body).toBe('hello world');
  });
});

describe('parseSummary', () => {
  it('splits a structured summary into decision lines', () => {
    const s = parseSummary(
      '<changes>Moved worktrees.</changes>\n  <decisions>- Worktrees live in ../{repo}__worktrees\n- Never use isolation:"worktree"</decisions>\n  <blockers></blockers>',
    );
    expect(s.kind).toBe('structured');
    expect(s.decisions).toEqual([
      'Worktrees live in ../{repo}__worktrees',
      'Never use isolation:"worktree"',
    ]);
    expect(s.changes).toBe('Moved worktrees.');
  });

  it('matches tags case-insensitively and strips * bullets', () => {
    const s = parseSummary('<DECISIONS>\n* one\n\n  * two  \nthree\n</Decisions>');
    expect(s.kind).toBe('structured');
    expect(s.decisions).toEqual(['one', 'two', 'three']);
  });

  it('ends a section at the next tag when the close tag is missing', () => {
    const s = parseSummary('<decisions>- a\n- b<changes>did x');
    expect(s.decisions).toEqual(['a', 'b']);
    expect(s.changes).toBe('did x');
  });

  it('treats empty sections as prose', () => {
    expect(parseSummary('<decisions></decisions><blockers>stuck</blockers>').kind).toBe('prose');
  });

  it('keeps blockers text in body and collapses whitespace', () => {
    const s = parseSummary('<changes>a</changes>\n\n<blockers>  stuck   here </blockers>');
    expect(s.body).toBe('a stuck here');
  });

  it('classifies pointer and trivial summaries', () => {
    expect(parseSummary('  Same session as abc').kind).toBe('pointer');
    expect(parseSummary('Trivial conversation, nothing to keep').kind).toBe('trivial');
    expect(parseSummary('We talked about caching.').kind).toBe('prose');
  });

  it('never throws and never returns structured for random strings without tags', () => {
    const alphabet = '<>/ abcdeDECISIONSchangs\n-*\t\u00e9';
    for (let i = 0; i < 200; i++) {
      const len = Math.floor(Math.random() * 80);
      let str = '';
      for (let j = 0; j < len; j++) str += alphabet[Math.floor(Math.random() * alphabet.length)];
      const r = parseSummary(str);
      expect(['structured', 'prose', 'pointer', 'trivial']).toContain(r.kind);
      expect(Array.isArray(r.decisions)).toBe(true);
    }
    for (const kind of ['pointer', 'trivial', 'prose']) {
      const text = kind === 'pointer' ? 'Same session as x' : kind === 'trivial' ? 'Trivial conversation' : 'plain text';
      expect(parseSummary(text).kind).toBe(kind);
    }
  });
});

describe('summary schema', () => {
  let dir: string;
  let restore: () => void;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'em-sum-'));
    process.env.TEST_DB_PATH = path.join(dir, 'test.db');
    restore = suppressConsole();
  });

  afterEach(() => {
    restore();
    delete process.env.TEST_DB_PATH;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('creates empty summary tables and a re-run is a no-op', () => {
    const db = initDatabase();
    const names = () => (db.prepare("SELECT name FROM sqlite_master ORDER BY name").all() as Array<{ name: string }>).map(r => r.name);
    const before = names();
    for (const n of ['session_summaries', 'session_summaries_fts', 'vec_session_summaries', 'session_summary_skips', 'idx_session_summaries_cwd']) {
      expect(before).toContain(n);
    }
    expect(before).not.toContain('idx_exchanges_cwd');
    for (const t of ['session_summaries', 'session_summaries_fts', 'vec_session_summaries', 'session_summary_skips']) {
      expect((db.prepare(`SELECT COUNT(*) c FROM ${t}`).get() as { c: number }).c).toBe(0);
    }
    db.close();

    const db2 = initDatabase();
    const after = (db2.prepare("SELECT name FROM sqlite_master ORDER BY name").all() as Array<{ name: string }>).map(r => r.name);
    expect(after).toEqual(before);
    db2.close();
  });

  it('keeps the summary FTS index in step through its triggers', () => {
    const db = initDatabase();
    db.prepare(`INSERT INTO session_summaries (archive_path, decisions, changes, body) VALUES ('/a', 'use_worktrees', 'c', 'b')`).run();
    const hit = () => db.prepare(`SELECT rowid FROM session_summaries_fts WHERE session_summaries_fts MATCH 'use_worktrees'`).all().length;
    expect(hit()).toBe(1);
    db.prepare(`UPDATE session_summaries SET decisions = 'other' WHERE archive_path = '/a'`).run();
    expect(hit()).toBe(0);
    db.prepare(`DELETE FROM session_summaries`).run();
    expect(db.prepare(`SELECT rowid FROM session_summaries_fts WHERE session_summaries_fts MATCH 'other'`).all().length).toBe(0);
    db.close();
  });
});

interface SeedOptions {
  mains?: Array<{ ts: string; line?: number }>;
  sidechain?: Array<{ ts: string; line?: number }>;
  summary?: string | null;
  mtime?: number;
  project?: string;
  cwd?: string;
  session?: string;
}

describe('summary index fixtures', () => {
  let dir: string;
  let db: Database.Database;
  let restore: () => void;
  let seq = 0;

  const archive = (name: string) => path.join(dir, 'archive', 'proj', `${name}.jsonl`);
  const summaryFile = (name: string) => path.join(dir, 'archive', 'proj', `${name}-summary.txt`);
  const count = (table: string) => (db.prepare(`SELECT COUNT(*) c FROM ${table}`).get() as { c: number }).c;
  const ftsRows = () => count('session_summaries_fts_docsize');
  const ftsHits = (word: string) =>
    db.prepare(`SELECT rowid FROM session_summaries_fts WHERE session_summaries_fts MATCH ?`).all(word).length;
  const marker = (name: string) =>
    db.prepare('SELECT summary_mtime_ms, reason FROM session_summary_skips WHERE archive_path = ?').get(archive(name)) as
      | { summary_mtime_ms: number; reason: string } | undefined;
  const row = (name: string) =>
    db.prepare('SELECT * FROM session_summaries WHERE archive_path = ?').get(archive(name)) as Record<string, any> | undefined;

  function addExchange(name: string, ts: string, line: number, sidechain: boolean, o: SeedOptions = {}) {
    db.prepare(`INSERT INTO exchanges (id, project, timestamp, user_message, assistant_message, archive_path,
      line_start, line_end, is_sidechain, session_id, cwd, embedding_version) VALUES (?, ?, ?, 'u', 'a', ?, ?, ?, ?, ?, ?, ?)`)
      .run(`ex-${++seq}`, o.project ?? 'proj', ts, archive(name), line, line + 1, sidechain ? 1 : 0,
        o.session ?? `sess-${name}`, o.cwd ?? '/repo/main', EMBEDDING_VERSION);
  }

  function seed(name: string, o: SeedOptions = {}) {
    fs.mkdirSync(path.dirname(archive(name)), { recursive: true });
    fs.writeFileSync(archive(name), '');
    for (const m of o.mains ?? [{ ts: '2026-01-01T00:00:00.000Z' }]) addExchange(name, m.ts, m.line ?? 2, false, o);
    for (const m of o.sidechain ?? []) addExchange(name, m.ts, m.line ?? 0, true, o);
    if (o.summary !== null) {
      write(name, o.summary ?? '<decisions>- use worktrees for alpha</decisions><changes>moved files</changes>', o.mtime);
    }
  }

  function write(name: string, text: string, mtime = Date.now() / 1000 - 1000) {
    fs.writeFileSync(summaryFile(name), text);
    fs.utimesSync(summaryFile(name), mtime, mtime);
  }

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'em-sum-idx-'));
    process.env.TEST_DB_PATH = path.join(dir, 'test.db');
    process.env.EPISODIC_MEMORY_CONFIG_DIR = path.join(dir, 'config');
    db = initDatabase();
    embedState.calls = [];
    embedState.failOn = null;
    restore = suppressConsole();
  });

  afterEach(() => {
    restore();
    db.close();
    delete process.env.TEST_DB_PATH;
    delete process.env.EPISODIC_MEMORY_CONFIG_DIR;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  describe('summary corrections storage', () => {
    const seqOf = (name: string) => row(name)!.change_seq as number;
    const block = '<decisions>- d</decisions><corrections>\n- a :: b :: c\n</corrections>';

    it('corrections: stores JSON and a rising change_seq; skips and deletes do not bump', async () => {
      seed('a', { summary: block });
      seed('b', { summary: '<decisions>- plain</decisions>' });
      await indexSummaries(db, {});
      expect(JSON.parse(row('a')!.corrections)).toEqual([{ action: 'a', correction: 'b', fix: 'c' }]);
      expect(row('b')!.corrections).toBeNull();
      expect(seqOf('a')).toBeGreaterThan(0);
      expect(seqOf('a')).not.toBe(seqOf('b'));
      const top = Math.max(seqOf('a'), seqOf('b'));
      const counter = () => (db.prepare('SELECT value FROM summary_change_seq').get() as { value: number }).value;
      expect(counter()).toBe(top);

      seed('s', { summary: '' });
      write('s', '');
      await indexSummaries(db, {});
      expect(counter()).toBe(top);

      write('a', block + ' ', Date.now() / 1000 - 500);
      await indexSummaries(db, {});
      expect(seqOf('a')).toBeGreaterThan(top);
      const top2 = seqOf('a');

      fs.rmSync(summaryFile('a'));
      await indexSummaries(db, {});
      expect(row('a')).toBeUndefined();
      expect(counter()).toBe(top2);
      seed('c', { summary: block });
      await indexSummaries(db, {});
      expect(seqOf('c')).toBeGreaterThan(top2);
    });

    it('corrections: a meta-only change raises change_seq', async () => {
      seed('a', { summary: block });
      await indexSummaries(db, {});
      const before = seqOf('a');
      db.prepare('UPDATE exchanges SET cwd = ? WHERE archive_path = ?').run('/repo/other', archive('a'));
      await indexSummaries(db, {});
      expect(row('a')!.cwd).toBe('/repo/other');
      expect(seqOf('a')).toBeGreaterThan(before);
    });

    it('corrections: a failed row write rolls the counter bump back with it', async () => {
      const counter = () => (db.prepare('SELECT value FROM summary_change_seq').get() as { value: number }).value;
      seed('a', { summary: block });
      await indexSummaries(db, {});
      const before = counter();
      const rowA = row('a');

      write('a', block + ' ', Date.now() / 1000 - 500);
      seed('b', { summary: block });
      db.exec(`CREATE TRIGGER boom BEFORE INSERT ON session_summaries BEGIN SELECT RAISE(ABORT, 'boom'); END`);
      const result = await indexSummaries(db, {});

      expect(result.skipped['write-failed']).toBe(2);
      expect(counter()).toBe(before);
      expect(row('a')).toEqual(rowA);
      expect(row('b')).toBeUndefined();

      db.exec('DROP TRIGGER boom');
      await indexSummaries(db, {});
      expect(counter()).toBe(before + 2);
    });
  });

  describe('summary reconcile', () => {
    it('reconcile: writes one row with the first main exchange metadata, one FTS row and one vec row', async () => {
      seed('a', {
        mains: [{ ts: '2026-01-01T00:00:00.000Z', line: 2 }, { ts: '2026-01-02T00:00:00.000Z', line: 8 }],
        sidechain: [{ ts: '2026-01-05T00:00:00.000Z', line: 0 }],
        cwd: '/repo/main',
        project: 'proj',
        session: 'sess-a',
      });
      const first = db.prepare('SELECT id FROM exchanges WHERE archive_path = ? AND is_sidechain = 0 ORDER BY line_start LIMIT 1')
        .get(archive('a')) as { id: string };

      const result = await indexSummaries(db, {});

      expect(result).toMatchObject({ indexed: 1, deleted: 0, embedFailed: 0, remaining: 0 });
      expect(count('session_summaries')).toBe(1);
      expect(ftsRows()).toBe(1);
      expect(count('vec_session_summaries')).toBe(1);
      const r = row('a')!;
      expect(r).toMatchObject({
        exchange_id: first.id, session_id: 'sess-a', project: 'proj', cwd: '/repo/main',
        timestamp: '2026-01-02T00:00:00.000Z', decisions: 'use worktrees for alpha', changes: 'moved files',
      });
      expect(embedState.calls).toEqual(['Decisions: use worktrees for alpha\n\nChanges: moved files']);
      const names = (db.prepare("SELECT name FROM sqlite_master WHERE type='index'").all() as Array<{ name: string }>).map(i => i.name);
      expect(names).toContain('idx_exchanges_cwd');
    });

    it('reconcile: embeds the body of a prose summary', async () => {
      seed('p', { summary: 'We talked about caching.' });
      await indexSummaries(db, {});
      expect(embedState.calls).toEqual(['We talked about caching.']);
      expect(row('p')!.decisions).toBe('');
    });

    it('reconcile: unchanged summary embeds nothing on a second run', async () => {
      seed('a');
      await indexSummaries(db, {});
      embedState.calls = [];
      const result = await indexSummaries(db, {});
      expect(embedState.calls).toEqual([]);
      expect(result).toMatchObject({ indexed: 0, deleted: 0, remaining: 0 });
    });

    it('reconcile: changed text replaces row, FTS and vec and drops the old words', async () => {
      seed('a', { summary: '<decisions>- zebrafish migration</decisions>' });
      await indexSummaries(db, {});
      expect(ftsHits('zebrafish')).toBe(1);
      write('a', '<decisions>- giraffe migration</decisions>', Date.now() / 1000 - 500);
      await indexSummaries(db, {});
      expect([count('session_summaries'), ftsRows(), count('vec_session_summaries')]).toEqual([1, 1, 1]);
      expect(ftsHits('zebrafish')).toBe(0);
      expect(ftsHits('giraffe')).toBe(1);
    });

    it('reconcile: a summary that becomes a pointer is removed and marked', async () => {
      seed('a');
      await indexSummaries(db, {});
      write('a', 'Same session as other-id', Date.now() / 1000 - 500);
      const result = await indexSummaries(db, {});
      expect([count('session_summaries'), ftsRows(), count('vec_session_summaries')]).toEqual([0, 0, 0]);
      expect(marker('a')?.reason).toBe('pointer');
      expect(result.skipped.pointer).toBe(1);
    });

    it('reconcile: a deleted summary file removes everything and counts as deleted', async () => {
      seed('a');
      await indexSummaries(db, {});
      fs.unlinkSync(summaryFile('a'));
      const result = await indexSummaries(db, {});
      expect([count('session_summaries'), ftsRows(), count('vec_session_summaries')]).toEqual([0, 0, 0]);
      expect(result.deleted).toBe(1);
    });

    it('reconcile: a deleted archive file removes everything and counts as deleted', async () => {
      seed('a');
      await indexSummaries(db, {});
      fs.unlinkSync(archive('a'));
      const result = await indexSummaries(db, {});
      expect([count('session_summaries'), ftsRows(), count('vec_session_summaries')]).toEqual([0, 0, 0]);
      expect(result.deleted).toBe(1);
    });

    it('reconcile: a newer exchange updates the timestamp in place without embedding', async () => {
      seed('a');
      await indexSummaries(db, {});
      const id = row('a')!.id;
      addExchange('a', '2026-03-01T00:00:00.000Z', 9, false);
      embedState.calls = [];
      await indexSummaries(db, {});
      expect(embedState.calls).toEqual([]);
      expect(row('a')!.timestamp).toBe('2026-03-01T00:00:00.000Z');
      expect(row('a')!.id).toBe(id);
      expect([count('session_summaries'), ftsRows(), count('vec_session_summaries')]).toEqual([1, 1, 1]);
    });

    it('reconcile: losing every main exchange removes the row and writes a no-main-exchange marker', async () => {
      seed('a');
      await indexSummaries(db, {});
      db.prepare('DELETE FROM exchanges WHERE archive_path = ?').run(archive('a'));
      const result = await indexSummaries(db, {});
      expect([count('session_summaries'), ftsRows(), count('vec_session_summaries')]).toEqual([0, 0, 0]);
      expect(marker('a')?.reason).toBe('no-main-exchange');
      expect(result.skipped['no-main-exchange']).toBe(1);
    });
  });

  describe('summary skip', () => {
    it('skip: writes a marker per reason and no row', async () => {
      fs.mkdirSync(path.join(dir, 'archive', 'proj'), { recursive: true });
      seed('sub/subagents/x');
      seed('ptr', { summary: 'Same session as abc' });
      seed('triv', { summary: 'Trivial conversation, nothing to keep' });
      seed('unread', { summary: null });
      fs.mkdirSync(summaryFile('unread')); // a directory: stat works, read fails
      seed('side', { mains: [], sidechain: [{ ts: '2026-01-01T00:00:00.000Z' }] });
      const mt = Math.trunc(fs.statSync(summaryFile('ptr')).mtimeMs);

      const result = await indexSummaries(db, {});

      expect(count('session_summaries')).toBe(0);
      expect(embedState.calls).toEqual([]);
      expect(result.skipped).toEqual({ subagents: 1, pointer: 1, trivial: 1, unreadable: 1, 'no-main-exchange': 1 });
      expect(marker('sub/subagents/x')?.reason).toBe('subagents');
      expect(marker('ptr')).toEqual({ summary_mtime_ms: mt, reason: 'pointer' });
      expect(marker('triv')?.reason).toBe('trivial');
      expect(marker('unread')?.reason).toBe('unreadable');
      expect(marker('side')?.reason).toBe('no-main-exchange');
    });

    it('skip: a later main exchange indexes the summary and removes the marker', async () => {
      seed('side', { mains: [], sidechain: [{ ts: '2026-01-01T00:00:00.000Z' }] });
      await indexSummaries(db, {});
      expect(marker('side')?.reason).toBe('no-main-exchange');
      addExchange('side', '2026-02-01T00:00:00.000Z', 4, false);
      const result = await indexSummaries(db, {});
      expect(result.indexed).toBe(1);
      expect(marker('side')).toBeUndefined();
      expect(row('side')!.timestamp).toBe('2026-02-01T00:00:00.000Z');
    });

    it('skip: an unchanged marker is not rewritten or counted again', async () => {
      seed('ptr', { summary: 'Same session as abc' });
      await indexSummaries(db, {});
      const result = await indexSummaries(db, {});
      expect(result.skipped).toEqual({});
    });
  });

  describe('summary embed failures', () => {
    it('embed: a failing embedder keeps row and FTS, counts the failure, and the next run adds the vec row', async () => {
      seed('a', { summary: '<decisions>- alpha topic</decisions>', mtime: Date.now() / 1000 - 300 });
      seed('b', { summary: '<decisions>- broken topic</decisions>', mtime: Date.now() / 1000 - 200 });
      seed('c', { summary: '<decisions>- gamma topic</decisions>', mtime: Date.now() / 1000 - 100 });
      embedState.failOn = /broken/;

      const first = await indexSummaries(db, {});
      expect(first.embedFailed).toBe(1);
      expect([count('session_summaries'), ftsRows(), count('vec_session_summaries')]).toEqual([3, 3, 2]);

      embedState.failOn = null;
      embedState.calls = [];
      const second = await indexSummaries(db, {});
      expect(embedState.calls).toHaveLength(1);
      expect(second.embedFailed).toBe(0);
      expect([count('session_summaries'), ftsRows(), count('vec_session_summaries')]).toEqual([3, 3, 3]);
    });

    it('embed: a missing vec row counts against the limit', async () => {
      seed('a', { summary: '<decisions>- alpha topic</decisions>' });
      seed('b', { summary: '<decisions>- broken topic</decisions>' });
      embedState.failOn = /./;
      await indexSummaries(db, {});
      expect(count('vec_session_summaries')).toBe(0);
      embedState.failOn = null;
      const result = await indexSummaries(db, { limit: 1 });
      expect(count('vec_session_summaries')).toBe(1);
      expect(result.remaining).toBe(1);
    });
  });

  describe('summary transaction', () => {
    it('transaction: a failed write rolls the path back and the next run indexes it', async () => {
      seed('a', { summary: '<decisions>- old words</decisions>' });
      await indexSummaries(db, {});
      write('a', '<decisions>- new words</decisions>', Date.now() / 1000 - 500);
      db.exec(`CREATE TRIGGER boom BEFORE INSERT ON session_summaries BEGIN SELECT RAISE(ABORT, 'boom'); END`);

      await indexSummaries(db, {});

      expect([count('session_summaries'), ftsRows(), count('vec_session_summaries')]).toEqual([1, 1, 1]);
      expect(row('a')!.decisions).toBe('old words');
      expect(ftsHits('old')).toBe(1);

      db.exec('DROP TRIGGER boom');
      await indexSummaries(db, {});
      expect(row('a')!.decisions).toBe('new words');
      expect([count('session_summaries'), ftsRows(), count('vec_session_summaries')]).toEqual([1, 1, 1]);
    });

    it('transaction: batched writes roll back only the failing path', async () => {
      seed('a', { summary: '<decisions>- aaa</decisions>' });
      seed('b', { summary: '<decisions>- explode</decisions>' });
      seed('c', { summary: '<decisions>- ccc</decisions>' });
      db.exec(`CREATE TRIGGER boom BEFORE INSERT ON session_summaries WHEN new.decisions = 'explode'
        BEGIN SELECT RAISE(ABORT, 'boom'); END`);
      await indexSummaries(db, { batchSize: 50 });
      expect(count('session_summaries')).toBe(2);
      expect(row('b')).toBeUndefined();
    });
  });

  describe('summary limit', () => {
    it('limit: embeds only the newest summaries and reports the rest as remaining', async () => {
      for (let i = 1; i <= 5; i++) seed(`s${i}`, { mains: [{ ts: `2026-01-0${i}T00:00:00.000Z` }], summary: `<decisions>- topic ${i}</decisions>` });
      const result = await indexSummaries(db, { limit: 2 });
      expect(result.indexed).toBe(2);
      expect(result.remaining).toBe(3);
      expect(row('s5')).toBeDefined();
      expect(row('s4')).toBeDefined();
      expect(row('s3')).toBeUndefined();
      expect(embedState.calls).toHaveLength(2);
    });

    it('limit: a zero deadline embeds nothing', async () => {
      seed('a');
      const result = await indexSummaries(db, { deadlineMs: 0 });
      expect(embedState.calls).toEqual([]);
      expect(result.remaining).toBe(1);
      expect(count('session_summaries')).toBe(0);
    });

    it('limit: pointer markers need no embedding under a zero limit', async () => {
      seed('ptr', { summary: 'Same session as abc' });
      const result = await indexSummaries(db, { limit: 0 });
      expect(result.skipped.pointer).toBe(1);
    });

    it('limit: reports progress per batch', async () => {
      for (let i = 1; i <= 3; i++) seed(`s${i}`, { mains: [{ ts: `2026-01-0${i}T00:00:00.000Z` }] });
      const seen: Array<{ indexed: number; total: number; remaining: number }> = [];
      await indexSummaries(db, { batchSize: 2, onProgress: p => seen.push({ ...p }) });
      expect(seen.at(-1)).toEqual({ indexed: 3, total: 3, remaining: 0 });
      expect(seen.length).toBe(2);
    });
  });

  describe('summary cli', () => {
    const lockPath = () => path.join(path.dirname(getSyncLogPath()), 'episodic-memory-sync.lock');
    let out: string[];
    let errOut: string[];
    let logSpy: ReturnType<typeof vi.spyOn>;
    let errSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      restore();
      out = [];
      errOut = [];
      logSpy = vi.spyOn(console, 'log').mockImplementation((...a) => { out.push(a.join(' ')); });
      errSpy = vi.spyOn(console, 'error').mockImplementation((...a) => { errOut.push(a.join(' ')); });
      restore = () => { logSpy.mockRestore(); errSpy.mockRestore(); };
    });

    it('cli: index --summaries refuses other flags with exit 2', async () => {
      expect(await summariesCommand(['--summaries', '--force'])).toBe(2);
      expect(await summariesCommand(['--summaries', '--no-summaries'])).toBe(2);
    });

    it('cli: index --summaries prints the holder and exits 1 while the lock is held', async () => {
      const held = acquireFileLock(lockPath())!;
      try {
        expect(await summariesCommand(['--summaries'])).toBe(1);
        expect(out.concat(errOut).join('\n')).toContain(`pid ${process.pid}`);
      } finally {
        releaseFileLock(held);
      }
    });

    it('cli: runSync indexes at most 500 summaries and logs the summaries line', async () => {
      db.exec('BEGIN');
      fs.mkdirSync(path.join(dir, 'archive', 'proj'), { recursive: true });
      for (let i = 0; i < 502; i++) {
        const name = `n${String(i).padStart(3, '0')}`;
        seed(name, { mains: [{ ts: new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString() }], summary: `<decisions>- topic ${i}</decisions>` });
      }
      db.exec('COMMIT');
      db.close();
      process.env.TEST_ARCHIVE_DIR = path.join(dir, 'empty-archive');
      process.env.TEST_PROJECTS_DIR = path.join(dir, 'empty-projects');
      fs.mkdirSync(process.env.TEST_PROJECTS_DIR, { recursive: true });
      try {
        await runSync({ skipSummaries: true });
      } finally {
        delete process.env.TEST_ARCHIVE_DIR;
        delete process.env.TEST_PROJECTS_DIR;
      }
      db = initDatabase();
      expect(count('session_summaries')).toBe(500);
      const names = (db.prepare("SELECT name FROM sqlite_master WHERE type='index'").all() as Array<{ name: string }>).map(i => i.name);
      expect(names).toContain('idx_exchanges_cwd');
      const stats = await getIndexStats(process.env.TEST_DB_PATH);
      expect(stats.summaryIndex).toEqual({ indexed: 500, skipped: 0, missingVectors: 0 });
      const report = buildStatusReport({
        dbPath: 'x', dbExists: true, nativeBindingOk: true, stats, staleEmbeddings: 0, poison: 0,
        apiEnvSet: false, now: new Date().toISOString(),
      });
      expect(report.text).toContain('500 indexed · 0 skipped · 0 missing vectors');
      const lines = out.concat(errOut).filter(l => l.includes('summaries: indexed'));
      expect(lines).toEqual(['summaries: indexed 500, skipped 0, deleted 0, embed failures 0, remaining 2']);
    });
  });
});
