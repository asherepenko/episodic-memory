import { describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { REQUIRED_PACKAGES } from '../src/install-check.js';
import { getTransformersCacheDir } from '../src/transformers-runtime.js';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf-8'));

describe('transformers runtime', () => {
  it('installs a single copy of transformers.js', () => {
    const copies = Object.entries<string>(pkg.dependencies)
      .filter(([name, spec]) => `${name} ${spec}`.includes('@huggingface/transformers'));
    expect(copies.map(([name]) => name)).toEqual(['@huggingface/transformers']);
    expect(REQUIRED_PACKAGES.filter(name => name.startsWith('@huggingface/')))
      .toEqual(['@huggingface/transformers']);
  });

  it('keeps the cache folder existing installs already downloaded the model to', () => {
    const major = pkg.dependencies['@huggingface/transformers'].split('.')[0];
    expect(path.basename(getTransformersCacheDir())).toBe('transformers-v4');
    expect(major, 'a new major needs its own cache folder').toBe('4');
  });

  it('keeps the model cache stable when the index directory is overridden', () => {
    const configDir = mkdtempSync(path.join(tmpdir(), 'episodic-memory-config-'));
    const previous = process.env.EPISODIC_MEMORY_CONFIG_DIR;
    process.env.EPISODIC_MEMORY_CONFIG_DIR = configDir;
    try {
      expect(getTransformersCacheDir()).not.toContain(configDir);
    } finally {
      if (previous === undefined) delete process.env.EPISODIC_MEMORY_CONFIG_DIR;
      else process.env.EPISODIC_MEMORY_CONFIG_DIR = previous;
      rmSync(configDir, { recursive: true, force: true });
    }
  });
});
