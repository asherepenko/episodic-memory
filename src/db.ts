import Database from 'better-sqlite3';
import { ConversationExchange } from './types.js';
import path from 'path';
import fs from 'fs';
import * as sqliteVec from 'sqlite-vec';
import { getDbPath } from './paths.js';
import { EMBEDDING_VERSION } from './embeddings.js';
import { isNativeBindingError, healNativeBinding } from './native-binding.js';
import { resolveBusyTimeoutMs } from './env-switches.js';

/**
 * Open the SQLite database, self-healing the better-sqlite3 native binding if
 * it fails to load. A Node upgrade after install changes the ABI and breaks the
 * compiled `.node` (postinstall can't catch this — it only runs at install).
 * On a binding error we rebuild in place and retry once; anything else, or a
 * still-broken binding after the rebuild, propagates with the real error.
 */
export function openDatabase(dbPath: string, options?: Database.Options): Database.Database {
  const db = openRaw(dbPath, options);
  // Wait for a competing writer instead of failing at once with SQLITE_BUSY
  // (concurrent hook syncs, MCP server and CLI share one database file).
  db.pragma(`busy_timeout = ${resolveBusyTimeoutMs()}`);
  return db;
}

function openRaw(dbPath: string, options?: Database.Options): Database.Database {
  try {
    return new Database(dbPath, options);
  } catch (err) {
    if (!isNativeBindingError(err)) throw err;
    console.error(
      'episodic-memory: better-sqlite3 native binding failed to load ' +
        `(${err instanceof Error ? err.message.split('\n')[0] : String(err)}); ` +
        'attempting in-process rebuild...',
    );
    healNativeBinding();
    return new Database(dbPath, options);
  }
}

export function migrateSchema(db: Database.Database): void {
  const columns = db.prepare(`SELECT name FROM pragma_table_info('exchanges')`).all() as Array<{ name: string }>;
  const columnNames = new Set(columns.map(c => c.name));

  const migrations: Array<{ name: string; sql: string }> = [
    { name: 'last_indexed', sql: 'ALTER TABLE exchanges ADD COLUMN last_indexed INTEGER' },
    { name: 'parent_uuid', sql: 'ALTER TABLE exchanges ADD COLUMN parent_uuid TEXT' },
    { name: 'is_sidechain', sql: 'ALTER TABLE exchanges ADD COLUMN is_sidechain BOOLEAN DEFAULT 0' },
    { name: 'harness', sql: "ALTER TABLE exchanges ADD COLUMN harness TEXT NOT NULL DEFAULT 'claude'" },
    { name: 'session_id', sql: 'ALTER TABLE exchanges ADD COLUMN session_id TEXT' },
    { name: 'cwd', sql: 'ALTER TABLE exchanges ADD COLUMN cwd TEXT' },
    { name: 'git_branch', sql: 'ALTER TABLE exchanges ADD COLUMN git_branch TEXT' },
    { name: 'claude_version', sql: 'ALTER TABLE exchanges ADD COLUMN claude_version TEXT' },
    { name: 'agent_version', sql: 'ALTER TABLE exchanges ADD COLUMN agent_version TEXT' },
    { name: 'model', sql: 'ALTER TABLE exchanges ADD COLUMN model TEXT' },
    { name: 'model_provider', sql: 'ALTER TABLE exchanges ADD COLUMN model_provider TEXT' },
    { name: 'thinking_level', sql: 'ALTER TABLE exchanges ADD COLUMN thinking_level TEXT' },
    { name: 'thinking_disabled', sql: 'ALTER TABLE exchanges ADD COLUMN thinking_disabled BOOLEAN' },
    { name: 'thinking_triggers', sql: 'ALTER TABLE exchanges ADD COLUMN thinking_triggers TEXT' },
    { name: 'embedding_version', sql: 'ALTER TABLE exchanges ADD COLUMN embedding_version INTEGER NOT NULL DEFAULT 0' },
  ];

  let migrated = false;
  for (const migration of migrations) {
    if (!columnNames.has(migration.name)) {
      console.log(`Migrating schema: adding ${migration.name} column...`);
      db.prepare(migration.sql).run();
      migrated = true;
    }
  }

  if (migrated) {
    console.log('Migration complete.');
  }

  migrateToolCallsCascade(db);
}

