import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'cli', 'episodic-memory.js');

describe('episodic-memory index --summaries (real argv)', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'em-index-cli-'));
    fs.mkdirSync(path.join(dir, 'archive'));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function run(...args: string[]) {
    return spawnSync(process.execPath, [CLI, 'index', ...args], {
      encoding: 'utf-8',
      timeout: 120_000,
      env: {
        ...process.env,
        EPISODIC_MEMORY_CONFIG_DIR: dir,
        EPISODIC_MEMORY_DB_PATH: path.join(dir, 'db.sqlite'),
        TEST_ARCHIVE_DIR: path.join(dir, 'archive'),
        CLAUDE_CONFIG_DIR: path.join(dir, 'claude'),
        CODEX_HOME: path.join(dir, 'codex'),
      },
    });
  }

  it('reconciles the summary index and exits 0', () => {
    const result = run('--summaries');
    expect(result.stderr).not.toContain('cannot be combined');
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('summaries:');
  }, 130_000);

  it('rebuild leaves the conversations whose summary it deletes ready for a new one', () => {
    const project = path.join(dir, 'archive', 'proj');
    fs.mkdirSync(project);
    fs.writeFileSync(path.join(project, 'c.jsonl'), '');
    fs.writeFileSync(path.join(project, 'c-summary.txt'), 'a summary');
    fs.writeFileSync(path.join(project, 'c.sync.json'), '{"version":2,"kind":"complete","lastUpdated":"2026-12-01T00:00:00.000Z"}');
    const r = run('--rebuild', '--yes', '--no-summaries');
    expect(r.stdout).toContain('1 summary');
    expect(fs.readdirSync(project)).toEqual(['c.jsonl']);
  });

  it('refuses to combine --summaries with another flag', () => {
    const result = run('--cleanup', '--summaries');
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('--summaries cannot be combined with');
  }, 130_000);

  it('--resummarize --dry-run reports zero rows on an empty archive', () => {
    const result = run('--resummarize', '--since', '2026-12-01T00:00:00Z', '--dry-run');
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('0 conversations');
  }, 130_000);

  it('--resummarize says in one line that a sync is running', () => {
    const logs = path.join(dir, 'logs');
    fs.mkdirSync(logs);
    fs.writeFileSync(path.join(logs, 'episodic-memory-sync.lock'), JSON.stringify({ pid: process.pid, token: null }));
    const result = run('--resummarize', '--since', '2026-12-01T00:00:00Z');
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('sync is running');
    expect(result.stderr).not.toContain('    at ');
  }, 130_000);

  it('--resummarize accepts a project name that starts with a dash', () => {
    fs.mkdirSync(path.join(dir, 'archive', '-Users-me-app'));
    const result = run('--resummarize', '--since', '2026-12-01T00:00:00Z', '--project', '-Users-me-app', '--dry-run');
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
  }, 130_000);

  it.each([
    [['--resummarize']],
    [['--resummarize', '--since', 'yesterday']],
    [['--resummarize', '--since', '2026-12-01T00:00:00Z', '--limit', '0']],
    [['--resummarize', '--since', '2026-12-01T00:00:00Z', '--summaries']],
    [['--cleanup', '--resummarize', '--since', '2026-12-01T00:00:00Z']],
    [['--resummarize', '--since', '2026-12-01T00:00:00Z', '--project', 'nope']],
  ])('refuses bad --resummarize usage: %j', args => {
    const result = run(...args);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('episodic-memory index --resummarize');
  }, 130_000);
});
