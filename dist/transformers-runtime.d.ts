import type * as Transformers from '@huggingface/transformers';
export type TransformersModule = typeof Transformers;
/**
 * Model downloads are a machine-level cache, not index data. In particular,
 * EPISODIC_MEMORY_CONFIG_DIR may point at an ephemeral test or repair index.
 */
export declare function getTransformersCacheDir(): string;
export declare function loadTransformers(): Promise<TransformersModule>;