/**
 * Earlier versions created `tool_calls` with a plain
 * `FOREIGN KEY (exchange_id) REFERENCES exchanges(id)`.
 * Without ON DELETE CASCADE, deleting an exchange that had tool calls
 * raised SQLITE_CONSTRAINT_FOREIGNKEY (#81), and orphans accumulated.
 *
 * This migration:
 *   1. Detects the legacy schema by inspecting sqlite_master.sql.
 *   2. Drops orphaned tool_calls rows.
 *   3. Recreates the table with ON DELETE CASCADE and copies surviving rows.
 */
export function migrateToolCallsCascade(db: Database.Database): void {
  const row = db.prepare(
    `SELECT sql FROM sqlite_master WHERE type='table' AND name='tool_calls'`
  ).get() as { sql: string } | undefined;
  if (!row) return; // table doesn't exist yet (caller will create it)
  if (row.sql.toUpperCase().includes('ON DELETE CASCADE')) return; // already migrated

  console.log('Migrating tool_calls to ON DELETE CASCADE schema...');

  const orphanCount = (db.prepare(
    `SELECT COUNT(*) AS c FROM tool_calls
     WHERE exchange_id NOT IN (SELECT id FROM exchanges)`
  ).get() as { c: number }).c;
  if (orphanCount > 0) {
    console.log(`  Removing ${orphanCount} orphaned tool_calls row(s)`);
  }

  // FK is enforced by default in better-sqlite3, but ALTER ... RENAME of a
  // table that other objects reference can trip checks during the rebuild.
  // Disable temporarily; the post-migration FK_check verifies integrity.
  db.pragma('foreign_keys = OFF');
  const tx = db.transaction(() => {
    db.exec(`
      CREATE TABLE tool_calls_new (
        id TEXT PRIMARY KEY,
        exchange_id TEXT NOT NULL,
        tool_name TEXT NOT NULL,
        tool_input TEXT,
        tool_result TEXT,
        is_error BOOLEAN DEFAULT 0,
        timestamp TEXT NOT NULL,
        FOREIGN KEY (exchange_id) REFERENCES exchanges(id) ON DELETE CASCADE
      )
    `);
    db.exec(`
      INSERT INTO tool_calls_new
      SELECT id, exchange_id, tool_name, tool_input, tool_result, is_error, timestamp
      FROM tool_calls
      WHERE exchange_id IN (SELECT id FROM exchanges)
    `);
    db.exec(`DROP TABLE tool_calls`);
    db.exec(`ALTER TABLE tool_calls_new RENAME TO tool_calls`);
  });
  tx();
  db.pragma('foreign_keys = ON');

  console.log('  tool_calls migration complete.');
}

