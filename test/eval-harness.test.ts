import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'fs';
import { initDatabase } from '../src/db.js';
import { indexSummaries } from '../src/summary-index.js';
import { join } from 'path';
import { tmpdir } from 'os';
import { indexUnprocessed } from '../src/indexer.js';
import { evaluate, report } from '../scripts/eval-search/run.js';
import { summarize } from '../scripts/eval-search/metrics.js';
import { suppressConsole } from './test-utils.js';

const fixtureDir = join(__dirname, '..', 'scripts', 'eval-search', 'fixture');

function transcript(seq: number, sessionId: string, user: string, assistant: string, cwd = '/p'): string {
  const ts = new Date(2026, 0, 1 + seq).toISOString();
  const base = { parentUuid: null, isSidechain: false, userType: 'external', cwd, sessionId, version: '2.0.9', gitBranch: 'main' };
  return [
    JSON.stringify({ ...base, type: 'user', message: { role: 'user', content: user }, uuid: `u-${seq}`, timestamp: ts }),
    JSON.stringify({ ...base, parentUuid: `u-${seq}`, type: 'assistant', message: { model: 'm', role: 'assistant', content: [{ type: 'text', text: assistant }] }, uuid: `a-${seq}`, timestamp: ts }),
  ].join('\n') + '\n';
}

interface FixtureSession { session: string; user: string; assistant: string; cwd?: string; summary?: string }

describe('retrieval eval harness on the committed fixture', () => {
  let testDir: string;
  let sessions: FixtureSession[];
  let restore: () => void;

  beforeAll(async () => {
    testDir = mkdtempSync(join(tmpdir(), 'em-eval-'));
    const project = join(testDir, 'projects', 'proj');
    mkdirSync(project, { recursive: true });
    mkdirSync(join(testDir, 'config'), { recursive: true });
    process.env.TEST_PROJECTS_DIR = join(testDir, 'projects');
    process.env.TEST_ARCHIVE_DIR = join(testDir, 'archive');
    process.env.EPISODIC_MEMORY_CONFIG_DIR = join(testDir, 'config');
    process.env.TEST_DB_PATH = join(testDir, 'test.db');
    restore = suppressConsole();
    sessions = JSON.parse(readFileSync(join(fixtureDir, 'sessions.json'), 'utf-8')) as FixtureSession[];
    sessions.forEach((s, i) => writeFileSync(join(project, `${s.session}.jsonl`), transcript(i + 1, s.session, s.user, s.assistant, s.cwd)));
    await indexUnprocessed(1, true);
  });

  afterAll(() => {
    restore();
    delete process.env.TEST_PROJECTS_DIR;
    delete process.env.TEST_ARCHIVE_DIR;
    delete process.env.EPISODIC_MEMORY_CONFIG_DIR;
    delete process.env.TEST_DB_PATH;
    rmSync(testDir, { recursive: true, force: true });
  });

  it('ranks summary-only questions first once summaries are indexed, and passes each question\'s repo', async () => {
    const questions = readFileSync(join(fixtureDir, 'questions.jsonl'), 'utf-8').split('\n').filter(Boolean).map(l => JSON.parse(l));
    const summaryOnly = questions.filter(q => q.kind === 'summary');
    expect(summaryOnly.length).toBeGreaterThanOrEqual(2);
    expect(summaryOnly.some(q => q.repo)).toBe(true);

    const outside = await evaluate([{ qid: 'scoped', kind: 'summary', query: 'is the cache warm', gold_session: 'fx-acme-other', repo: '/p' }], { rerank: false });
    expect(outside[0].rank).toBeNull();
    const unscoped = await evaluate([{ qid: 'open', kind: 'summary', query: 'is the cache warm', gold_session: 'fx-acme-other' }], { rerank: false });
    expect(unscoped[0].rank).toBe(1);

    const before = await evaluate(summaryOnly, { rerank: false });
    for (const row of before) expect(row.rank).not.toBe(1);

    const db = initDatabase();
    for (const s of sessions.filter(x => x.summary)) {
      const { archive_path } = db.prepare('SELECT archive_path FROM exchanges WHERE session_id = ? LIMIT 1').get(s.session) as { archive_path: string };
      writeFileSync(archive_path.replace(/\.jsonl$/, '-summary.txt'), s.summary!);
    }
    await indexSummaries(db, {});
    db.close();

    const rows = await evaluate(questions, { rerank: false });
    expect(rows).toHaveLength(questions.length);
    expect(summarize(rows.map(r => r.rank)).r5).toBe(1);
    for (const q of summaryOnly) expect(rows.find(r => r.qid === q.qid)!.rank).toBe(1);
    const text = report('fixture', rows);
    expect(text).toContain('dev');
    expect(text).toContain('heldout');
  }, 120_000);
});
