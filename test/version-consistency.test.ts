import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { execFileSync } from 'child_process';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { VERSION } from '../src/version.js';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

function readJson(relPath: string): any {
  return JSON.parse(readFileSync(join(REPO_ROOT, relPath), 'utf-8'));
}

describe('version sources of truth', () => {
  // package.json is THE source. Every other version field must equal it.
  const pkg = readJson('package.json');

  it('VERSION constant in src/version.ts equals package.json version', () => {
    expect(VERSION).toBe(pkg.version);
  });

  it('src/version.ts is committed, so a fresh clone runs tests and tsc without a build', () => {
    // The repo has no node_modules/.bin, so vitest runs by path and npm's pretest hook never fires.
    expect(() => execFileSync('git', ['ls-files', '--error-unmatch', 'src/version.ts'], { cwd: REPO_ROOT, stdio: 'pipe' })).not.toThrow();
  });

  it('.claude-plugin/plugin.json version equals package.json version', () => {
    const plugin = readJson('.claude-plugin/plugin.json');
    expect(plugin.version).toBe(pkg.version);
  });

  it('.claude-plugin/marketplace.json plugins[0].version equals package.json version', () => {
    const marketplace = readJson('.claude-plugin/marketplace.json');
    expect(marketplace.plugins[0].version).toBe(pkg.version);
  });
});