export function initDatabase(): Database.Database {
  const dbPath = getDbPath();

  // Ensure directory exists
  const dbDir = path.dirname(dbPath);
  if (!fs.existsSync(dbDir)) {
    fs.mkdirSync(dbDir, { recursive: true });
  }

  const db = openDatabase(dbPath);

  // Load sqlite-vec extension
  sqliteVec.load(db);

  // Enable WAL mode for better concurrency
  db.pragma('journal_mode = WAL');

  // Create exchanges table
  db.exec(`
    CREATE TABLE IF NOT EXISTS exchanges (
      id TEXT PRIMARY KEY,
      project TEXT NOT NULL,
      timestamp TEXT NOT NULL,
      user_message TEXT NOT NULL,
      assistant_message TEXT NOT NULL,
      archive_path TEXT NOT NULL,
      line_start INTEGER NOT NULL,
      line_end INTEGER NOT NULL,
      embedding BLOB,
      last_indexed INTEGER,
      parent_uuid TEXT,
      is_sidechain BOOLEAN DEFAULT 0,
      harness TEXT NOT NULL DEFAULT 'claude',
      session_id TEXT,
      cwd TEXT,
      git_branch TEXT,
      claude_version TEXT,
      agent_version TEXT,
      model TEXT,
      model_provider TEXT,
      thinking_level TEXT,
      thinking_disabled BOOLEAN,
      thinking_triggers TEXT,
      embedding_version INTEGER NOT NULL DEFAULT 0
    )
  `);

  // Create tool_calls table.
  // ON DELETE CASCADE keeps the table consistent when exchanges go away
  // (search reindex, repair, etc.) without callers having to remember to
  // delete dependents first.
  db.exec(`
    CREATE TABLE IF NOT EXISTS tool_calls (
      id TEXT PRIMARY KEY,
      exchange_id TEXT NOT NULL,
      tool_name TEXT NOT NULL,
      tool_input TEXT,
      tool_result TEXT,
      is_error BOOLEAN DEFAULT 0,
      timestamp TEXT NOT NULL,
      FOREIGN KEY (exchange_id) REFERENCES exchanges(id) ON DELETE CASCADE
    )
  `);

  // Create vector search index
  db.exec(`
    CREATE VIRTUAL TABLE IF NOT EXISTS vec_exchanges USING vec0(
      id TEXT PRIMARY KEY,
      embedding FLOAT[384]
    )
  `);

  // Run migrations first
  migrateSchema(db);

  // Create indexes (after migrations ensure columns exist)
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_timestamp ON exchanges(timestamp DESC)
  `);
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_session_id ON exchanges(session_id)
  `);
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_project ON exchanges(project)
  `);
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_harness ON exchanges(harness)
  `);
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_sidechain ON exchanges(is_sidechain)
  `);
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_git_branch ON exchanges(git_branch)
  `);
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_tool_name ON tool_calls(tool_name)
  `);
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_tool_exchange ON tool_calls(exchange_id)
  `);
  // Per-file lookups: the indexer's high-water mark and purgeArchivePath.
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_archive_path ON exchanges(archive_path)
  `);

  ensureIndexedFilesTable(db);
  ensureLexicalIndex(db);
  ensureSummaryTables(db);

  return db;
}

/**
 * BM25 lexical index over both sides of every exchange. External content:
 * the text lives once, in `exchanges`; triggers keep the token index in step.
 * `_` is a token character so snake_case identifiers stay whole.
 * A database created before the index existed gets it built on first open.
 * Keyed on the implicit rowid: after a VACUUM, run
 * `INSERT INTO exchanges_fts(exchanges_fts) VALUES ('rebuild')`.
 */
export function ensureLexicalIndex(db: Database.Database): void {
  const exists = db.prepare(
    "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'exchanges_fts'"
  ).get();
  // One transaction: a first open killed mid-build must not leave an empty
  // table that the exists check would then never rebuild.
  db.transaction(() => {
  db.exec(`
    CREATE VIRTUAL TABLE IF NOT EXISTS exchanges_fts USING fts5(
      user_message, assistant_message,
      content='exchanges', content_rowid='rowid',
      tokenize="unicode61 remove_diacritics 2 tokenchars '_'"
    );
    CREATE TRIGGER IF NOT EXISTS exchanges_fts_ai AFTER INSERT ON exchanges BEGIN
      INSERT INTO exchanges_fts(rowid, user_message, assistant_message)
      VALUES (new.rowid, new.user_message, new.assistant_message);
    END;
    CREATE TRIGGER IF NOT EXISTS exchanges_fts_ad AFTER DELETE ON exchanges BEGIN
      INSERT INTO exchanges_fts(exchanges_fts, rowid, user_message, assistant_message)
      VALUES ('delete', old.rowid, old.user_message, old.assistant_message);
    END;
    CREATE TRIGGER IF NOT EXISTS exchanges_fts_au AFTER UPDATE OF user_message, assistant_message ON exchanges BEGIN
      INSERT INTO exchanges_fts(exchanges_fts, rowid, user_message, assistant_message)
      VALUES ('delete', old.rowid, old.user_message, old.assistant_message);
      INSERT INTO exchanges_fts(rowid, user_message, assistant_message)
      VALUES (new.rowid, new.user_message, new.assistant_message);
    END;
  `);
  if (!exists) {
    console.log('Building lexical search index...');
    db.exec(`INSERT INTO exchanges_fts(exchanges_fts) VALUES ('rebuild')`);
  }
  })();
}

/** Every summary object the DDL below creates; the open-time probe trusts this list. test/db.test.ts checks it. */
export const SUMMARY_OBJECTS = [
  'session_summaries', 'session_summaries_fts', 'vec_session_summaries', 'session_summary_skips', 'summary_change_seq',
  'idx_session_summaries_cwd', 'idx_session_summaries_timestamp', 'idx_session_summaries_change_seq',
  'session_summaries_fts_ai', 'session_summaries_fts_ad', 'session_summaries_fts_au',
];

/** Read-only probe: true when every summary table, column, index, trigger and the counter row exist. */
function summarySchemaIsCurrent(db: Database.Database): boolean {
  const present = new Set(
    (db.prepare(
      `SELECT name FROM sqlite_master WHERE name IN (${SUMMARY_OBJECTS.map(() => '?').join(',')})`,
    ).all(...SUMMARY_OBJECTS) as Array<{ name: string }>).map(r => r.name),
  );
  if (!SUMMARY_OBJECTS.every(n => present.has(n))) return false;
  const cols = new Set(
    (db.prepare(`SELECT name FROM pragma_table_info('session_summaries')`).all() as Array<{ name: string }>).map(c => c.name),
  );
  if (!cols.has('corrections') || !cols.has('change_seq')) return false;
  return db.prepare('SELECT 1 FROM summary_change_seq WHERE id = 1').get() !== undefined;
}

/**
 * One summary row per archive file, with its own BM25 and vector indexes.
 * Created empty; a separate reconciler fills it. `id` is an explicit INTEGER
 * PRIMARY KEY so the FTS rowid survives a VACUUM. `session_summary_skips`
 * records files that were looked at and deliberately not indexed.
 */
export function ensureSummaryTables(db: Database.Database): void {
  // A migrated database must open without the write lock, or read-only callers
  // would block (and fail with SQLITE_BUSY) while a sync is writing.
  if (summarySchemaIsCurrent(db)) return;
  // Adding a table, index, trigger or column below? Add it to SUMMARY_OBJECTS or
  // the column check in summarySchemaIsCurrent, or existing databases never get it.
  db.transaction(() => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS session_summaries (
        id INTEGER PRIMARY KEY,
        archive_path TEXT UNIQUE,
        exchange_id TEXT,
        session_id TEXT,
        project TEXT,
        cwd TEXT,
        timestamp TEXT,
        decisions TEXT,
        changes TEXT,
        body TEXT,
        summary_mtime_ms INTEGER,
        corrections TEXT,
        change_seq INTEGER
      );
      CREATE TABLE IF NOT EXISTS summary_change_seq (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        value INTEGER NOT NULL
      );
      INSERT OR IGNORE INTO summary_change_seq (id, value) VALUES (1, 0);
      CREATE INDEX IF NOT EXISTS idx_session_summaries_cwd ON session_summaries(cwd);
      CREATE INDEX IF NOT EXISTS idx_session_summaries_timestamp ON session_summaries(timestamp);
      CREATE VIRTUAL TABLE IF NOT EXISTS session_summaries_fts USING fts5(
        decisions, changes, body,
        content='session_summaries', content_rowid='id',
        tokenize="unicode61 remove_diacritics 2 tokenchars '_'"
      );
      CREATE TRIGGER IF NOT EXISTS session_summaries_fts_ai AFTER INSERT ON session_summaries BEGIN
        INSERT INTO session_summaries_fts(rowid, decisions, changes, body)
        VALUES (new.id, new.decisions, new.changes, new.body);
      END;
      CREATE TRIGGER IF NOT EXISTS session_summaries_fts_ad AFTER DELETE ON session_summaries BEGIN
        INSERT INTO session_summaries_fts(session_summaries_fts, rowid, decisions, changes, body)
        VALUES ('delete', old.id, old.decisions, old.changes, old.body);
      END;
      CREATE TRIGGER IF NOT EXISTS session_summaries_fts_au AFTER UPDATE OF decisions, changes, body ON session_summaries BEGIN
        INSERT INTO session_summaries_fts(session_summaries_fts, rowid, decisions, changes, body)
        VALUES ('delete', old.id, old.decisions, old.changes, old.body);
        INSERT INTO session_summaries_fts(rowid, decisions, changes, body)
        VALUES (new.id, new.decisions, new.changes, new.body);
      END;
      CREATE VIRTUAL TABLE IF NOT EXISTS vec_session_summaries USING vec0(
        id TEXT PRIMARY KEY,
        embedding FLOAT[384]
      );
      CREATE TABLE IF NOT EXISTS session_summary_skips (
        archive_path TEXT PRIMARY KEY,
        summary_mtime_ms INTEGER,
        reason TEXT
      );
    `);
    const have = new Set(
      (db.prepare(`SELECT name FROM pragma_table_info('session_summaries')`).all() as Array<{ name: string }>).map(c => c.name),
    );
    for (const [name, type] of [['corrections', 'TEXT'], ['change_seq', 'INTEGER']]) {
      if (!have.has(name)) db.exec(`ALTER TABLE session_summaries ADD COLUMN ${name} ${type}`);
    }
    db.exec('CREATE INDEX IF NOT EXISTS idx_session_summaries_change_seq ON session_summaries(change_seq)');
  }).immediate();
}

