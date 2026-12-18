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
      },
    });
  }

  it('reconciles the summary index and exits 0', () => {
    const result = run('--summaries');
    expect(result.stderr).not.toContain('cannot be combined');
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('summaries:');
  }, 130_000);

  it('refuses to combine --summaries with another flag', () => {
    const result = run('--cleanup', '--summaries');
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('--summaries cannot be combined with');
  }, 130_000);
});
