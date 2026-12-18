import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { parseSummary } from '../src/summary-index.js';
import { initDatabase } from '../src/db.js';
import { suppressConsole } from './test-utils.js';
import fs from 'fs';
import path from 'path';
import os from 'os';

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