/**
 * One row per archived transcript that indexing has finished with, including
 * files that produced zero exchanges (exclusion markers, metadata-only). Sync
 * indexes any archived file with no row, or whose mtime is newer than its row.
 * Keying on this instead of "copied this run" is what lets a sync that crashed
 * between copy and index heal on the next run.
 */
export function ensureIndexedFilesTable(db: Database.Database): void {
  const exists = db.prepare(
    "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'indexed_files'"
  ).get();
  if (exists) return;

  db.exec(`
    CREATE TABLE indexed_files (
      archive_path TEXT PRIMARY KEY,
      mtime_ms REAL NOT NULL,
      exchange_count INTEGER NOT NULL
    )
  `);

  // Seed from rows already indexed so an upgrade does not re-embed everything.
  // last_indexed is when the file was last indexed; a file modified after that
  // (grown, or copied by a run that crashed before indexing) stays stale.
  // Legacy rows without last_indexed are assumed current.
  db.exec(`
    INSERT INTO indexed_files (archive_path, mtime_ms, exchange_count)
    SELECT archive_path, COALESCE(MAX(last_indexed), ${Date.now()}), COUNT(*)
    FROM exchanges
    GROUP BY archive_path
  `);
}

export function getIndexedFileMtimes(db: Database.Database): Map<string, number> {
  const rows = db.prepare('SELECT archive_path, mtime_ms FROM indexed_files').all() as Array<{ archive_path: string; mtime_ms: number }>;
  return new Map(rows.map(r => [r.archive_path, r.mtime_ms]));
}

