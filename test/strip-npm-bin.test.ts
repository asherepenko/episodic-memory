import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

// @ts-expect-error - plain .mjs module, deliberately untyped so it stays
// loadable with only Node builtins when dist/ is missing.
import { removeNpmBinShims } from '../scripts/strip-npm-bin.mjs';

// Codex fingerprints the whole plugin root to decide hook trust
// (codex-rs/hooks/src/engine/plugin_fingerprint.rs). That walk rejects any
// entry that is neither a regular file nor a directory, and npm's
// node_modules/.bin is made of symlinks. One of them fails every hook with
// "unsupported plugin entry type: .../node_modules/.bin/<first-link>". Nothing
// in the plugin runs those shims, so postinstall removes them.

const temps: string[] = [];

function makeRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'em-strip-bin-'));
  temps.push(root);
  return root;
}

function* walk(dir: string): Generator<string> {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (lstatSync(path).isDirectory()) yield* walk(path);
    else yield path;
  }
}

afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

describe('removeNpmBinShims', () => {
  it('keeps every package.json script runnable without node_modules/.bin', async () => {
    const { default: pkg } = await import('../package.json', { with: { type: 'json' } });
    for (const script of Object.values(pkg.scripts)) {
      expect(script).not.toMatch(/(^|&&\s*|run\s+)(tsc|esbuild|vitest)(\s|$)/);
    }
  });

  it('removes the symlink shims npm creates in node_modules/.bin', () => {
    const root = makeRoot();
    const pkg = join(root, 'node_modules', 'marked', 'bin');
    mkdirSync(pkg, { recursive: true });
    writeFileSync(join(pkg, 'marked.js'), '#!/usr/bin/env node\n');
    const bin = join(root, 'node_modules', '.bin');
    mkdirSync(bin);
    symlinkSync(join('..', 'marked', 'bin', 'marked.js'), join(bin, 'marked'));
    writeFileSync(join(bin, 'tsc.cmd'), '@echo off\r\n');

    removeNpmBinShims(root);

    expect(existsSync(bin)).toBe(false);
    expect(existsSync(join(pkg, 'marked.js'))).toBe(true);
  });

  it('leaves a plugin tree with no symlinks for Codex to fingerprint', () => {
    const root = makeRoot();
    const bin = join(root, 'node_modules', '.bin');
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, 'target.js'), '');
    symlinkSync('target.js', join(bin, 'first-alphabetically'));

    removeNpmBinShims(root);

    for (const path of walk(root)) {
      expect(lstatSync(path).isSymbolicLink()).toBe(false);
    }
  });

  it('is a no-op when node_modules/.bin is absent', () => {
    const root = makeRoot();
    mkdirSync(join(root, 'node_modules', 'sqlite-vec'), { recursive: true });

    expect(() => removeNpmBinShims(root)).not.toThrow();
    expect(existsSync(join(root, 'node_modules', 'sqlite-vec'))).toBe(true);
  });

  it('never touches symlinks outside node_modules/.bin', () => {
    const root = makeRoot();
    const real = join(root, 'skills', 'search');
    mkdirSync(real, { recursive: true });
    mkdirSync(join(root, 'skills', 'linked'), { recursive: true });
    symlinkSync('../search', join(root, 'skills', 'linked', 'SKILL.md'));

    removeNpmBinShims(root);

    expect(lstatSync(join(root, 'skills', 'linked', 'SKILL.md')).isSymbolicLink()).toBe(true);
  });
});
