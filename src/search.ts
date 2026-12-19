import Database from 'better-sqlite3';
import { initDatabase } from './db.js';
import { initEmbeddings, generateQueryEmbedding, EMBEDDER, EmbeddingUnavailableError } from './embeddings.js';
import { SearchResult, ConversationExchange, MultiConceptResult } from './types.js';
import { rerankScores, isRerankEnabled } from './reranker.js';
import { searchSummaries, SummaryHit } from './summary-search.js';
import { parseSummary } from './summary-index.js';
import { queryTokens, buildSnippet } from './snippet.js';
import { rankWithRecency, recencyWeight } from './recency.js';
import fs from 'fs';
import readline from 'readline';

export interface SearchOptions {
  limit?: number;
  mode?: 'vector' | 'text' | 'both';
  after?: string;  // ISO date string
  before?: string; // ISO date string
  project?: string;     // exact match against e.project
  session_id?: string;  // exact match against e.session_id
  git_branch?: string;  // exact match against e.git_branch
  /** absolute repo path: matches cwd equal to it, under it, or under `{repo}__worktrees/` */
  repo?: string;
  /** clock for recency; tests pin it, callers leave it unset */
  now?: Date;
  /** drop matches below this cosine similarity (0-1); text mode has none, so it is unaffected */
  minScore?: number;
  /** rerank a larger candidate pool with a cross-encoder; undefined → EPISODIC_MEMORY_RERANK env */
  rerank?: boolean;
  /** one result per conversation (its best-ranked exchange); default true */
  collapse?: boolean;
}

/** Candidates retrieved per result slot when collapsing, so `limit` sessions survive. */
const COLLAPSE_FANOUT = 3;

/** Up to this many repo-filtered exchanges are scored exactly instead of through vec0's KNN. */
const EXACT_SCAN_MAX = 20000;

/** KNN candidates when a repo filter matches too many exchanges for an exact scan. */
const KNN_K_MAX = 4096;

/**
 * Validate and normalize a `repo` filter: it must be absolute; trailing
 * slashes are dropped and `/` alone means no filter (undefined).
 */
export function normalizeRepo(repo: string): string | undefined {
  if (!repo.startsWith('/')) throw new Error(`repo must be an absolute path, got "${repo}"`);
  const trimmed = repo.replace(/\/+$/, '');
  return trimmed === '' ? undefined : trimmed;
}

/**
 * A condition matching rows whose `<alias>.cwd` is `repo`, a path under it,
 * or one of its `<repo>__worktrees/*` checkouts. `repo` must already be
 * normalized. '/' is 0x2F and '0' is 0x30, so [R/, R0) is exactly "starts
 * with R/"; ranges need no LIKE escaping and can use the cwd index.
 */
export function repoCwdClause(alias: string, repo: string): { sql: string; params: string[] } {
  const cwd = `${alias}.cwd`;
  const wt = `${repo}__worktrees`;
  return {
    sql: `(${cwd} = ? OR (${cwd} >= ? AND ${cwd} < ?) OR (${cwd} >= ? AND ${cwd} < ?))`,
    params: [repo, `${repo}/`, `${repo}0`, `${wt}/`, `${wt}0`],
  };
}

/** Candidate pool size when reranking: retrieve more, rerank, keep top `limit`. */
const RERANK_POOL = 50;

let rerankUnavailable = false;

/** Rerank scores, or null when the cross-encoder can't load (fused order is kept). */
async function tryRerank(query: string, passages: string[]): Promise<number[] | null> {
  if (rerankUnavailable) return null;
  try {
    return await rerankScores(query, passages);
  } catch (err) {
    rerankUnavailable = true;
    const reason = err instanceof Error ? err.message : String(err);
    console.error(`episodic-memory: reranker unavailable (${reason}); keeping the fused ranking.`);
    return null;
  }
}

/**
 * Build the AND-clause and bound-parameter list that constrains a search
 * by the optional time and metadata filters. Bound parameters keep us
 * safe from SQL injection without regex-based input scrubbing.
 */
