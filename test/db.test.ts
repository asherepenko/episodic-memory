import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { initDatabase, migrateSchema, insertExchange, SUMMARY_OBJECTS } from '../src/db.js';
import { ConversationExchange } from '../src/types.js';
import { suppressConsole } from './test-utils.js';
import fs from 'fs';
import path from 'path';
import os from 'os';
import Database from 'better-sqlite3';

// Suppress console output for clean test runs
const restoreConsole = suppressConsole();

describe('database migration', () => {
  const testDir = path.join(os.tmpdir(), 'db-migration-test-' + Date.now());
  const dbPath = path.join(testDir, 'test.db');

  beforeEach(() => {
    fs.mkdirSync(testDir, { recursive: true });
    process.env.TEST_DB_PATH = dbPath;
  });

  afterEach(() => {
    delete process.env.TEST_DB_PATH;
    fs.rmSync(testDir, { recursive: true, force: true });
  });

  it('adds last_indexed column to existing database', () => {
    // Create a database with old schema (no last_indexed)
    const db = new Database(dbPath);
    db.exec(`
      CREATE TABLE exchanges (
        id TEXT PRIMARY KEY,
        project TEXT NOT NULL,
        timestamp TEXT NOT NULL,
        user_message TEXT NOT NULL,
        assistant_message TEXT NOT NULL,
        archive_path TEXT NOT NULL,
        line_start INTEGER NOT NULL,
        line_end INTEGER NOT NULL,
        embedding BLOB
      )
    `);

    // Verify column doesn't exist
    const columnsBefore = db.prepare(`PRAGMA table_info(exchanges)`).all();
    const hasLastIndexedBefore = columnsBefore.some((col: any) => col.name === 'last_indexed');
    expect(hasLastIndexedBefore).toBe(false);

    db.close();

    // Run migration
    const migratedDb = initDatabase();

    // Verify column now exists
    const columnsAfter = migratedDb.prepare(`PRAGMA table_info(exchanges)`).all();
    const hasLastIndexedAfter = columnsAfter.some((col: any) => col.name === 'last_indexed');
    expect(hasLastIndexedAfter).toBe(true);

    migratedDb.close();
  });

  it('handles existing last_indexed column gracefully', () => {
    // Create database with migration already applied
    const db = initDatabase();

    // Run migration again - should not error
    expect(() => migrateSchema(db)).not.toThrow();

    db.close();
  });
});

describe('insertExchange with last_indexed', () => {
  const testDir = path.join(os.tmpdir(), 'insert-test-' + Date.now());
  const dbPath = path.join(testDir, 'test.db');

  beforeEach(() => {
    fs.mkdirSync(testDir, { recursive: true });
    process.env.TEST_DB_PATH = dbPath;
  });

  afterEach(() => {
    delete process.env.TEST_DB_PATH;
    fs.rmSync(testDir, { recursive: true, force: true });
  });

  it('sets last_indexed timestamp when inserting exchange', () => {
    const db = initDatabase();

    const exchange: ConversationExchange = {
      id: 'test-id-1',
      project: 'test-project',
      timestamp: '2024-01-01T00:00:00Z',
      userMessage: 'Hello',
      assistantMessage: 'Hi there!',
      archivePath: '/test/path.jsonl',
      lineStart: 1,
      lineEnd: 2
    };

    const beforeInsert = Date.now();
    // Create proper 384-dimensional embedding
    const embedding = new Array(384).fill(0.1);
    insertExchange(db, exchange, embedding);
    const afterInsert = Date.now();

    // Query the exchange
    const row = db.prepare(`SELECT last_indexed FROM exchanges WHERE id = ?`).get('test-id-1') as any;

    expect(row.last_indexed).toBeDefined();
    expect(row.last_indexed).toBeGreaterThanOrEqual(beforeInsert);
    expect(row.last_indexed).toBeLessThanOrEqual(afterInsert);

    db.close();
  });
});

