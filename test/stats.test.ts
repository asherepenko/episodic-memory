import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, utimesSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { getIndexStats, formatStats, countPendingIndex, type IndexStats } from '../src/stats.js';
import { sidecarPathFor } from '../src/sync/conversation-sync-state.js';
import Database from 'better-sqlite3';
import * as sqliteVec from 'sqlite-vec';

describe('stats command', () => {
  let testDir: string;
  let dbPath: string;

  beforeEach(() => {
    testDir = mkdtempSync(join(tmpdir(), 'episodic-memory-stats-test-'));
    dbPath = join(testDir, 'test.db');
  });

  afterEach(() => {
    try {
      rmSync(testDir, { recursive: true, force: true });
    } catch (error) {
      // Ignore cleanup errors
    }
  });

  it('should return basic statistics for empty database', async () => {
    const stats = await getIndexStats(dbPath);

    expect(stats.totalConversations).toBe(0);
    expect(stats.conversationsWithSummaries).toBe(0);
    expect(stats.conversationsWithoutSummaries).toBe(0);
    expect(stats.totalExchanges).toBe(0);
  });

  it('should count conversations and exchanges', async () => {
    // Create and initialize database
    const db = new Database(dbPath);
    sqliteVec.load(db);

    db.exec(`
      CREATE TABLE exchanges (
        id TEXT PRIMARY KEY,
        project TEXT NOT NULL,
        timestamp TEXT NOT NULL,
        user_message TEXT NOT NULL,
        assistant_message TEXT NOT NULL,
        archive_path TEXT NOT NULL,
        line_start INTEGER NOT NULL,
        line_end INTEGER NOT NULL
      )
    `);

    // Insert test data
    db.prepare(`
      INSERT INTO exchanges (id, project, timestamp, user_message, assistant_message, archive_path, line_start, line_end)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run('id-1', 'test-project', '2025-10-01T12:00:00Z', 'Hello', 'Hi there', join(testDir, 'test.jsonl'), 1, 2);

    db.close();

    const stats = await getIndexStats(dbPath);

    expect(stats.totalConversations).toBe(1);
    expect(stats.totalExchanges).toBe(1);
    expect(stats.conversationsWithoutSummaries).toBe(1);
  });

  it('should track date range', async () => {
    const db = new Database(dbPath);
    sqliteVec.load(db);

    db.exec(`
      CREATE TABLE exchanges (
        id TEXT PRIMARY KEY,
        project TEXT NOT NULL,
        timestamp TEXT NOT NULL,
        user_message TEXT NOT NULL,
        assistant_message TEXT NOT NULL,
        archive_path TEXT NOT NULL,
        line_start INTEGER NOT NULL,
        line_end INTEGER NOT NULL
      )
    `);

    db.prepare(`
      INSERT INTO exchanges (id, project, timestamp, user_message, assistant_message, archive_path, line_start, line_end)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run('id-1', 'test-project', '2025-10-01T12:00:00Z', 'Hello', 'Hi', join(testDir, 'test.jsonl'), 1, 2);

    db.close();

    const stats = await getIndexStats(dbPath);

    expect(stats.dateRange).toBeDefined();
    expect(stats.dateRange?.earliest).toContain('2025-10-01');
    expect(stats.dateRange?.latest).toContain('2025-10-01');
  });

  it('should count projects', async () => {
    const db = new Database(dbPath);
    sqliteVec.load(db);

    db.exec(`
      CREATE TABLE exchanges (
        id TEXT PRIMARY KEY,
        project TEXT NOT NULL,
        timestamp TEXT NOT NULL,
        user_message TEXT NOT NULL,
        assistant_message TEXT NOT NULL,
        archive_path TEXT NOT NULL,
        line_start INTEGER NOT NULL,
        line_end INTEGER NOT NULL
      )
    `);

    // Insert conversations from different projects
    db.prepare(`
      INSERT INTO exchanges (id, project, timestamp, user_message, assistant_message, archive_path, line_start, line_end)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run('id-1', 'project-a', '2025-10-01T12:00:00Z', 'Hello', 'Hi', join(testDir, 'test1.jsonl'), 1, 2);

    db.prepare(`
      INSERT INTO exchanges (id, project, timestamp, user_message, assistant_message, archive_path, line_start, line_end)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run('id-2', 'project-b', '2025-10-01T12:00:00Z', 'Hello', 'Hi', join(testDir, 'test2.jsonl'), 1, 2);

    db.close();

    const stats = await getIndexStats(dbPath);

    expect(stats.projectCount).toBe(2);
    expect(stats.topProjects).toBeDefined();
    expect(stats.topProjects?.length).toBe(2);
  });

  // Most conversations without a summary will never get one: the summarizer's
  // own chats, or a transcript that is gone. Calling those pending reads as a
  // backlog that never shrinks.
  it('counts as waiting only the conversations a sync would summarize', async () => {
    const db = new Database(dbPath);
    db.exec(`CREATE TABLE exchanges (id TEXT PRIMARY KEY, project TEXT, timestamp TEXT, user_message TEXT,
      assistant_message TEXT, archive_path TEXT NOT NULL, line_start INTEGER, line_end INTEGER)`);
    const now = '2026-10-01T12:00:00Z';
    const add = (name: string, state?: object) => {
      const file = join(testDir, `${name}.jsonl`);
      db.prepare('INSERT INTO exchanges (id, project, timestamp, archive_path) VALUES (?, ?, ?, ?)').run(name, 'p', now, file);
      if (name !== 'gone') writeFileSync(file, '{}\n');
      if (state) writeFileSync(sidecarPathFor(file), JSON.stringify({ version: 2, lastUpdated: now, ...state }));
    };
    add('done', { kind: 'complete' });
    writeFileSync(join(testDir, 'done-summary.txt'), 'a summary');
    add('new');
    add('failed-once', { kind: 'poison', attempts: 1, lastError: 'x', lastAttempt: now });
    add('given-up', { kind: 'poison', attempts: 3, lastError: 'x', lastAttempt: now });
    add('own-chat', { kind: 'complete' });
    add('gone');
    // Summarized, then the chat went on: the next sync writes its summary again.
    add('grown', { kind: 'stale' });
    writeFileSync(join(testDir, 'grown-summary.txt'), 'an older summary');
    add('grown-given-up', { kind: 'poison', attempts: 3, lastError: 'x', lastAttempt: now });
    writeFileSync(join(testDir, 'grown-given-up-summary.txt'), 'an older summary');
    // Summarized before sidecars existed.
    add('legacy');
    writeFileSync(join(testDir, 'legacy-summary.txt'), 'a summary');
    db.close();

    const stats = await getIndexStats(dbPath);

    expect(stats.conversationsWithoutSummaries).toBe(5);
    expect(stats.conversationsWaiting).toBe(3);
    expect(stats.conversationsUpToDate).toBe(2);
    expect(formatStats(stats)).toMatch(/Waiting for a sync +3\n/);
  });

  describe('formatStats health lines', () => {
    const base: IndexStats = {
      totalConversations: 10,
      conversationsWithSummaries: 10,
      conversationsWithoutSummaries: 0,
      conversationsWaiting: 0,
      conversationsUpToDate: 10,
      totalExchanges: 50,
      projectCount: 1,
    };

    it('renders stale-embedding and poison lines when present', () => {
      const out = formatStats({ ...base, staleEmbeddings: 42, poisonConversations: 3 });
      expect(out).toContain('Stale embeddings   42 exchanges on an old model');
      expect(out).toContain('Permanently skipped 3 conversations');
      expect(out).toContain('EPISODIC_MEMORY_RETRY_ALL=1');
    });

    it('omits both lines when zero or undefined', () => {
      const out = formatStats({ ...base, staleEmbeddings: 0 });
      expect(out).not.toContain('Stale embeddings');
      expect(out).not.toContain('Permanently skipped');
    });

    it('shows how many archived transcripts are waiting to be indexed', () => {
      expect(formatStats({ ...base, pendingIndex: 0 })).toContain('✓  Waiting to index   0 (all archived transcripts indexed)');
      const out = formatStats({ ...base, pendingIndex: 4656 });
      expect(out).toContain('⚠  Waiting to index   4,656 transcripts');
      expect(out).toContain('episodic-memory sync');
    });
  });

  describe('countPendingIndex', () => {
    it('counts archived files with no indexed_files row or a newer mtime', () => {
      const archive = join(testDir, 'archive');
      mkdirSync(join(archive, 'p'), { recursive: true });
      const done = join(archive, 'p', 'done.jsonl');
      const changed = join(archive, 'p', 'changed.jsonl');
      const fresh = join(archive, 'p', 'fresh.jsonl');
      for (const f of [done, changed, fresh]) writeFileSync(f, '{}\n');
      utimesSync(done, new Date(1000_000), new Date(1000_000));
      utimesSync(changed, new Date(3000_000), new Date(3000_000));

      const db = new Database(dbPath);
      db.exec('CREATE TABLE indexed_files (archive_path TEXT PRIMARY KEY, mtime_ms REAL NOT NULL, exchange_count INTEGER NOT NULL)');
      db.prepare('INSERT INTO indexed_files VALUES (?, ?, 1)').run(done, 1000_000);
      db.prepare('INSERT INTO indexed_files VALUES (?, ?, 1)').run(changed, 2000_000);
      db.close();

      expect(countPendingIndex(archive, dbPath)).toBe(2);
    });

    it('returns undefined before the first sync creates indexed_files', () => {
      new Database(dbPath).close();
      expect(countPendingIndex(join(testDir, 'archive'), dbPath)).toBeUndefined();
    });
  });
});
