import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { initDatabase, insertExchange } from '../src/db.js';
import { exchangeTextList, exchangeVectorList, type ExchangeFilter } from '../src/exchange-lists.js';
import { repoCwdClause } from '../src/search.js';
import { indexSummaries } from '../src/summary-index.js';

const WORDS = ['cactus', 'kettle', 'lantern', 'harbor', 'violin'];
const CWDS = ['/r/app', '/r/app/src', '/r/app__worktrees/x', '/r/apple', '/r/other'];

function vectorFor(seed: number): number[] {
  const v = Array.from({ length: 384 }, (_, i) => Math.sin((seed + 1) * (i + 1)));
  const norm = Math.hypot(...v);
  return v.map(x => x / norm);
}
const toBuffer = (v: number[]) => Buffer.from(new Float32Array(v).buffer);

const repo = repoCwdClause('e', '/r/app');
const filterOf = (...parts: Array<[string, ...unknown[]]>): ExchangeFilter => ({
  parts: parts.map(([sql]) => sql),
  params: parts.flatMap(([, ...params]) => params),
});
const REPO: [string, ...unknown[]] = [repo.sql, ...repo.params];
const AFTER: [string, ...unknown[]] = ['e.timestamp >= ?', '2026-02-01'];
const BRANCH: [string, ...unknown[]] = ['e.git_branch = ?', 'dev'];
const PROJECT: [string, ...unknown[]] = ['e.project = ?', 'p1'];
const SESSION: [string, ...unknown[]] = ['e.session_id = ?', 's1'];
const FILTERS: Array<[string, ExchangeFilter]> = [
  ['no filter', filterOf()],
  ['a date', filterOf(AFTER)],
  ['a project', filterOf(PROJECT)],
  ['a branch and a date', filterOf(BRANCH, AFTER)],
  ['a project and a session', filterOf(PROJECT, SESSION)],
  ['a session and a branch', filterOf(SESSION, BRANCH)],
  ['a repo', filterOf(REPO)],
  ['a repo, a branch and a date', filterOf(AFTER, REPO, BRANCH)],
];
const plainSql = (filter: ExchangeFilter) => filter.parts.map(part => `AND ${part}`).join(' ');

