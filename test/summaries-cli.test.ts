import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawnSync } from 'child_process';
import Database from 'better-sqlite3';
import { initDatabase } from '../src/db.js';
import { EMBEDDING_VERSION } from '../src/embeddings.js';
import { readSummaries } from '../src/summaries-export.js';
import { indexSummaries, parseSummary } from '../src/summary-index.js';
import { buildMediumPrompt, extractSummary } from '../src/summarizer.js';
import { examplesFrom } from './prompt-examples.js';

vi.mock('../src/embeddings.js', async importOriginal => ({
  ...(await importOriginal<typeof import('../src/embeddings.js')>()),
  generatePassageEmbedding: async () => new Array<number>(384).fill(1 / Math.sqrt(384)),
}));

const root = path.resolve(__dirname, '..');
const CLI = path.join(root, 'dist/cli/episodic-memory.js');

describe('summaries CLI', () => {
  let dir: string;
  let db: Database.Database;
  let env: Record<string, string>;

  const archive = (name: string, project = 'proj') => path.join(dir, 'archive', project, `${name}.jsonl`);

  function run(...args: string[]) {
    const r = spawnSync(process.execPath, [CLI, 'summaries', ...args], { env, encoding: 'utf8' });
    return { code: r.status, out: r.stdout, err: r.stderr };
  }

  function json(...args: string[]) {
    const r = run(...args);
    expect(r.err).toBe('');
    expect(r.code).toBe(0);
    expect(r.out.endsWith('}\n')).toBe(true);
    return JSON.parse(r.out);
  }

  function row(name: string, o: { ts?: string | null; cwd?: string | null; seq?: number | null; decisions?: string; corrections?: string | null } = {}) {
    db.prepare(`INSERT INTO session_summaries
      (archive_path, exchange_id, session_id, project, cwd, timestamp, decisions, changes, body, summary_mtime_ms, corrections, change_seq)
      VALUES (?, ?, ?, 'proj', ?, ?, ?, '', '', 0, ?, ?)`)
      .run(archive(name), `ex-${name}`, `sess-${name}`, o.cwd === undefined ? '/r' : o.cwd,
        o.ts === undefined ? '2026-06-01T00:00:00.000Z' : o.ts, o.decisions ?? 'd1\n\nd2',
        o.corrections === undefined ? null : o.corrections, o.seq === undefined ? null : o.seq);
  }
  const setCounter = (v: number) => db.prepare('UPDATE summary_change_seq SET value = ? WHERE id = 1').run(v);

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'em-summaries-cli-'));
    process.env.TEST_DB_PATH = path.join(dir, 'test.db');
    process.env.EPISODIC_MEMORY_CONFIG_DIR = path.join(dir, 'config');
    env = {
      ...(process.env as Record<string, string>),
      TEST_DB_PATH: process.env.TEST_DB_PATH,
      EPISODIC_MEMORY_CONFIG_DIR: process.env.EPISODIC_MEMORY_CONFIG_DIR,
    };
    db = initDatabase();
  });

  afterEach(() => {
    db.close();
    delete process.env.TEST_DB_PATH;
    delete process.env.EPISODIC_MEMORY_CONFIG_DIR;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('prints rows ended at or after --since, ascending, in the contract shape', () => {
    row('old', { ts: '2026-01-01T00:00:00.000Z', seq: 1 });
    row('late', { ts: '2026-03-01T00:00:00.000Z', seq: 2, corrections: '[{"action":"a","correction":"b","fix":"c"}]' });
    row('edge', { ts: '2026-02-01T00:00:00.000Z', seq: 3 });
    setCounter(3);
    const doc = json('--since', '2026-02-01T00:00:00Z', '--json');
    expect(doc).toEqual({
      version: 1,
      max_seq: 3,
      sessions: [
        { session_id: 'sess-edge', path: archive('edge'), cwd: '/r', ended_at: '2026-02-01T00:00:00.000Z', seq: 3, decisions: ['d1', 'd2'], corrections: null },
        { session_id: 'sess-late', path: archive('late'), cwd: '/r', ended_at: '2026-03-01T00:00:00.000Z', seq: 2, decisions: ['d1', 'd2'],
          corrections: [{ action: 'a', correction: 'b', fix: 'c' }] },
      ],
    });
  });

  it('accepts offsets and compares in UTC', () => {
    row('a', { ts: '2025-12-31T23:30:00.000Z' });
    row('b', { ts: '2026-01-01T00:00:00.000Z' });
    const doc = json('--since', '2026-01-01T00:30:00+01:00', '--json');
    expect(doc.sessions.map((s: any) => s.session_id)).toEqual(['sess-a', 'sess-b']);
    expect(json('--since', '0099-01-01T00:00:00Z', '--json').sessions).toHaveLength(2);
  });

  it('scopes to a repo and its worktrees with --repo', () => {
    row('main', { cwd: '/r' });
    row('wt', { cwd: '/r__worktrees/x' });
    row('other', { cwd: '/other' });
    row('prefix', { cwd: '/r2' });
    const doc = json('--since', '2026-01-01T00:00:00Z', '--repo', '/r/', '--json');
    expect(doc.sessions.map((s: any) => s.session_id).sort()).toEqual(['sess-main', 'sess-wt']);
  });

  it('prints null and [] corrections faithfully and nulls malformed values', () => {
    row('none', { corrections: null });
    row('empty', { corrections: '[]', ts: '2026-06-02T00:00:00.000Z' });
    row('bad-json', { corrections: '{oops', ts: '2026-06-03T00:00:00.000Z' });
    row('bad-shape', { corrections: '[{"action":"a","correction":"","fix":"c"}]', ts: '2026-06-04T00:00:00.000Z' });
    row('object', { corrections: '{"action":"a"}', ts: '2026-06-05T00:00:00.000Z' });
    const doc = json('--since', '2026-01-01T00:00:00Z', '--json');
    expect(doc.sessions.map((s: any) => s.corrections)).toEqual([null, [], null, null, null]);
  });

  it('cursor: --after-seq returns later rows, keeps NULL timestamps, reports max_seq when empty', () => {
    row('one', { seq: 1 });
    row('two', { seq: 2, ts: null });
    row('three', { seq: 3 });
    row('legacy', { seq: null });
    setCounter(5);
    const doc = json('--after-seq', '1', '--json');
    expect(doc.max_seq).toBe(5);
    expect(doc.sessions.map((s: any) => [s.session_id, s.seq, s.ended_at])).toEqual([
      ['sess-two', 2, null],
      ['sess-three', 3, '2026-06-01T00:00:00.000Z'],
    ]);
    expect(json('--after-seq', '5', '--json')).toEqual({ version: 1, max_seq: 5, sessions: [] });
  });

  it('usage errors exit 2 with nothing on stdout', () => {
    const bad = [
      [],
      ['--json'],
      ['--since', '2026-01-01T00:00:00Z'],
      ['--since', '2026-01-01T00:00:00Z', '--after-seq', '1', '--json'],
      ['--since', '2026-02-30T00:00:00Z', '--json'],
      ['--since', '2026-01-01', '--json'],
      ['--since', '2026-01-01T00:00:00.1234Z', '--json'],
      ['--since', '9999-12-31T23:59:59-01:00', '--json'],
      ['--after-seq', '-1', '--json'],
      ['--after-seq', '1.5', '--json'],
      ['--after-seq', '1', '--repo', 'rel/path', '--json'],
      ['--after-seq', '1', '--repo', '/', '--json'],
      ['--after-seq', '1', '--repo', '/a', '--repo', '/b', '--json'],
      ['--after-seq', '1', '--json', 'extra'],
      ['--after-seq', '1', '--json', '--nope'],
      ['--after-seq', '--json'],
    ];
    for (const args of bad) {
      const r = run(...args);
      expect({ args, code: r.code, out: r.out }).toEqual({ args, code: 2, out: '' });
      expect(r.err).toMatch(/usage/i);
    }
  });

  it('end-to-end: a prompt-shaped summary goes through the indexer and out of the built CLI', async () => {
    const example = extractSummary(examplesFrom(buildMediumPrompt('conversation'))[0]);
    const expected = parseSummary(example).corrections;
    expect(expected?.length).toBeGreaterThan(0);

    const jsonl = archive('e2e');
    fs.mkdirSync(path.dirname(jsonl), { recursive: true });
    fs.writeFileSync(jsonl, '');
    db.prepare(`INSERT INTO exchanges (id, project, timestamp, user_message, assistant_message, archive_path,
      line_start, line_end, is_sidechain, session_id, cwd, embedding_version) VALUES ('ex-e2e', 'proj', ?, 'u', 'a', ?, 2, 3, 0, 'sess-e2e', '/r', ?)`)
      .run('2026-06-01T00:00:00.000Z', jsonl, EMBEDDING_VERSION);
    const sidecar = jsonl.replace(/\.jsonl$/, '-summary.txt');
    const writeSidecar = (text: string, mtime: number) => {
      fs.writeFileSync(sidecar, text);
      fs.utimesSync(sidecar, mtime, mtime);
    };
    writeSidecar(example, Date.now() / 1000 - 1000);
    await indexSummaries(db, {});

    const first = json('--after-seq', '0', '--json');
    expect(first.sessions).toHaveLength(1);
    expect(first.sessions[0].corrections).toEqual(expected);
    expect(first.sessions[0].seq).toBeGreaterThan(0);

    writeSidecar(example + '\n', Date.now() / 1000 - 500);
    await indexSummaries(db, {});
    const second = json('--after-seq', String(first.max_seq), '--json');
    expect(second.sessions.map((s: any) => s.path)).toEqual([jsonl]);
    expect(second.sessions[0].seq).toBeGreaterThan(first.sessions[0].seq);
  });

  it('reads rows and max_seq from one snapshot, so a concurrent write cannot skip a row', () => {
    row('a', { seq: 5 });
    setCounter(5);
    const dbPath = process.env.TEST_DB_PATH!;
    const out = JSON.parse(readSummaries(db, { since: '2026-01-01T00:00:00.000Z' }, {
      afterRows: () => {
        const other = new Database(dbPath);
        try {
          other.transaction(() => {
            other.prepare(`INSERT INTO session_summaries
              (archive_path, exchange_id, session_id, project, cwd, timestamp, decisions, changes, body, summary_mtime_ms, change_seq)
              VALUES (?, 'ex-new', 'sess-new', 'proj', '/r', '2026-06-02T00:00:00.000Z', 'd', '', '', 0, 6)`).run(archive('new'));
            other.prepare('UPDATE summary_change_seq SET value = 6 WHERE id = 1').run();
          })();
        } finally {
          other.close();
        }
      },
    }));
    expect(out.max_seq).toBe(5);
    expect(out.sessions.map((s: any) => s.path)).toEqual([archive('a')]);
    expect(JSON.parse(readSummaries(db, { afterSeq: 5 })).sessions.map((s: any) => s.path)).toEqual([archive('new')]);
  });
});
