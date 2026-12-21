import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

// esbuild inlines these into the committed dist/mcp-server.js. The repo has no
// lockfile (it broke sqlite-vec's platform packages in v1.0.5), so a caret
// range would let a fresh install ship a newer copy inside dist.
const BUNDLED = ['zod', '@modelcontextprotocol/sdk', 'marked'];

const pkg = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'package.json'), 'utf-8'));

describe('bundled dependencies', () => {
  it.each(BUNDLED)('%s is pinned to an exact version', (name) => {
    expect(pkg.dependencies[name]).toMatch(/^\d+\.\d+\.\d+$/);
  });
});
