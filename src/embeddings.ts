import type { FeatureExtractionPipeline } from '@huggingface/transformers-darwin-arm64';
import os from 'node:os';
import { getTransformersCacheDir, loadTransformers } from './transformers-runtime.js';

// Disable progress callbacks to prevent stdout pollution in MCP context
// In MCP, stdout is reserved for JSON-RPC communication.
/**
 * Embedding model registry.
 *
 * Every registered model is 384-dimensional, so the `vec_exchanges` schema
 * (fixed-width vectors) is valid no matter which one is active — switching
 * models never requires recreating the vector table.
 *
 * Retrieval models use an asymmetric prefix scheme: a QUERY prefix and a
 * PASSAGE prefix, applied at embed time. BGE puts a long instruction on the
 * query and nothing on the passage; E5 puts `query:` / `passage:` on each.
 *
 * `version` is stamped into `exchanges.embedding_version` per row and must be
 * UNIQUE per model so that switching models marks every existing row stale and
 * triggers automatic re-embedding (see `embedding-migration.ts`, AGENTS.md).
 */
/** transformers.js quantization levels we use for embedding models */
type ModelDtype = 'q8' | 'fp32' | 'fp16' | 'int8' | 'uint8' | 'q4' | 'auto';

export interface EmbeddingModel {
  /** selector key for EPISODIC_MEMORY_EMBED_MODEL */
  key: string;
  /** Xenova/HF model id loaded by transformers.js */
  modelId: string;
  dtype: ModelDtype;
  dimensions: 384;
  queryPrefix: string;
  passagePrefix: string;
  /** stamped into embedding_version; unique per model */
  version: number;
}

export const BGE_QUERY_PREFIX = 'Represent this sentence for searching relevant passages: ';

export const EMBEDDING_MODELS: Record<string, EmbeddingModel> = {
  'bge-small-en': {
    key: 'bge-small-en',
    modelId: 'Xenova/bge-small-en-v1.5',
    dtype: 'q8',
    dimensions: 384,
    queryPrefix: BGE_QUERY_PREFIX,
    passagePrefix: '',
    version: 1,
  },
  'multilingual-e5-small': {
    key: 'multilingual-e5-small',
    modelId: 'Xenova/multilingual-e5-small',
    dtype: 'q8',
    dimensions: 384,
    queryPrefix: 'query: ',
    passagePrefix: 'passage: ',
    version: 2,
  },
};

// Multilingual by default: embeds non-English conversations (e.g. Ukrainian)
// well, where the English-only bge-small fell down. English-only users who want
// maximum English retrieval quality can set EPISODIC_MEMORY_EMBED_MODEL=bge-small-en.
const DEFAULT_MODEL_KEY = 'multilingual-e5-small';

/**
 * Resolve which registered model to use. Pure for testability: pass the
 * requested key (typically EPISODIC_MEMORY_EMBED_MODEL). An unknown key falls
 * back to the default with a stderr warning rather than failing the process.
 */
export function resolveEmbeddingModel(requestedKey: string | undefined): EmbeddingModel {
  if (requestedKey) {
    const found = EMBEDDING_MODELS[requestedKey];
    if (found) return found;
    console.error(
      `episodic-memory: unknown EPISODIC_MEMORY_EMBED_MODEL "${requestedKey}"; ` +
      `using "${DEFAULT_MODEL_KEY}". Known models: ${Object.keys(EMBEDDING_MODELS).join(', ')}`
    );
  }
  return EMBEDDING_MODELS[DEFAULT_MODEL_KEY];
}

/**
 * The active model for this process. Resolved once at module load — the
 * embedding version must be stable for the lifetime of the process, so the
 * model is chosen by the environment at startup, not per call.
 */
const ACTIVE_MODEL = resolveEmbeddingModel(process.env.EPISODIC_MEMORY_EMBED_MODEL);

const MODEL_ID = ACTIVE_MODEL.modelId;
const MODEL_DTYPE = ACTIVE_MODEL.dtype;

/**
 * The active embedding pipeline version, stamped into `exchanges.embedding_version`.
 * Equals the active model's `version`; `embedding-migration.ts` and `db.ts`
 * import it. Switching models (default change or EPISODIC_MEMORY_EMBED_MODEL)
 * changes this, marking old rows stale and triggering re-embedding on upgrade.
 */
export const EMBEDDING_VERSION = ACTIVE_MODEL.version;

/**
 * Thrown when the embedding model or its native backend cannot be loaded
 * (onnxruntime missing, model download failed offline, ...). `message` carries
 * the root cause so callers can log it without unwrapping `cause`.
 */
export class EmbeddingUnavailableError extends Error {
  constructor(cause: unknown) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    super(`Embedding model unavailable: ${detail}`, { cause });
    this.name = 'EmbeddingUnavailableError';
  }
}

const MAX_DEFAULT_EMBED_THREADS = 4;

/**
 * Intra-op thread count for the ONNX session. Default is half the cores,
 * clamped to 1..4, so embedding never grabs every core. A positive integer in
 * EPISODIC_MEMORY_EMBED_THREADS overrides it (and may exceed the cap).
 * Thread count does not change embedding output, so it is not part of the
 * embedding version.
 */
export function resolveEmbedThreads(
  env: Record<string, string | undefined>,
  cores: number,
): number {
  const raw = env.EPISODIC_MEMORY_EMBED_THREADS;
  if (raw !== undefined && /^\d+$/.test(raw.trim())) {
    const n = Number(raw.trim());
    if (n >= 1) return n;
  }
  const available = Number.isFinite(cores) ? Math.floor(cores) : 1;
  return Math.max(1, Math.min(MAX_DEFAULT_EMBED_THREADS, Math.floor(available / 2)));
}

