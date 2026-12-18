import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawnSync } from 'child_process';
import { initDatabase } from '../src/db.js';
import { EMBEDDING_VERSION } from '../src/embeddings.js';
import { createUi, type Ui } from '../src/cli-ui.js';
import { renderSingleResults, renderMultiResults } from '../src/search-render.js';

const root = path.resolve(__dirname, '..');
const CLI = path.join(root, 'dist/cli/episodic-memory.js');

describe('search CLI output', () => {
  let dir: string;
  let env: Record<string, string>;
  const archive = (name: string) => path.join(dir, 'archive', 'proj', `${name}.jsonl`);

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'em-cli-out-'));
    env = {
      ...(process.env as Record<string, string>),
      TEST_DB_PATH: path.join(dir, 'test.db'),
      EPISODIC_MEMORY_CONFIG_DIR: path.join(dir, 'config'),
    };
    process.env.TEST_DB_PATH = env.TEST_DB_PATH;
    process.env.EPISODIC_MEMORY_CONFIG_DIR = env.EPISODIC_MEMORY_CONFIG_DIR;
    const db = initDatabase();
    const seed = (name: string, user: string, cwd: string, decisions?: string) => {
      fs.mkdirSync(path.dirname(archive(name)), { recursive: true });
      fs.writeFileSync(archive(name), '');
      const ts = '2026-01-01T00:00:00.000Z';
      db.prepare(`INSERT INTO exchanges (id, project, timestamp, user_message, assistant_message, archive_path,
        line_start, line_end, is_sidechain, session_id, cwd, embedding_version) VALUES (?, 'proj', ?, ?, 'ok', ?, 1, 2, 0, ?, ?, ?)`)
        .run(`ex-${name}`, ts, user, archive(name), `sess-${name}`, cwd, EMBEDDING_VERSION);
      if (!decisions) return;
      db.prepare(`INSERT INTO session_summaries (archive_path, exchange_id, session_id, project, cwd, timestamp, decisions, changes, body, summary_mtime_ms)
        VALUES (?, ?, ?, 'proj', ?, ?, ?, '', ?, 0)`)
        .run(archive(name), `ex-${name}`, `sess-${name}`, cwd, ts, decisions, decisions);
    };
    seed('inside', 'the flag -dash is tricky', '/r/dotfiles', 'Quote -dash after the double dash');
    seed('outside', '-dash -dash -dash -dash -dash', '/elsewhere', '-dash -dash -dash -dash');
    seed('outside2', '-dash -dash -dash', '/elsewhere2', '-dash -dash -dash');
    db.close();
    delete process.env.TEST_DB_PATH;
    delete process.env.EPISODIC_MEMORY_CONFIG_DIR;
  });

  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('cli: --repo and a dash-leading query after -- reach the scoped search (piped output)', () => {
    const res = spawnSync(process.execPath, [CLI, 'search', '--text', '--repo', '/r/dotfiles', '--limit', '1', '--', '-dash'], { env, encoding: 'utf-8', timeout: 60_000 });
    expect(res.status).toBe(0);
    expect(res.stdout.startsWith('Scope: /r/dotfiles and its worktrees\n')).toBe(true);
    expect(res.stdout).toContain('Found 1 relevant conversation');
    expect(res.stdout).toContain('inside.jsonl');
    expect(res.stdout).not.toContain('outside.jsonl');
    expect(res.stdout).toContain('   Decisions:\n   - Quote -dash after the double dash\n');
  });

  it('cli: the TTY renderer prints the Scope line before the heading and the Decisions lines', () => {
    const exchange = { id: 'e', project: 'proj', timestamp: '2026-01-01T00:00:00.000Z', userMessage: 'u', assistantMessage: 'a', archivePath: '/a/b.jsonl', lineStart: 1, lineEnd: 2 };
    const single = [{ exchange, similarity: 0.5, snippet: 'a snippet', decisions: ['Quote -dash after the double dash'] }];
    const multi = [{ exchange, snippet: 'a snippet', decisions: ['Quote -dash after the double dash'], conceptSimilarities: [0.5, 0.6], averageSimilarity: 0.55 }];

    for (const [label, draw] of [
      ['single', (ui: Ui) => renderSingleResults(ui, single as never, '-dash', '/r/dotfiles')],
      ['multi', (ui: Ui) => renderMultiResults(ui, multi as never, ['a', 'b'], '/r/dotfiles')],
    ] as const) {
      const chunks: string[] = [];
      const sink = { write: (c: string) => { chunks.push(c); return true; }, isTTY: false } as never;
      draw(createUi({ out: sink, live: { write: () => true, isTTY: false } as never, color: false }));
      const lines = chunks.join('').split('\n').map(l => l.trimEnd()).filter(Boolean);
      expect(lines[0], label).toBe('  Scope: /r/dotfiles and its worktrees');
      const at = lines.findIndex(l => l.trim() === 'Decisions:');
      expect(at, label).toBeGreaterThan(1);
      expect(lines[at + 1].trim(), label).toBe('- Quote -dash after the double dash');
    }

    const chunks: string[] = [];
    const sink = { write: (c: string) => { chunks.push(c); return true; }, isTTY: false } as never;
    renderSingleResults(createUi({ out: sink, live: { write: () => true, isTTY: false } as never, color: false }), single as never, 'q');
    expect(chunks.join('')).not.toContain('Scope:');
  });
});