describe('summary corrections columns', () => {
  const testDir = path.join(os.tmpdir(), 'db-corrections-test-' + Date.now());
  const dbPath = path.join(testDir, 'test.db');
  const cols = (db: Database.Database) =>
    (db.prepare(`SELECT name FROM pragma_table_info('session_summaries')`).all() as Array<{ name: string }>).map(c => c.name);

  beforeEach(() => {
    fs.mkdirSync(testDir, { recursive: true });
    process.env.TEST_DB_PATH = dbPath;
  });
  afterEach(() => {
    delete process.env.TEST_DB_PATH;
    fs.rmSync(testDir, { recursive: true, force: true });
  });

  it('corrections: fresh database has the columns, the index and one counter row', () => {
    const db = initDatabase();
    expect(cols(db)).toEqual(expect.arrayContaining(['corrections', 'change_seq']));
    const idx = db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='idx_session_summaries_change_seq'").get();
    expect(idx).toBeTruthy();
    expect(db.prepare('SELECT id, value FROM summary_change_seq').all()).toEqual([{ id: 1, value: 0 }]);
    const fts = (db.prepare(`SELECT name FROM pragma_table_info('session_summaries_fts')`).all() as Array<{ name: string }>).map(c => c.name);
    expect(fts).toEqual(['decisions', 'changes', 'body']);
    db.close();
  });

  it('corrections: old-shape table gains both columns once and survives a second init', () => {
    const old = new Database(dbPath);
    old.exec(`CREATE TABLE session_summaries (
      id INTEGER PRIMARY KEY, archive_path TEXT UNIQUE, exchange_id TEXT, session_id TEXT, project TEXT,
      cwd TEXT, timestamp TEXT, decisions TEXT, changes TEXT, body TEXT, summary_mtime_ms INTEGER)`);
    old.close();
    initDatabase().close();
    const db = initDatabase();
    const names = cols(db);
    expect(names.filter(n => n === 'corrections')).toHaveLength(1);
    expect(names.filter(n => n === 'change_seq')).toHaveLength(1);
    expect(db.prepare('SELECT id, value FROM summary_change_seq').all()).toEqual([{ id: 1, value: 0 }]);
    db.close();
  });

  it('corrections: fresh database has the timestamp index', () => {
    const db = initDatabase();
    expect(db.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name='idx_session_summaries_timestamp'").get()).toBeTruthy();
    db.close();
  });

  it('corrections: old-shape table gains the timestamp index', () => {
    const old = new Database(dbPath);
    old.exec(`CREATE TABLE session_summaries (
      id INTEGER PRIMARY KEY, archive_path TEXT UNIQUE, exchange_id TEXT, session_id TEXT, project TEXT,
      cwd TEXT, timestamp TEXT, decisions TEXT, changes TEXT, body TEXT, summary_mtime_ms INTEGER)`);
    old.close();
    const db = initDatabase();
    expect(db.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name='idx_session_summaries_timestamp'").get()).toBeTruthy();
    db.close();
  });

  it('open lock: a fully migrated database opens while another connection holds the write lock', () => {
    initDatabase().close();
    const holder = new Database(dbPath);
    holder.pragma('busy_timeout = 50');
    holder.exec('BEGIN IMMEDIATE');
    const saved = process.env.EPISODIC_MEMORY_BUSY_TIMEOUT_MS;
    process.env.EPISODIC_MEMORY_BUSY_TIMEOUT_MS = '200';
    try {
      const db = initDatabase();
      expect(db.prepare('SELECT value FROM summary_change_seq WHERE id = 1').get()).toEqual({ value: 0 });
      db.close();
    } finally {
      if (saved === undefined) delete process.env.EPISODIC_MEMORY_BUSY_TIMEOUT_MS;
      else process.env.EPISODIC_MEMORY_BUSY_TIMEOUT_MS = saved;
      holder.exec('ROLLBACK');
      holder.close();
    }
  });

  it('probe list: SUMMARY_OBJECTS names every summary object the DDL creates', () => {
    const db = initDatabase();
    const names = (db.prepare(`SELECT name, type FROM sqlite_master
      WHERE (name LIKE '%summar%') AND name NOT LIKE 'sqlite_autoindex%'`).all() as Array<{ name: string; type: string }>)
      // FTS5 and vec0 shadow tables belong to their virtual table.
      .filter(o => !(o.type === 'table' && /^(session_summaries_fts|vec_session_summaries)_/.test(o.name)))
      .map(o => o.name).sort();
    db.close();
    expect(names).toEqual([...SUMMARY_OBJECTS].sort());
  });

  it('partial repair: a migrated database missing one trigger and one index gets both back', () => {
    const first = initDatabase();
    first.exec('DROP TRIGGER session_summaries_fts_au; DROP INDEX idx_session_summaries_timestamp');
    first.close();
    const db = initDatabase();
    const present = (db.prepare(`SELECT name FROM sqlite_master
      WHERE name IN ('session_summaries_fts_au', 'idx_session_summaries_timestamp')`).all() as Array<{ name: string }>)
      .map(r => r.name).sort();
    db.close();
    expect(present).toEqual(['idx_session_summaries_timestamp', 'session_summaries_fts_au']);
  });
});