describe('exchange lists', () => {
  let dir: string;
  let db: Database.Database;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'em-lists-'));
    process.env.TEST_DB_PATH = join(dir, 'test.db');
    db = initDatabase();
    for (let i = 0; i < 120; i++) {
      insertExchange(db, {
        id: `x${i}`,
        project: `p${i % 3}`,
        timestamp: new Date(Date.UTC(2026, 0, 1 + i)).toISOString(),
        userMessage: `${WORDS[i % 5]} question ${i}`,
        assistantMessage: `${WORDS[(i * 7) % 5]} `.repeat(1 + (i % 9)) + `answer ${i}`,
        archivePath: `/a/s${i}.jsonl`,
        lineStart: 1,
        lineEnd: 2,
        isSidechain: i % 4 === 0,
        sessionId: `s${i % 2}`,
        cwd: CWDS[i % CWDS.length],
        gitBranch: i % 2 ? 'dev' : 'main',
      } as Parameters<typeof insertExchange>[1], vectorFor(i));
    }
    // A sync indexes summaries, which also creates the cwd index.
    await indexSummaries(db, { limit: 0 });
  });

  afterEach(() => {
    db.close();
    delete process.env.TEST_DB_PATH;
    rmSync(dir, { recursive: true, force: true });
  });

  const ids = (rows: Array<{ id: string }>) => rows.map(r => r.id);

  it.each(FILTERS)('text list ranks main-thread matches with %s', (_name, filter) => {
    const expected = db.prepare(`
      SELECT e.id FROM exchanges_fts JOIN exchanges AS e ON e.rowid = exchanges_fts.rowid
      WHERE exchanges_fts MATCH ? AND e.is_sidechain = 0 ${plainSql(filter)}
      ORDER BY bm25(exchanges_fts, 2.0, 1.0) LIMIT 15
    `).all('"cactus" OR "violin"', ...filter.params) as Array<{ id: string }>;
    const rows = exchangeTextList(db, '"cactus" OR "violin"', filter, 15);
    expect(expected.length).toBeGreaterThan(1);
    expect(ids(rows)).toEqual(ids(expected));
    expect(rows[0]).toMatchObject({ is_sidechain: 0, distance: 0, archive_path: `/a/s${rows[0].id.slice(1)}.jsonl` });
    expect(rows[0].user_message).toContain('question');
  });

  it.each([['exact scan', 20000], ['KNN for a large repo', 0]])('vector list returns the nearest main-thread exchanges of a repo: %s', (_name, exactScanMax) => {
    const filter = filterOf(REPO);
    const target = vectorFor(500);
    const expected = db.prepare(`
      SELECT e.id FROM exchanges AS e JOIN vec_exchanges AS v ON v.id = e.id
      WHERE e.is_sidechain = 0 ${plainSql(filter)}
      ORDER BY vec_distance_l2(v.embedding, ?) LIMIT 12
    `).all(...filter.params, toBuffer(target)) as Array<{ id: string }>;
    const rows = exchangeVectorList(db, toBuffer(target), filter, 12, true, exactScanMax);
    expect(expected).toHaveLength(12);
    expect(ids(rows)).toEqual(ids(expected));
    expect(rows[0].distance).toBeLessThanOrEqual(rows[11].distance);
    expect(rows[0].assistant_message).toContain('answer');
  });

  it('vector list without a repo filters the k nearest', () => {
    const rows = exchangeVectorList(db, toBuffer(vectorFor(3)), FILTERS[0][1], 10, false);
    expect(rows[0].id).toBe('x3');
    expect(rows[0].distance).toBeCloseTo(0);
    expect(rows.every(r => r.is_sidechain === 0)).toBe(true);
  });

  it('exact scan keeps index order among equally near exchanges', () => {
    for (const id of ['tie-z', 'tie-a', 'tie-m']) {
      insertExchange(db, {
        id, project: 'p1', timestamp: '2026-06-01T00:00:00.000Z', userMessage: 'same', assistantMessage: 'same',
        archivePath: `/a/${id}.jsonl`, lineStart: 1, lineEnd: 2, isSidechain: false, cwd: '/r/app',
      } as Parameters<typeof insertExchange>[1], vectorFor(900));
    }
    const rows = exchangeVectorList(db, toBuffer(vectorFor(900)), filterOf(REPO), 2, true);
    expect(ids(rows)).toEqual(['tie-z', 'tie-a']);
  });

  // is_sidechain and cwd are stored after the message text, so reading them from
  // the table opens whole messages. On a 3.4 GB index that took 25-40 s cold.
  it.each(FILTERS)('ranks from indexes, loading message rows only for the results, with %s', (_name, filter) => {
    const plans: string[][] = [];
    const spy = new Proxy(db, {
      get(target, key) {
        if (key !== 'prepare') return Reflect.get(target, key);
        return (sql: string) => {
          const plan = target.prepare(`EXPLAIN QUERY PLAN ${sql}`);
          const statement = target.prepare(sql);
          const explain = (params: unknown[]) => { plans.push((plan.all(...params) as Array<{ detail: string }>).map(r => r.detail)); };
          return {
            all: (...params: unknown[]) => { explain(params); return statement.all(...params); },
            get: (...params: unknown[]) => { explain(params); return statement.get(...params); },
          };
        };
      },
    });
    const hasRepo = filter.params.includes('/r/app');
    exchangeTextList(spy, '"cactus"', filter, 5);
    exchangeVectorList(spy, toBuffer(vectorFor(1)), filter, 5, hasRepo);
    if (hasRepo) exchangeVectorList(spy, toBuffer(vectorFor(1)), filter, 5, true, 0);

    for (const plan of plans) {
      const loading = plan.findIndex(step => step === 'SCAN h');
      const ranking = loading === -1 ? plan : plan.slice(0, loading);
      const tableReads = ranking.filter(step => /^(SCAN|SEARCH) (e|exchanges)\b/.test(step) && !step.includes('COVERING INDEX'));
      expect(tableReads, plan.join('\n')).toEqual([]);
    }
    expect(plans.length).toBeGreaterThanOrEqual(2);
  });
});