function buildSearchFilters(options: SearchOptions, alias: 'e' | 's' = 'e'): { sql: string; params: unknown[] } {
  const parts: string[] = [];
  const params: unknown[] = [];
  if (options.after) {
    parts.push(`${alias}.timestamp >= ?`);
    params.push(options.after);
  }
  if (options.before) {
    parts.push(`${alias}.timestamp <= ?`);
    params.push(options.before);
  }
  if (options.project) {
    parts.push(`${alias}.project = ?`);
    params.push(options.project);
  }
  if (options.session_id) {
    parts.push(`${alias}.session_id = ?`);
    params.push(options.session_id);
  }
  if (options.repo) {
    const clause = repoCwdClause(alias, options.repo);
    parts.push(clause.sql);
    params.push(...clause.params);
  }
  if (options.git_branch) {
    // session_summaries has no branch column; a summary carries its mapped exchange's branch.
    parts.push(alias === 'e' ? 'e.git_branch = ?' : 's.exchange_id IN (SELECT id FROM exchanges WHERE git_branch = ?)');
    params.push(options.git_branch);
  }
  return {
    sql: parts.length ? `AND ${parts.join(' AND ')}` : '',
    params,
  };
}

function hasMetadataFilters(options: SearchOptions): boolean {
  return Boolean(options.project || options.session_id || options.git_branch || options.repo);
}

const EXCHANGE_SELECT_COLUMNS = `
        e.id,
        e.project,
        e.timestamp,
        e.user_message,
        e.assistant_message,
        e.archive_path,
        e.line_start,
        e.line_end,
        e.parent_uuid,
        e.is_sidechain,
        e.harness,
        e.session_id,
        e.cwd,
        e.git_branch,
        e.claude_version,
        e.agent_version,
        e.model,
        e.model_provider,
        e.thinking_level,
        e.thinking_disabled,
        e.thinking_triggers`;

function exchangeFromRow(row: any): ConversationExchange {
  return {
    id: row.id,
    project: row.project,
    timestamp: row.timestamp,
    userMessage: row.user_message,
    assistantMessage: row.assistant_message,
    archivePath: row.archive_path,
    lineStart: row.line_start,
    lineEnd: row.line_end,
    parentUuid: row.parent_uuid || undefined,
    isSidechain: Boolean(row.is_sidechain),
    harness: row.harness,
    sessionId: row.session_id || undefined,
    cwd: row.cwd || undefined,
    gitBranch: row.git_branch || undefined,
    claudeVersion: row.claude_version || undefined,
    agentVersion: row.agent_version || undefined,
    model: row.model || undefined,
    modelProvider: row.model_provider || undefined,
    thinkingLevel: row.thinking_level || undefined,
    thinkingDisabled: row.thinking_disabled === null ? undefined : Boolean(row.thinking_disabled),
    thinkingTriggers: row.thinking_triggers || undefined,
  };
}

/**
 * Convert an L2 (Euclidean) distance from sqlite-vec into a cosine similarity.
 *
 * The math lives in the Embedder (`EMBEDDER.distanceToSimilarity`), co-located
 * with the normalization it depends on. This thin wrapper preserves the
 * historical export name for callers and tests.
 */
export function l2DistanceToCosineSimilarity(distance: number): number {
  return EMBEDDER.distanceToSimilarity(distance);
}

function validateISODate(dateStr: string, paramName: string): void {
  const isoDateRegex = /^\d{4}-\d{2}-\d{2}$/;
  if (!isoDateRegex.test(dateStr)) {
    throw new Error(`Invalid ${paramName} date: "${dateStr}". Expected YYYY-MM-DD format (e.g., 2025-10-01)`);
  }
  // Verify it's actually a valid date
  const date = new Date(dateStr);
  if (isNaN(date.getTime())) {
    throw new Error(`Invalid ${paramName} date: "${dateStr}". Not a valid calendar date.`);
  }
}

