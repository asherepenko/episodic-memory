import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import { spawnSync } from 'child_process';
import { mkdtempSync, readFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { fileURLToPath } from 'url';

// esbuild inlines these packages into the committed dist/mcp-server.js. The
// repo has no lockfile (it broke sqlite-vec's platform packages in v1.0.5), so
// an unpinned one would let a fresh install ship another copy inside dist.
// Direct ones are pinned in `dependencies`, transitive ones in `overrides`.
const root = fileURLToPath(new URL('..', import.meta.url));
const read = (path: string) => readFileSync(join(root, path), 'utf-8');
const pkg = JSON.parse(read('package.json'));
const pins: Record<string, string> = { ...pkg.overrides, ...pkg.dependencies };

/** Every package folder esbuild read from, nested copies included. */
function packageFolders(bundle: string): string[] {
  const folders = [...bundle.matchAll(/^\s*\/\/ (node_modules\/(?:\S*\/node_modules\/)?(?:@[^/\s]+\/)?[^/\s]+)\//gm)].map(m => m[1]);
  return [...new Set(folders)].sort();
}
const nameOf = (folder: string) => folder.slice(folder.lastIndexOf('node_modules/') + 'node_modules/'.length);
const folders = packageFolders(read('dist/mcp-server.js'));

describe('bundled dependencies', () => {
  let outDir: string;
  beforeAll(() => { outDir = mkdtempSync(join(tmpdir(), 'episodic-memory-bundle-')); });
  afterAll(() => { rmSync(outDir, { recursive: true, force: true }); });

  it('sees scoped and nested copies as separate packages', () => {
    expect(packageFolders([
      '// node_modules/zod/v4/index.js',
      '// node_modules/@scope/a/node_modules/zod/index.js',
      '  // node_modules/@scope/a/lib/b.js',
      '// src/search.ts',
    ].join('\n'))).toEqual([
      'node_modules/@scope/a',
      'node_modules/@scope/a/node_modules/zod',
      'node_modules/zod',
    ]);
  });

  it('finds the packages inside the bundle', () => {
    expect(folders.map(nameOf)).toEqual(expect.arrayContaining(['zod', '@modelcontextprotocol/sdk', 'marked', 'fast-uri']));
  });

  it.each(folders)('%s is pinned, and installed at that version', (folder) => {
    const pin = pins[nameOf(folder)];
    expect(pin).toMatch(/^\d+\.\d+\.\d+$/);
    expect(JSON.parse(read(`${folder}/package.json`)).version).toBe(pin);
  });

  it('esbuild is pinned, because another version can print the same code differently', () => {
    expect(pkg.devDependencies.esbuild).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it('the committed bundle is what the sources and installed packages build', () => {
    const outfile = join(outDir, 'mcp-server.js');
    const [bin, ...args] = pkg.scripts.bundle.split(' ').map((a: string) => a.startsWith('--outfile=') ? `--outfile=${outfile}` : a);
    const built = spawnSync(join(root, bin), args, { cwd: root, encoding: 'utf-8' });
    expect(built.status, built.stderr).toBe(0);
    expect(readFileSync(outfile, 'utf-8') === read('dist/mcp-server.js'), 'dist/mcp-server.js is stale: run npm run build').toBe(true);
  });
});
