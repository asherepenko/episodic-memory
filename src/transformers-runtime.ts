import os from 'node:os';
import path from 'node:path';
import type * as Transformers from '@huggingface/transformers';

export type TransformersModule = typeof Transformers;

/** Bump with the transformers.js major version: majors do not share model files. */
const CACHE_KEY = 'transformers-v4';

/**
 * Model downloads are a machine-level cache, not index data. In particular,
 * EPISODIC_MEMORY_CONFIG_DIR may point at an ephemeral test or repair index.
 */
export function getTransformersCacheDir(): string {
  const cacheHome = process.env.XDG_CACHE_HOME ?? path.join(os.homedir(), '.cache');
  return path.join(cacheHome, 'episodic-memory', CACHE_KEY);
}

export async function loadTransformers(): Promise<TransformersModule> {
  return import('@huggingface/transformers');
}
