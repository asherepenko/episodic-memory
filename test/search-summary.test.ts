import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';

const rerankMock = vi.fn();
vi.mock('../src/reranker.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/reranker.js')>();
  return { ...actual, rerankScores: (...args: unknown[]) => rerankMock(...args) };
});
import fs from 'fs';
import os from 'os';
import path from 'path';
import type Database from 'better-sqlite3';
import { initDatabase } from '../src/db.js';
import { initEmbeddings, generatePassageEmbedding, EMBEDDING_VERSION } from '../src/embeddings.js';
import {
  searchConversations,
  formatResults,
  formatMultiConceptResults,
  searchMultipleConcepts,
  normalizeRepo,
  buildEmptyResultHint,
} from '../src/search.js';
import { parseSearchArgs } from '../src/search-args.js';
import { suppressConsole } from './test-utils.js';

interface SessionSeed {
  name: string;
  user: string;
  assistant: string;
  decisions?: string[];
  changes?: string;
  ts?: string;
  cwd?: string;
  project?: string;
  branch?: string;
}

describe('summary search', () => {
  let dir: string;
  let db: Database.Database;
  let restore: () => void;

  const archive = (name: string) => path.join(dir, 'archive', 'proj', `${name}.jsonl`);
  const names = (rs: Array<{ exchange: { archivePath: string } }>) =>
    rs.map(r => path.basename(r.exchange.archivePath, '.jsonl')).sort();
  const vec = async (text: string) => Buffer.from(new Float32Array(await generatePassageEmbedding(text)).buffer);

  async function seedSession(s: SessionSeed): Promise<void> {
    fs.mkdirSync(path.dirname(archive(s.name)), { recursive: true });
    fs.writeFileSync(archive(s.name), '');
    const id = `ex-${s.name}`;
    const ts = s.ts ?? '2026-01-01T00:00:00.000Z';
    db.prepare(`INSERT INTO exchanges (id, project, timestamp, user_message, assistant_message, archive_path,
      line_start, line_end, is_sidechain, session_id, cwd, git_branch, embedding_version) VALUES (?, ?, ?, ?, ?, ?, 1, 2, 0, ?, ?, ?, ?)`)
      .run(id, s.project ?? 'proj', ts, s.user, s.assistant, archive(s.name), `sess-${s.name}`, s.cwd ?? '/repo/main', s.branch ?? null, EMBEDDING_VERSION);
    db.prepare('INSERT INTO vec_exchanges (id, embedding) VALUES (?, ?)').run(id, await vec(`${s.user}\n${s.assistant}`));
    if (!s.decisions) return;
    const decisions = s.decisions.join('\n');
    const changes = s.changes ?? '';
    const text = `<changes>${changes}</changes>\n<decisions>${s.decisions.map(d => `- ${d}`).join('\n')}</decisions>`;
    fs.writeFileSync(archive(s.name).replace('.jsonl', '-summary.txt'), text);
    db.prepare(`INSERT INTO session_summaries (archive_path, exchange_id, session_id, project, cwd, timestamp, decisions, changes, body, summary_mtime_ms)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`)
      .run(archive(s.name), id, `sess-${s.name}`, s.project ?? 'proj', s.cwd ?? '/repo/main', ts, decisions, changes, `${changes} ${decisions}`);
    db.prepare('INSERT INTO vec_session_summaries (id, embedding) VALUES (?, ?)')
      .run(archive(s.name), await vec(`Decisions: ${decisions}\n\nChanges: ${changes}`));
  }

  async function seedPair(): Promise<void> {
    await seedSession({
      name: 'x',
      user: 'what should we have for lunch today',
      assistant: 'a sandwich sounds good',
      decisions: ['Use tabs in the config file', 'Worktrees live in the sibling repo__worktrees folder'],
      changes: 'Moved files around.',
    });
    await seedSession({
      name: 'y',
      user: 'how do I run the database migration',
      assistant: 'run the migrate script against staging',
      decisions: ['Migrations run before deploy'],
    });
  }

  beforeAll(async () => {
    await initEmbeddings();
  }, 120_000);

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'em-sum-search-'));
    process.env.TEST_DB_PATH = path.join(dir, 'test.db');
    process.env.EPISODIC_MEMORY_CONFIG_DIR = path.join(dir, 'config');
    db = initDatabase();
    restore = suppressConsole();
  });

  afterEach(() => {
    restore();
    db.close();
    delete process.env.TEST_DB_PATH;
    delete process.env.EPISODIC_MEMORY_CONFIG_DIR;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  describe('fusion', () => {
    for (const mode of ['both', 'text', 'vector'] as const) {
      it(`fusion: a session matched only by its summary decisions ranks first in ${mode} mode`, async () => {
        await seedPair();
        const results = await searchConversations('worktrees location', { mode, limit: 5 });
        expect(results[0].exchange.archivePath).toBe(archive('x'));
        expect(results[0].decisions).toEqual([
          'Worktrees live in the sibling repo__worktrees folder',
          'Use tabs in the config file',
        ]);
      }, 60_000);
    }

    it('fusion: a summary hit adds to an exchange hit on the same exchange', async () => {
      await seedSession({
        name: 'both',
        user: 'where should the worktrees for this rather large repository layout finally go',
        assistant: 'next to the repo',
        decisions: ['Worktrees live next to the repo'],
      });
      await seedSession({ name: 'exonly', user: 'worktrees worktrees', assistant: 'worktrees' });
      const results = await searchConversations('worktrees', { mode: 'text', limit: 5 });
      expect(results.map(r => r.exchange.archivePath)).toEqual([archive('both'), archive('exonly')]);
    }, 60_000);

    it('fusion: similarity takes the larger of the summary and exchange similarity', async () => {
      await seedPair();
      const results = await searchConversations('worktrees location', { mode: 'vector', limit: 5 });
      const x = results.find(r => r.exchange.archivePath === archive('x'))!;
      const y = results.find(r => r.exchange.archivePath === archive('y'))!;
      expect(x.similarity).toBeGreaterThan(y.similarity);
    }, 60_000);

    it('fusion: an exchange similarity above the summary similarity is the fused similarity', async () => {
      const query = 'kubernetes rollout strategy';
      await seedSession({ name: 'k', user: 'kubernetes rollout strategy', assistant: 'kubernetes rollout strategy' });
      const exchangeOnly = (await searchConversations(query, { mode: 'vector', limit: 5 }))[0].similarity!;

      db.prepare(`INSERT INTO session_summaries (archive_path, exchange_id, session_id, project, cwd, timestamp, decisions, changes, body, summary_mtime_ms)
        VALUES (?, 'ex-k', 'sess-k', 'proj', '/repo/main', '2026-01-01T00:00:00.000Z', 'Bake banana bread at 180', '', 'Bake banana bread at 180', 0)`).run(archive('k'));
      db.prepare('INSERT INTO vec_session_summaries (id, embedding) VALUES (?, ?)').run(archive('k'), await vec('Decisions: Bake banana bread at 180'));
      const fused = (await searchConversations(query, { mode: 'vector', limit: 5 }))[0].similarity!;

      const row = db.prepare('SELECT embedding FROM vec_exchanges WHERE id = ?').get('ex-k') as { embedding: Buffer };
      db.prepare('DELETE FROM vec_exchanges WHERE id = ?').run('ex-k');
      const summaryOnly = (await searchConversations(query, { mode: 'vector', limit: 5 }))[0].similarity!;
      db.prepare('INSERT INTO vec_exchanges (id, embedding) VALUES (?, ?)').run('ex-k', row.embedding);

      expect(exchangeOnly).toBeGreaterThan(summaryOnly);
      expect(fused).toBeCloseTo(exchangeOnly, 8);
    }, 60_000);

    it('fusion: a summary similarity above the exchange similarity is the fused similarity', async () => {
      const query = 'banana bread baking temperature';
      await seedSession({
        name: 'b',
        user: 'what should we have for lunch today',
        assistant: 'a sandwich sounds good',
        decisions: ['banana bread baking temperature'],
      });
      const fused = (await searchConversations(query, { mode: 'vector', limit: 5 }))[0].similarity!;

      const row = db.prepare('SELECT embedding FROM vec_session_summaries WHERE id = ?').get(archive('b')) as { embedding: Buffer };
      db.prepare('DELETE FROM vec_session_summaries WHERE id = ?').run(archive('b'));
      const exchangeOnly = (await searchConversations(query, { mode: 'vector', limit: 5 }))[0].similarity!;
      db.prepare('INSERT INTO vec_session_summaries (id, embedding) VALUES (?, ?)').run(archive('b'), row.embedding);

      expect(fused).toBeGreaterThan(exchangeOnly);
      db.prepare('DELETE FROM vec_exchanges WHERE id = ?').run('ex-b');
      const summaryOnly = (await searchConversations(query, { mode: 'vector', limit: 5 }))[0].similarity!;
      expect(fused).toBeCloseTo(summaryOnly, 8);
    }, 60_000);

    it('fusion: minScore above the summary similarity drops the summary hit', async () => {
      await seedPair();
      const results = await searchConversations('worktrees location', { mode: 'vector', limit: 5, minScore: 0.999 });
      expect(results).toEqual([]);
    }, 60_000);
  });

  describe('output', () => {
    it('output: text printers show up to three Decisions lines and JSON keeps them all', async () => {
      await seedSession({
        name: 'many',
        user: 'plan the worktrees layout',
        assistant: 'ok',
        decisions: ['worktrees one', 'worktrees two', 'worktrees three', 'worktrees four'],
        changes: 'x'.repeat(400),
      });
      const results = await searchConversations('worktrees', { mode: 'text', limit: 5 });
      expect(results[0].decisions).toHaveLength(4);
      const text = await formatResults(results);
      expect(text).toContain('   Decisions:\n   - worktrees one\n   - worktrees two\n   - worktrees three\n');
      expect(text).not.toContain('worktrees four');
      expect(JSON.parse(JSON.stringify(results))[0].decisions).toHaveLength(4);

      const multi = await searchMultipleConcepts(['worktrees', 'layout'], { limit: 5 });
      expect(multi.length).toBeGreaterThan(0);
      const multiText = await formatMultiConceptResults(multi, ['worktrees', 'layout']);
      expect(multiText).toContain('   Decisions:\n   - worktrees one\n');
    }, 60_000);

    it('output: a result without decisions prints no Decisions line', async () => {
      await seedSession({ name: 'plain', user: 'worktrees question', assistant: 'answer' });
      const text = await formatResults(await searchConversations('worktrees', { mode: 'text', limit: 5 }));
      expect(text).not.toContain('Decisions:');
    }, 60_000);
  });
  describe('repo', () => {
    const cwds = {
      root: '/r/dotfiles',
      sub: '/r/dotfiles/agents',
      wt: '/r/dotfiles__worktrees/feature-x',
      claudeWt: '/r/dotfiles/.claude/worktrees/y',
      sibling: '/r/dotfiles-other',
      longer: '/r/dotfilesX',
      wildcard: '/r/aXb/x',
    };

    async function seedRepos(): Promise<void> {
      for (const [name, cwd] of Object.entries(cwds)) {
        await seedSession({ name, user: `alpha topic in ${name}`, assistant: 'ok', cwd, decisions: [`alpha decision for ${name}`] });
      }
    }

    it('repo: matches the repo, its subfolders and worktrees, never a sibling prefix', async () => {
      await seedRepos();
      const hits = await searchConversations('alpha', { mode: 'text', limit: 20, repo: '/r/dotfiles' });
      expect(names(hits)).toEqual(['claudeWt', 'root', 'sub', 'wt']);
      const wild = await searchConversations('alpha', { mode: 'text', limit: 20, repo: '/r/a_b' });
      expect(wild).toEqual([]);
    }, 60_000);

    it('repo: ANDs with project, after and multi-concept search', async () => {
      await seedRepos();
      await seedSession({ name: 'otherproj', user: 'alpha topic beta', assistant: 'ok', cwd: '/r/dotfiles', project: 'nope' });
      await seedSession({ name: 'old', user: 'alpha topic beta', assistant: 'ok', cwd: '/r/dotfiles', ts: '2020-01-01T00:00:00.000Z' });
      const scoped = await searchConversations('alpha', { mode: 'text', limit: 20, repo: '/r/dotfiles', project: 'proj', after: '2025-01-01' });
      expect(names(scoped)).toEqual(['claudeWt', 'root', 'sub', 'wt']);
      const multi = await searchMultipleConcepts(['alpha topic', 'in root'], { limit: 20, repo: '/r/dotfiles' });
      for (const m of multi) expect(m.exchange.cwd?.startsWith('/r/dotfiles')).toBe(true);
      const multiSibling = await searchMultipleConcepts(['alpha topic', 'in sibling'], { limit: 20, repo: '/r/dotfiles' });
      expect(multiSibling.map(m => m.exchange.cwd)).not.toContain('/r/dotfiles-other');
    }, 60_000);
    it('repo: git_branch ANDs with repo, project and after, and filters summary-only hits by their exchange branch', async () => {
      const common = { user: 'what should we have for lunch today', assistant: 'a sandwich sounds good', cwd: '/r/dotfiles' };
      await seedSession({ ...common, name: 'feat', branch: 'feat', decisions: ['zebra stripes decision feat'] });
      await seedSession({ ...common, name: 'main', branch: 'main', decisions: ['zebra stripes decision main'] });
      await seedSession({ ...common, name: 'featOutside', branch: 'feat', cwd: '/elsewhere', decisions: ['zebra stripes decision outside'] });
      await seedSession({ ...common, name: 'featOld', branch: 'feat', ts: '2020-01-01T00:00:00.000Z', decisions: ['zebra stripes decision old'] });
      await seedSession({ ...common, name: 'featOtherProj', branch: 'feat', project: 'nope', decisions: ['zebra stripes decision proj'] });

      const base = { mode: 'text' as const, limit: 20, repo: '/r/dotfiles', git_branch: 'feat' };
      expect(names(await searchConversations('zebra', base))).toEqual(['feat', 'featOld', 'featOtherProj']);
      const all = await searchConversations('zebra', { ...base, project: 'proj', after: '2025-01-01' });
      expect(names(all)).toEqual(['feat']);
      expect(all[0].decisions).toEqual(['zebra stripes decision feat']);

      const multi = await searchMultipleConcepts(['zebra stripes', 'decision feat'], { limit: 20, repo: '/r/dotfiles', git_branch: 'feat' });
      expect(multi.length).toBeGreaterThan(0);
      for (const m of multi) expect(names([m])).not.toContain('main');
    }, 60_000);
  });

  describe('starvation', () => {
    it('starvation: a repo with 1% of exchanges still gets its far-away vector hit', async () => {
      for (let i = 0; i < 99; i++) {
        await seedSession({ name: `near${i}`, user: `kubernetes deployment rollout step ${i}`, assistant: 'kubectl apply', cwd: '/r/big' });
      }
      await seedSession({ name: 'tiny', user: 'a recipe for banana bread', assistant: 'bake it at 180 degrees', cwd: '/r/tiny' });
      const exchangeOnly = await searchConversations('kubernetes deployment rollout', { mode: 'vector', limit: 5, repo: '/r/tiny' });
      expect(names(exchangeOnly)).toEqual(['tiny']);
      db.prepare(`INSERT INTO session_summaries (archive_path, exchange_id, session_id, project, cwd, timestamp, decisions, changes, body, summary_mtime_ms)
        VALUES (?, 'ex-tiny', 'sess-tiny', 'proj', '/r/tiny', '2026-01-01T00:00:00.000Z', 'Bake banana bread at 180', '', 'Bake banana bread at 180', 0)`).run(archive('tiny'));
      db.prepare('INSERT INTO vec_session_summaries (id, embedding) VALUES (?, ?)').run(archive('tiny'), await vec('Decisions: Bake banana bread at 180'));
      const both = await searchConversations('kubernetes deployment rollout', { mode: 'both', limit: 5, repo: '/r/tiny' });
      expect(names(both)).toEqual(['tiny']);
      expect(both[0].decisions).toEqual(['Bake banana bread at 180']);
    }, 120_000);
  });

  describe('normalize', () => {
    it('normalize: rejects a relative repo and strips trailing slashes', async () => {
      expect(() => normalizeRepo('rel/path')).toThrow(/absolute/);
      expect(normalizeRepo('/')).toBeUndefined();
      expect(normalizeRepo('/r/dotfiles/')).toBe('/r/dotfiles');
      await expect(searchConversations('alpha', { mode: 'text', repo: 'rel/path' })).rejects.toThrow(/absolute/);
      expect(parseSearchArgs(['--repo', 'rel/path', 'q']).error).toMatch(/absolute/);
    });

    it('normalize: "/" means no filter and a trailing slash still scopes', async () => {
      await seedSession({ name: 'a', user: 'alpha one', assistant: 'ok', cwd: '/r/dotfiles' });
      await seedSession({ name: 'b', user: 'alpha two', assistant: 'ok', cwd: '/elsewhere' });
      const all = await searchConversations('alpha', { mode: 'text', limit: 5, repo: '/' });
      expect(all).toHaveLength(2);
      const one = await searchConversations('alpha', { mode: 'text', limit: 5, repo: '/r/dotfiles/' });
      expect(one.map(r => r.exchange.cwd)).toEqual(['/r/dotfiles']);
    }, 60_000);
  });

  describe('scope', () => {
    it('scope: a repo search starts with a Scope line; an empty one starts with No results found and hints', async () => {
      await seedSession({ name: 'a', user: 'alpha one', assistant: 'ok', cwd: '/r/dotfiles' });
      const hits = await searchConversations('alpha', { mode: 'text', limit: 5, repo: '/r/dotfiles' });
      expect((await formatResults(hits, '/r/dotfiles')).startsWith('Scope: /r/dotfiles and its worktrees\n')).toBe(true);
      expect((await formatResults(hits)).startsWith('Found ')).toBe(true);
      const multi = await searchMultipleConcepts(['alpha', 'one'], { limit: 5, repo: '/r/dotfiles' });
      expect((await formatMultiConceptResults(multi, ['alpha', 'one'], '/r/dotfiles')).startsWith('Scope: ')).toBe(true);

      const none = await searchConversations('alpha', { mode: 'text', limit: 5, repo: '/r/nothing' });
      expect((await formatResults(none, '/r/nothing')).startsWith('No results found.')).toBe(true);
      const hint = await buildEmptyResultHint({ repo: '/r/nothing' });
      expect(hint).toContain('--all-repos');
      expect(hint).toContain('episodic-memory index --summaries');
    }, 60_000);
  });

  describe('entry', () => {
    it('entry: the CLI parser takes --repo and treats words after -- as the query', () => {
      const parsed = parseSearchArgs(['--text', '--repo', '/r/dotfiles', '--limit', '1', '--', '-dash']);
      expect(parsed).toMatchObject({ mode: 'text', repo: '/r/dotfiles', limit: 1, queries: ['-dash'] });
      expect(parseSearchArgs(['--repo', '/r/dotfiles/', 'q']).repo).toBe('/r/dotfiles');
      expect(parseSearchArgs(['--', '--text']).queries).toEqual(['--text']);
    });
  });
  describe('recency', () => {
    const now = new Date('2026-12-18T00:00:00.000Z');
    const daysAgo = (d: number) => new Date(now.getTime() - d * 86_400_000).toISOString();

    async function seedAges(): Promise<void> {
      await seedSession({ name: 'old', user: 'keystore rotation notes', assistant: 'kept elder', ts: daysAgo(400) });
      await seedSession({ name: 'new', user: 'keystore rotation notes', assistant: 'kept fresh', ts: daysAgo(7) });
    }

    it('recency: of two equally relevant sessions the newer ranks first', async () => {
      await seedAges();
      process.env.EPISODIC_MEMORY_RECENCY_WEIGHT = '0';
      const plain = await searchConversations('keystore rotation', { mode: 'text', limit: 5, now });
      delete process.env.EPISODIC_MEMORY_RECENCY_WEIGHT;
      expect(path.basename(plain[0].exchange.archivePath, '.jsonl')).toBe('old');
      const decayed = await searchConversations('keystore rotation', { mode: 'text', limit: 5, now });
      expect(path.basename(decayed[0].exchange.archivePath, '.jsonl')).toBe('new');
    }, 60_000);

    it('recency: the reranker order wins over recency', async () => {
      await seedAges();
      rerankMock.mockImplementation(async (_q: string, passages: string[]) => passages.map(p => (p.includes('elder') ? 5 : -5)));
      const reranked = await searchConversations('keystore rotation', { mode: 'text', limit: 5, now, rerank: true });
      expect(path.basename(reranked[0].exchange.archivePath, '.jsonl')).toBe('old');
      rerankMock.mockReset();
    }, 60_000);
  });
});