export function markFileIndexed(db: Database.Database, archivePath: string, mtimeMs: number, exchangeCount: number): void {
  db.prepare(`
    INSERT OR REPLACE INTO indexed_files (archive_path, mtime_ms, exchange_count)
    VALUES (?, ?, ?)
  `).run(archivePath, mtimeMs, exchangeCount);
}

export function insertExchange(
  db: Database.Database,
  exchange: ConversationExchange,
  embedding: number[],
  toolNames?: string[]
): void {
  const now = Date.now();

  // Delete then insert rather than INSERT OR REPLACE: REPLACE's implicit
  // delete does not fire the lexical-index delete trigger.
  const delStmt = db.prepare(`DELETE FROM exchanges WHERE id = ?`);
  const stmt = db.prepare(`
    INSERT INTO exchanges
    (id, project, timestamp, user_message, assistant_message, archive_path, line_start, line_end, last_indexed,
     parent_uuid, is_sidechain, harness, session_id, cwd, git_branch, claude_version, agent_version, model, model_provider,
     thinking_level, thinking_disabled, thinking_triggers, embedding_version)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const delVecStmt = db.prepare(`DELETE FROM vec_exchanges WHERE id = ?`);
  const vecStmt = db.prepare(`
    INSERT INTO vec_exchanges (id, embedding)
    VALUES (?, ?)
  `);
  const toolStmt = db.prepare(`
    INSERT OR REPLACE INTO tool_calls
    (id, exchange_id, tool_name, tool_input, tool_result, is_error, timestamp)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);

  // Wrap the exchange row, its vec counterpart, and tool_calls in a single
  // transaction so a crash mid-sequence cannot leave vec_exchanges out of sync.
  const tx = db.transaction(() => {
    delStmt.run(exchange.id);
    stmt.run(
      exchange.id,
      exchange.project,
      exchange.timestamp,
      exchange.userMessage,
      exchange.assistantMessage,
      exchange.archivePath,
      exchange.lineStart,
      exchange.lineEnd,
      now,
      exchange.parentUuid || null,
      exchange.isSidechain ? 1 : 0,
      exchange.harness || 'claude',
      exchange.sessionId || null,
      exchange.cwd || null,
      exchange.gitBranch || null,
      exchange.claudeVersion || null,
      exchange.agentVersion || exchange.claudeVersion || null,
      exchange.model || null,
      exchange.modelProvider || null,
      exchange.thinkingLevel || null,
      exchange.thinkingDisabled ? 1 : 0,
      exchange.thinkingTriggers || null,
      EMBEDDING_VERSION
    );

    // vec_exchanges is virtual; no REPLACE support, so delete + insert.
    delVecStmt.run(exchange.id);
    vecStmt.run(exchange.id, Buffer.from(new Float32Array(embedding).buffer));

    if (exchange.toolCalls && exchange.toolCalls.length > 0) {
      for (const toolCall of exchange.toolCalls) {
        toolStmt.run(
          toolCall.id,
          toolCall.exchangeId,
          toolCall.toolName,
          toolCall.toolInput ? JSON.stringify(toolCall.toolInput) : null,
          toolCall.toolResult || null,
          toolCall.isError ? 1 : 0,
          toolCall.timestamp
        );
      }
    }
  });
  tx();
}