/**
 * Reciprocal Rank Fusion over several ranked row lists (each row has an `id`).
 * A row's fused score is the sum of 1/(k + rank) across the lists it appears
 * in (rank is 1-based), so something ranked highly by *both* vector and text
 * search beats something only one list liked. `k` (default 60, the standard
 * RRF constant) damps the weight of deep ranks. Lists are passed
 * highest-authority first; the first list to contain a row supplies the row
 * object that survives (vector rows carry a real distance for display).
 */
export function reciprocalRankFusion<T extends { id: string }>(
  lists: T[][],
  limit: number,
  k = 60,
): T[] {
  return reciprocalRankFusionScored(lists, limit, k).map(x => x.row);
}

/** Same as reciprocalRankFusion, but also returns each survivor's fused score. */
export function reciprocalRankFusionScored<T extends { id: string }>(
  lists: T[][],
  limit: number,
  k = 60,
): Array<{ row: T; score: number }> {
  const scores = new Map<string, number>();
  const rowById = new Map<string, T>();
  for (const list of lists) {
    list.forEach((row, idx) => {
      scores.set(row.id, (scores.get(row.id) ?? 0) + 1 / (k + idx + 1));
      if (!rowById.has(row.id)) rowById.set(row.id, row);
    });
  }
  return [...scores.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([id, score]) => ({ row: rowById.get(id)!, score }));
}


/**
 * Turn a free-text query into an FTS5 MATCH expression: word tokens (letters,
 * digits, `_`), lower-cased, stop words dropped, each quoted so FTS syntax in
 * the query is inert, OR-joined so BM25 ranks partial matches. null when
 * nothing searchable is left.
 */
export function buildLexicalQuery(query: string): string | null {
  const tokens = queryTokens(query);
  return tokens.length ? tokens.map(t => `"${t}"`).join(' OR ') : null;
}

/** Decision lines that contain a query token first, each group in its original order. */
function orderDecisions(decisions: string[], query: string): string[] {
  const tokens = queryTokens(query);
  const hits = (line: string) => tokens.some(t => line.toLowerCase().includes(t));
  return [...decisions.filter(hits), ...decisions.filter(d => !hits(d))];
}

/** A result with a known similarity must reach `minScore`; one without (text mode) passes. */
export function passesMinScore(r: { similarity?: number }, minScore: number): boolean {
  return r.similarity === undefined || r.similarity >= minScore;
}