let embeddingPipeline: FeatureExtractionPipeline | null = null;

// transformers.js 3 exposes `pipeline` through a deeply-distributive generic
// overload. TypeScript 7 exceeds its union-complexity limit when contextual
// typing the known feature-extraction call below, so keep the public runtime
// contract at this narrow boundary instead.
export async function initEmbeddings(): Promise<void> {
  if (embeddingPipeline) return;
  try {
    console.error('Loading embedding model (first run may take time)...');
    const { pipeline, env } = await loadTransformers();
    // Keep model files outside node_modules, and isolate transformer major
    // versions so an Intel cache is never reused by the Apple Silicon runtime.
    env.allowLocalModels = true;
    env.useBrowserCache = false;
    env.cacheDir = getTransformersCacheDir();
    const createFeatureExtractionPipeline = pipeline as unknown as (
      task: 'feature-extraction',
      model: string,
      options: {
        dtype: ModelDtype;
        progress_callback: () => void;
        session_options: { intraOpNumThreads: number; interOpNumThreads: number };
      },
    ) => Promise<FeatureExtractionPipeline>;
    embeddingPipeline = await createFeatureExtractionPipeline(
      'feature-extraction',
      MODEL_ID,
      {
        dtype: MODEL_DTYPE,
        progress_callback: () => {},
        // Passed through to onnxruntime InferenceSession.create (pipelines.js
        // `session_options` -> models/session.js -> backends/onnx.js).
        session_options: {
          intraOpNumThreads: resolveEmbedThreads(process.env, os.availableParallelism()),
          interOpNumThreads: 1,
        },
      }
    );
    console.error('Embedding model loaded');
  } catch (err) {
    throw err instanceof EmbeddingUnavailableError ? err : new EmbeddingUnavailableError(err);
  }
}

export async function generateEmbedding(text: string): Promise<number[]> {
  if (!embeddingPipeline) {
    await initEmbeddings();
  }

  // Truncate text to avoid token limits (512 tokens max for bge-small).
  // Empirically, retrieval quality is best at the 2000-char truncation limit;
  // longer inputs degrade mean-pooled embeddings.
  const truncated = text.substring(0, 2000);

  const output = await embeddingPipeline!(truncated, {
    pooling: 'mean',
    normalize: true,
  });

  return Array.from(output.data as Float32Array);
}

/**
 * Cosine similarity between two embeddings produced by `generateEmbedding`.
 * Both vectors are L2-normalized at extraction time (normalize: true above),
 * so cosine collapses to the dot product — keep this in sync if pooling
 * changes.
 */
export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length) return 0;
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  return dot;
}

/**
 * Prepend the active model's query prefix. Idempotent: returns the input
 * unchanged if the prefix is already present (an empty prefix is a no-op).
 */
export function withQueryPrefix(query: string): string {
  const prefix = ACTIVE_MODEL.queryPrefix;
  if (!prefix || query.startsWith(prefix)) return query;
  return prefix + query;
}

/**
 * Generate an embedding for a search QUERY. Adds the model-specific prefix
 * before embedding, which gives a small but consistent recall lift on
 * retrieval tasks. Document/passage embeddings (`generateExchangeEmbedding`)
 * stay unmodified — that's the asymmetric pattern BGE models are trained for.
 */
export async function generateQueryEmbedding(query: string): Promise<number[]> {
  return generateEmbedding(withQueryPrefix(query));
}

export async function generateExchangeEmbedding(
  userMessage: string,
  assistantMessage: string,
  toolNames?: string[]
): Promise<number[]> {
  // Combine user question, assistant answer, and tools used for better searchability
  let combined = `User: ${userMessage}\n\nAssistant: ${assistantMessage}`;

  if (toolNames && toolNames.length > 0) {
    combined += `\n\nTools: ${toolNames.join(', ')}`;
  }

  // Passage prefix is model-specific (empty for BGE, "passage: " for E5).
  return generateEmbedding(ACTIVE_MODEL.passagePrefix + combined);
}

/** Embed a passage that is not an exchange, such as a session summary. */
export async function generatePassageEmbedding(text: string): Promise<number[]> {
  return generateEmbedding(ACTIVE_MODEL.passagePrefix + text);
}

/**
 * Convert an L2 (Euclidean) distance between two unit-normalized vectors
 * into a cosine similarity in [-1, 1].
 *
 * For unit vectors u, v:  ||u - v||^2 = 2 - 2 * cos(u, v)
 * Therefore:               cos(u, v) = 1 - d^2 / 2
 *
 * Embeddings produced by this module are L2-normalized at extraction time
 * (`normalize: true` in `generateEmbedding`), so the L2 distance returned by
 * sqlite-vec satisfies the unit-vector identity. Co-located with the
 * normalization it depends on so the invariant is structural: if normalization
 * ever changes here, this formula sits right beside it.
 */
function distanceToSimilarity(distance: number): number {
  const similarity = 1 - (distance * distance) / 2;
  return Math.max(-1, Math.min(1, similarity));
}

/**
 * The consolidated embedding pipeline. Co-locates model config, normalization,
 * version, and the distance->similarity formula behind one object so the
 * normalize<->cosine invariant is structural rather than spread across files.
 *
 * - `version`              — the embedding pipeline version (EMBEDDING_VERSION)
 * - `generate`             — passage/document embedding (no query prefix)
 * - `generateQuery`        — query embedding (adds the asymmetric BGE prefix)
 * - `distanceToSimilarity` — sqlite-vec L2 distance -> cosine similarity
 */
export const EMBEDDER = {
  version: EMBEDDING_VERSION,
  generate: generateExchangeEmbedding,
  generateQuery: generateQueryEmbedding,
  distanceToSimilarity,
} as const;