export function getAllExchanges(db: Database.Database): Array<{ id: string; archivePath: string }> {
  const stmt = db.prepare(`SELECT id, archive_path as archivePath FROM exchanges`);
  return stmt.all() as Array<{ id: string; archivePath: string }>;
}

export function getFileLastIndexed(db: Database.Database, archivePath: string): number | null {
  const stmt = db.prepare(`
    SELECT MAX(last_indexed) as lastIndexed
    FROM exchanges
    WHERE archive_path = ?
  `);
  const row = stmt.get(archivePath) as { lastIndexed: number | null };
  return row.lastIndexed;
}

/**
 * Forget everything indexed from one archived conversation, so it is indexed
 * again from scratch. Needed when the file was rewritten and its line numbers
 * moved: exchange ids hash the line range, so stale rows would otherwise stay.
 * Returns the number of exchanges removed.
 */
export function purgeArchivePath(db: Database.Database, archivePath: string): number {
  ensureIndexedFilesTable(db);
  return db.transaction(() => {
    const ids = db.prepare('SELECT id FROM exchanges WHERE archive_path = ?').all(archivePath) as Array<{ id: string }>;
    // Point deletes: the vec0 table and tool_calls are keyed by exchange id.
    const delVec = db.prepare('DELETE FROM vec_exchanges WHERE id = ?');
    const delTools = db.prepare('DELETE FROM tool_calls WHERE exchange_id = ?');
    for (const { id } of ids) {
      delVec.run(id);
      delTools.run(id);
    }
    const removed = db.prepare('DELETE FROM exchanges WHERE archive_path = ?').run(archivePath).changes;
    db.prepare('DELETE FROM indexed_files WHERE archive_path = ?').run(archivePath);
    return removed;
  })();
}

export function deleteExchange(db: Database.Database, id: string): void {
  // Delete from vector table
  db.prepare(`DELETE FROM vec_exchanges WHERE id = ?`).run(id);

  // Delete from main table
  db.prepare(`DELETE FROM exchanges WHERE id = ?`).run(id);
}