/** Keep the first (best-ranked) result of each conversation, in order. */
export function collapseBySession<T extends { exchange: ConversationExchange }>(results: T[]): T[] {
  const seen = new Set<string>();
  return results.filter(r => {
    const key = r.exchange.sessionId ?? r.exchange.archivePath;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Logistic squash of a cross-encoder logit into 0-1. */
function sigmoid(x: number): number {
  return 1 / (1 + Math.exp(-x));
}

// Per-process memory of an embedding-backend failure: the load is attempted at
// most once, concurrent callers share that attempt, and a later process retries.
let embeddingAttempt: Promise<void> | null = null;
let embeddingFailure: EmbeddingUnavailableError | null = null;

function recordEmbeddingFailure(err: unknown): void {
  if (embeddingFailure) return;
  embeddingFailure = err instanceof EmbeddingUnavailableError ? err : new EmbeddingUnavailableError(err);
  console.error(
    `episodic-memory: semantic search unavailable (${embeddingFailure.message}); ` +
    'falling back to keyword (BM25) search.'
  );
}

/** Embed a query, or return undefined (after one warning) when the backend is unavailable. */
async function embedQuery(query: string): Promise<number[] | undefined> {
  embeddingAttempt ??= initEmbeddings().catch(recordEmbeddingFailure);
  await embeddingAttempt;
  if (embeddingFailure) return undefined;
  try {
    return await generateQueryEmbedding(query);
  } catch (err) {
    recordEmbeddingFailure(err);
    return undefined;
  }
}

const FALLBACK_NOTE =
  'Note: semantic search is unavailable (embedding model failed to load); results are from keyword (BM25) search only.';

/** One-line note for output when this process fell back to keyword search. */
export function embeddingFallbackNote(): string | undefined {
  return embeddingFailure ? FALLBACK_NOTE : undefined;
}

export async function searchConversations(
  query: string,
  options: SearchOptions = {}
): Promise<SearchResult[]> {
  options = { ...options, repo: options.repo === undefined ? undefined : normalizeRepo(options.repo) };
  const { limit = 10, after, before } = options;
  let mode = options.mode ?? 'both';
  const rerankOn = isRerankEnabled(options.rerank);
  // When reranking, retrieve a larger pool to rerank, then keep the top `limit`.
  const collapse = options.collapse ?? true;
  const baseLimit = rerankOn ? Math.min(Math.max(limit * 5, 25), RERANK_POOL) : limit;
  // The rerank pool is already wide; widening it again would slow the cross-encoder.
  const retrieveLimit = collapse && !rerankOn ? baseLimit * COLLAPSE_FANOUT : baseLimit;

  // Validate date parameters
  if (after) validateISODate(after, '--after');
  if (before) validateISODate(before, '--before');

  let queryEmbedding: number[] | undefined;
  if (mode === 'vector' || mode === 'both') {
    queryEmbedding = await embedQuery(query);
    if (!queryEmbedding) mode = 'text';
  }

  const db = initDatabase();

  let queryVector: Buffer | undefined;
  let vecRows: any[] = [];
  let textRows: any[] = [];

  const { sql: filterClause, params: filterParams } = buildSearchFilters(options);
  // vec0 applies KNN before WHERE, so when extra metadata filters are active
  // we ask for more candidates than `limit` and trim afterwards.
  const k = hasMetadataFilters(options) ? retrieveLimit * 3 : retrieveLimit;

  if (mode === 'vector' || mode === 'both') {
    queryVector = Buffer.from(new Float32Array(queryEmbedding!).buffer);
    const scoped = options.repo === undefined ? 0 : (db.prepare(`
      SELECT COUNT(*) AS n FROM exchanges AS e WHERE e.is_sidechain = 0 ${filterClause}
    `).get(...filterParams) as { n: number }).n;
    vecRows = options.repo !== undefined && scoped <= EXACT_SCAN_MAX ? db.prepare(`
      SELECT
        ${EXCHANGE_SELECT_COLUMNS},
        vec_distance_l2(vec.embedding, ?) AS distance
      FROM exchanges AS e
      JOIN vec_exchanges AS vec ON vec.id = e.id
      WHERE e.is_sidechain = 0
        ${filterClause}
      ORDER BY distance ASC
      LIMIT ?
    `).all(queryVector, ...filterParams, k).map((row: any) => ({ ...row, fromVector: true })) : db.prepare(`
      SELECT
        ${EXCHANGE_SELECT_COLUMNS},
        vec.distance
      FROM vec_exchanges AS vec
      JOIN exchanges AS e ON vec.id = e.id
      WHERE vec.embedding MATCH ?
        AND k = ?
        AND e.is_sidechain = 0
        ${filterClause}
      ORDER BY vec.distance ASC
    `).all(queryVector, options.repo === undefined ? k : KNN_K_MAX, ...filterParams)
      .slice(0, k)
      .map((row: any) => ({ ...row, fromVector: true }));
  }

  const match = mode === 'vector' ? null : buildLexicalQuery(query);
  if (match !== null) {
    // Lexical search: BM25 over the FTS5 index, user side weighted double.
    textRows = db.prepare(`
      SELECT
        ${EXCHANGE_SELECT_COLUMNS},
        0 as distance
      FROM exchanges_fts AS f
      JOIN exchanges AS e ON e.rowid = f.rowid
      WHERE exchanges_fts MATCH ?
        AND e.is_sidechain = 0
        ${filterClause}
      ORDER BY bm25(exchanges_fts, 2.0, 1.0)
      LIMIT ?
    `).all(match, ...filterParams, retrieveLimit);
  }

  const summaries = searchSummaries(db, match, queryVector, buildSearchFilters(options, 's'), k);
  const summaryById = new Map<string, SummaryHit>();
  for (const hit of [...summaries.vec, ...summaries.fts]) {
    if (!summaryById.has(hit.id)) summaryById.set(hit.id, hit);
  }

  // Lists in authority order; a summary hit and an exchange hit on the same
  // exchange add their scores because summary hits are keyed by exchange id.
  const lists: Array<Array<{ id: string }>> = mode === 'both'
    ? [summaries.fts, summaries.vec, vecRows, textRows]
    : mode === 'text' ? [summaries.fts, textRows] : [summaries.vec, vecRows];
  const fusedScored = reciprocalRankFusionScored(lists, retrieveLimit);

  // The exchange row carries the display data; vector rows first so a real
  // distance survives. Summary-only hits load their mapped exchange.
  const rowById = new Map<string, any>();
  for (const row of [...vecRows, ...textRows]) if (!rowById.has(row.id)) rowById.set(row.id, row);
  const missing = fusedScored.map(f => f.row.id).filter(id => !rowById.has(id));
  if (missing.length > 0) {
    const hydrated = db.prepare(`
      SELECT ${EXCHANGE_SELECT_COLUMNS} FROM exchanges AS e
      WHERE e.id IN (${missing.map(() => '?').join(',')})
    `).all(...missing) as any[];
    for (const row of hydrated) rowById.set(row.id, row);
  }
  // Recency reorders the fused list before minScore and rerank; a session's
  // age is its latest activity, so the summary timestamp wins when newer.
  const ranked = rankWithRecency(
    fusedScored.filter(f => rowById.has(f.row.id)).map(f => {
      const row = rowById.get(f.row.id);
      const summaryTs = summaryById.get(f.row.id)?.timestamp;
      return { row, score: f.score, timestamp: summaryTs && summaryTs > row.timestamp ? summaryTs : row.timestamp };
    }),
    options.now ?? new Date(),
    recencyWeight(),
  );
  let results: any[] = ranked;

  if (mode === 'both' && queryVector) {
    // Hits outside the exchange vector list get their real stored distance so
    // the shown % is honest.
    const distanceStmt = db.prepare(`SELECT vec_distance_l2(embedding, ?) AS distance FROM vec_exchanges WHERE id = ?`);
    results = results.map((row: any) => {
      if (row.fromVector) return row;
      const hit = distanceStmt.get(queryVector, row.id) as { distance: number } | undefined;
      return { ...row, distance: hit ? hit.distance : undefined };
    });
  }

  db.close();

  const mapped = results.map((row: any) => {
    const exchange = exchangeFromRow(row);

    // Load the derived summary if it exists. Error/retry state lives in
    // ConversationSyncState (Poison), not the file, so the file is either a
    // real summary or absent.
    const summaryPath = row.archive_path.replace('.jsonl', '-summary.txt');
    let summary: string | undefined;
    if (fs.existsSync(summaryPath)) {
      summary = fs.readFileSync(summaryPath, 'utf-8').trim();
    }

    const tokens = queryTokens(query);
    const exchangeMatches = tokens.some(t =>
      exchange.assistantMessage.toLowerCase().includes(t) || exchange.userMessage.toLowerCase().includes(t));

    const summaryHit = summaryById.get(row.id);
    const exchangeSimilarity = mode === 'text' || typeof row.distance !== 'number'
      ? undefined
      : EMBEDDER.distanceToSimilarity(row.distance);
    const summarySimilarity = summaryHit?.distance === undefined
      ? undefined
      : EMBEDDER.distanceToSimilarity(summaryHit.distance);
    const similarity = exchangeSimilarity === undefined ? summarySimilarity
      : summarySimilarity === undefined ? exchangeSimilarity
      : Math.max(exchangeSimilarity, summarySimilarity);
    const decisions = summaryHit?.decisions ?? (summary ? parseSummary(summary).decisions : []);
    const ordered = orderDecisions(decisions, query);
    // A summary-only hit maps to the session's first exchange, which often
    // says nothing about the query; its matching decision line is the better snippet.
    const snippet = !exchangeMatches && ordered.length > 0
      ? buildSnippet([ordered[0]], query)
      : buildSnippet([exchange.assistantMessage, exchange.userMessage], query);
    return {
      exchange,
      similarity,
      textOnly: mode === 'both' && !row.fromVector,
      snippet,
      summary,
      ...(ordered.length > 0 ? { decisions: ordered } : {}),
    } as SearchResult & { summary?: string; textOnly?: boolean };
  });

  // Hybrid results keep the fused (RRF) order: an exchange both channels
  // agree on outranks one only the vector liked. The shown similarity stays
  // the real cosine, so it is not monotonic down the list.

  // Drop weak matches below the threshold. Keyword-only hybrid hits carry a
  // back-filled cosine and are held to the same bar; text mode has no score.
  let out = mapped;
  if (options.minScore !== undefined) {
    out = out.filter(r => passesMinScore(r, options.minScore!));
  }

  // Optional cross-encoder rerank over the larger retrieved pool, then keep the
  // top `limit`. Reorders by joint query/passage relevance; the displayed
  // similarity becomes the reranker's relevance (sigmoid of its logit).
  const scores = rerankOn && out.length > 1
    ? await tryRerank(query, out.map(r => `User: ${r.exchange.userMessage}\n\nAssistant: ${r.exchange.assistantMessage}`))
    : null;
  if (scores) {
    out = out
      .map((r, i) => ({ r, score: scores[i] ?? -Infinity }))
      .sort((a, b) => b.score - a.score)
      .map(x => ({ ...x.r, similarity: Number.isFinite(x.score) ? sigmoid(x.score) : 0 }));
  }

  if (collapse) out = collapseBySession(out);

  return out.slice(0, limit).map(({ textOnly: _textOnly, ...r }: any) => r as SearchResult);
}

// Helper function to count lines in a file efficiently
async function countLines(filePath: string): Promise<number> {
  try {
    const fileStream = fs.createReadStream(filePath);
    const rl = readline.createInterface({
      input: fileStream,
      crlfDelay: Infinity
    });

    let count = 0;
    for await (const line of rl) {
      if (line.trim()) count++;
    }
    return count;
  } catch (error) {
    return 0; // Return 0 if file can't be read
  }
}

// Helper function to get file size in KB. lstat avoids following worktree symlinks.
function getFileSizeInKB(filePath: string): number {
  try {
    const stats = fs.lstatSync(filePath);
    return Math.round(stats.size / 1024 * 10) / 10; // Round to 1 decimal place
  } catch (error) {
    return 0;
  }
}

// Per-render memoization. Result lists frequently repeat the same archivePath
// (multiple exchanges from one transcript); without caching, each row pays a
// full readline pass to count lines.
function makeFileMetaCache() {
  const sizeCache = new Map<string, number>();
  const lineCache = new Map<string, Promise<number>>();
  return {
    sizeKB(p: string): number {
      const hit = sizeCache.get(p);
      if (hit !== undefined) return hit;
      const v = getFileSizeInKB(p);
      sizeCache.set(p, v);
      return v;
    },
    lines(p: string): Promise<number> {
      const hit = lineCache.get(p);
      if (hit) return hit;
      const v = countLines(p);
      lineCache.set(p, v);
      return v;
    }
  };
}

/**
 * When a search returns nothing, distinguish "index still building" from a
 * genuine no-match so callers (CLI + MCP) can hint instead of looking broken.
 * Returns undefined when the index has content (a real no-match) or when stats
 * can't be read. An empty index covers both no-DB and freshly-installed states.
 */
export async function buildEmptyResultHint(options: { repo?: string } = {}): Promise<string | undefined> {
  let stats;
  try {
    const { getIndexStats } = await import('./stats.js');
    stats = await getIndexStats();
  } catch {
    return undefined;
  }
  if (stats.totalConversations === 0) {
    return 'No conversations are indexed yet — the background sync may still be running (common right after install). Check progress with `episodic-memory status`, or index now with `episodic-memory sync`.';
  }
  const hints: string[] = [];
  if (options.repo) {
    hints.push(`Nothing matched in ${options.repo} and its worktrees. To search every repo, drop \`repo\` (in /recall: --all-repos).`);
  }
  if (stats.summaryIndex && stats.summaryIndex.indexed === 0) {
    hints.push('Session summaries are not indexed yet: run `episodic-memory index --summaries`.');
  }
  return hints.length ? hints.join(' ') : undefined;
}

/** `Scope: …` header line for a repo-scoped result list, or nothing. */
export function formatScope(repo: string | undefined): string {
  return repo ? `Scope: ${repo} and its worktrees\n\n` : '';
}

/** Up to three decision lines under a `Decisions:` label, or nothing. */
export function formatDecisions(decisions: string[] | undefined, indent = '   '): string {
  if (!decisions || decisions.length === 0) return '';
  return `${indent}Decisions:\n${decisions.slice(0, 3).map(d => `${indent}- ${d}\n`).join('')}`;
}

export async function formatResults(results: Array<SearchResult & { summary?: string }>, repo?: string): Promise<string> {
  const note = embeddingFallbackNote();
  if (results.length === 0) {
    return note ? `No results found.\n\n${note}` : 'No results found.';
  }

  let output = `${formatScope(repo)}Found ${results.length} relevant conversation${results.length > 1 ? 's' : ''}:\n\n`;
  if (note) output += `${note}\n\n`;
  const meta = makeFileMetaCache();

  // Process results sequentially to get file metadata
  for (let index = 0; index < results.length; index++) {
    const result = results[index];
    const date = new Date(result.exchange.timestamp).toISOString().split('T')[0];
    const simPct = result.similarity !== undefined ? Math.round(result.similarity * 100) : null;

    // Header with match percentage
    output += `${index + 1}. [${result.exchange.project}, ${date}]`;
    if (simPct !== null) {
      output += ` - ${simPct}% match`;
    }
    output += '\n';

    // Show summary only if it's concise (< 300 chars)
    if (result.summary && result.summary.length < 300) {
      output += `   ${result.summary}\n`;
    }

    output += formatDecisions(result.decisions);

    // Show snippet
    output += `   "${result.snippet}"\n`;

    // Show tool usage if available
    if (result.exchange.toolCalls && result.exchange.toolCalls.length > 0) {
      const toolCounts = new Map<string, number>();
      result.exchange.toolCalls.forEach(tc => {
        toolCounts.set(tc.toolName, (toolCounts.get(tc.toolName) || 0) + 1);
      });
      const toolSummary = Array.from(toolCounts.entries())
        .map(([name, count]) => `${name}(${count})`)
        .join(', ');
      output += `   Tools: ${toolSummary}\n`;
    }

    // Get file metadata (deduped by archivePath across results)
    const fileSizeKB = meta.sizeKB(result.exchange.archivePath);
    const totalLines = await meta.lines(result.exchange.archivePath);
    const lineRange = `${result.exchange.lineStart}-${result.exchange.lineEnd}`;

    // File information with metadata (clean format for smart tool selection)
    output += `   Lines ${lineRange} in ${result.exchange.archivePath} (${fileSizeKB}KB, ${totalLines} lines)\n\n`;
  }

  return output;
}

export async function searchMultipleConcepts(
  concepts: string[],
  options: Omit<SearchOptions, 'mode'> = {}
): Promise<MultiConceptResult[]> {
  const { limit = 10 } = options;

  if (concepts.length === 0) {
    return [];
  }

  // Search for each concept independently
  const conceptResults = await Promise.all(
    // Reranking is a single-query relevance reorder; multi-concept does its own
    // AND-merge ranking, so keep each concept search on pure vector retrieval.
    concepts.map(concept => searchConversations(concept, { ...options, limit: limit * 5, mode: 'vector', rerank: false }))
  );

  // Build map of conversation path -> array of results (one per concept)
  const conversationMap = new Map<string, Array<SearchResult & { conceptIndex: number }>>();

  conceptResults.forEach((results, conceptIndex) => {
    results.forEach(result => {
      const key = result.exchange.archivePath;
      if (!conversationMap.has(key)) {
        conversationMap.set(key, []);
      }
      conversationMap.get(key)!.push({ ...result, conceptIndex });
    });
  });

  // Find conversations that match ALL concepts
  const multiConceptResults: MultiConceptResult[] = [];

  for (const [archivePath, results] of conversationMap.entries()) {
    // Check if all concepts are represented
    const representedConcepts = new Set(results.map(r => r.conceptIndex));
    if (representedConcepts.size === concepts.length) {
      // All concepts found in this conversation
      const conceptSimilarities = concepts.map((_concept, index) => {
        const result = results.find(r => r.conceptIndex === index);
        return result?.similarity || 0;
      });

      const averageSimilarity = conceptSimilarities.reduce((sum, sim) => sum + sim, 0) / conceptSimilarities.length;

      // Use the first result's exchange data (they're all from the same conversation)
      const firstResult = results[0];

      const decisions = results.find(r => r.decisions)?.decisions;
      multiConceptResults.push({
        exchange: firstResult.exchange,
        snippet: firstResult.snippet,
        ...(decisions ? { decisions } : {}),
        conceptSimilarities,
        averageSimilarity
      });
    }
  }

  // Sort by average similarity (highest first)
  multiConceptResults.sort((a, b) => b.averageSimilarity - a.averageSimilarity);

  // Apply limit
  return multiConceptResults.slice(0, limit);
}

export async function formatMultiConceptResults(
  results: MultiConceptResult[],
  concepts: string[],
  repo?: string,
): Promise<string> {
  const note = embeddingFallbackNote();
  if (results.length === 0) {
    const none = `No conversations found matching all concepts: ${concepts.join(', ')}`;
    return note ? `${none}\n\n${note}` : none;
  }

  let output = `${formatScope(repo)}Found ${results.length} conversation${results.length > 1 ? 's' : ''} matching all concepts [${concepts.join(' + ')}]:\n\n`;
  if (note) output += `${note}\n\n`;
  const meta = makeFileMetaCache();

  // Process results sequentially to get file metadata
  for (let index = 0; index < results.length; index++) {
    const result = results[index];
    const date = new Date(result.exchange.timestamp).toISOString().split('T')[0];
    const avgPct = Math.round(result.averageSimilarity * 100);

    // Header with average match percentage
    output += `${index + 1}. [${result.exchange.project}, ${date}] - ${avgPct}% avg match\n`;

    // Show individual concept scores
    const scores = result.conceptSimilarities
      .map((sim, i) => `${concepts[i]}: ${Math.round(sim * 100)}%`)
      .join(', ');
    output += `   Concepts: ${scores}\n`;

    output += formatDecisions(result.decisions);

    // Show snippet
    output += `   "${result.snippet}"\n`;

    // Show tool usage if available
    if (result.exchange.toolCalls && result.exchange.toolCalls.length > 0) {
      const toolCounts = new Map<string, number>();
      result.exchange.toolCalls.forEach(tc => {
        toolCounts.set(tc.toolName, (toolCounts.get(tc.toolName) || 0) + 1);
      });
      const toolSummary = Array.from(toolCounts.entries())
        .map(([name, count]) => `${name}(${count})`)
        .join(', ');
      output += `   Tools: ${toolSummary}\n`;
    }

    // Get file metadata (deduped by archivePath across results)
    const fileSizeKB = meta.sizeKB(result.exchange.archivePath);
    const totalLines = await meta.lines(result.exchange.archivePath);
    const lineRange = `${result.exchange.lineStart}-${result.exchange.lineEnd}`;

    // File information with metadata (clean format for smart tool selection)
    output += `   Lines ${lineRange} in ${result.exchange.archivePath} (${fileSizeKB}KB, ${totalLines} lines)\n\n`;
  }

  return output;
}
