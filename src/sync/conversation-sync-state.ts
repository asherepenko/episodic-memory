import fs from 'fs';
import path from 'path';
import { getArchiveDir, getIndexDir } from '../paths.js';

/**
 * Per-conversation SyncState store.
 *
 * Sidecar `<conv>.sync.json` lives next to the archived `.jsonl`. Owns the
 * full lifecycle (Pending/InProgress/Complete/Stale/Poison). Replaces the
 * legacy split between `sync-state.ts` (global failure map) and `partial.ts`
 * (per-conv resumable chunks).
 *
 * Failure tracking note: every recordFailure call writes a `poison` sidecar
 * with an incremented `attempts`. Callers use `isRetriable` to decide whether
 * to skip — the store does not distinguish "failing but retriable" from
 * "permanently poisoned".
 */

export const MAX_ATTEMPTS = 3;
const SCHEMA_VERSION = 2;
const LEGACY_PARTIAL_VERSION = 1;
const STATE_FILE = 'sync-state.json';

export type SyncStateKind = 'pending' | 'inProgress' | 'complete' | 'stale' | 'poison';

export type SyncState =
  | { kind: 'pending' }
  | {
      /** Written by releases before 1.20; parts now live in summary-parts.ts. */
      kind: 'inProgress';
      chunkSummaries: string[];
      totalChunks: number;
      totalExchanges: number;
      lastUpdated: string;
    }
  | { kind: 'complete'; lastUpdated: string }
  | { kind: 'stale'; lastUpdated: string }
  | {
      kind: 'poison';
      attempts: number;
      lastError: string;
      lastAttempt: string;
    };

export interface ConversationSyncStateStore {
  load(jsonlPath: string): SyncState;
  save(jsonlPath: string, next: SyncState): void;
  recordFailure(jsonlPath: string, error: string): SyncState;
  clearFailure(jsonlPath: string): void;
  markStale(jsonlPath: string): SyncState;
  countPoison(): number;
}

export function sidecarPathFor(jsonlPath: string): string {
  return jsonlPath.replace(/\.jsonl$/, '.sync.json');
}

function buildPoisonState(current: SyncState, error: string): SyncState {
  const prevAttempts = current.kind === 'poison' ? current.attempts : 0;
  return {
    kind: 'poison',
    attempts: prevAttempts + 1,
    lastError: error,
    lastAttempt: new Date().toISOString(),
  };
}

function legacyPartialPathFor(jsonlPath: string): string {
  return jsonlPath.replace(/\.jsonl$/, '-summary.partial.json');
}

function legacySummaryPathFor(jsonlPath: string): string {
  return jsonlPath.replace(/\.jsonl$/, '-summary.txt');
}

function isKnownKind(kind: unknown): kind is SyncStateKind {
  return (
    kind === 'pending' ||
    kind === 'inProgress' ||
    kind === 'complete' ||
    kind === 'stale' ||
    kind === 'poison'
  );
}

type SidecarRead =
  | { kind: 'missing' }
  | { kind: 'invalid' }
  | { kind: 'valid'; state: SyncState };

// Distinguish "no sidecar on disk" from "sidecar exists but unreadable".
// Missing → migrate from legacy artifacts. Invalid → return pending without
// migration so we neither overwrite the broken bytes (diagnostic value) nor
// re-migrate a conversation the user has already touched.
function readSidecar(jsonlPath: string): SidecarRead {
  let raw: string;
  try {
    raw = fs.readFileSync(sidecarPathFor(jsonlPath), 'utf-8');
  } catch {
    return { kind: 'missing' };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { kind: 'invalid' };
  }
  if (!parsed || typeof parsed !== 'object') return { kind: 'invalid' };
  const obj = parsed as Record<string, unknown>;
  if (obj.version !== SCHEMA_VERSION) return { kind: 'invalid' };
  if (!isKnownKind(obj.kind)) return { kind: 'invalid' };

  switch (obj.kind) {
    case 'pending':
      return { kind: 'valid', state: { kind: 'pending' } };
    case 'inProgress':
      if (
        !Array.isArray(obj.chunkSummaries) ||
        typeof obj.totalChunks !== 'number' ||
        typeof obj.totalExchanges !== 'number' ||
        typeof obj.lastUpdated !== 'string'
      ) return { kind: 'invalid' };
      return {
        kind: 'valid',
        state: {
          kind: 'inProgress',
          chunkSummaries: obj.chunkSummaries as string[],
          totalChunks: obj.totalChunks,
          totalExchanges: obj.totalExchanges,
          lastUpdated: obj.lastUpdated,
        },
      };
    case 'complete':
      if (typeof obj.lastUpdated !== 'string') return { kind: 'invalid' };
      return { kind: 'valid', state: { kind: 'complete', lastUpdated: obj.lastUpdated } };
    case 'stale':
      if (typeof obj.lastUpdated !== 'string') return { kind: 'invalid' };
      return { kind: 'valid', state: { kind: 'stale', lastUpdated: obj.lastUpdated } };
    case 'poison':
      if (
        typeof obj.attempts !== 'number' ||
        typeof obj.lastError !== 'string' ||
        typeof obj.lastAttempt !== 'string'
      ) return { kind: 'invalid' };
      return {
        kind: 'valid',
        state: {
          kind: 'poison',
          attempts: obj.attempts,
          lastError: obj.lastError,
          lastAttempt: obj.lastAttempt,
        },
      };
  }
}

const serialize = (state: SyncState) => JSON.stringify({ version: SCHEMA_VERSION, ...state }, null, 2);

const COMPLETE_SIZE = Buffer.byteLength(serialize({ kind: 'complete', lastUpdated: new Date(0).toISOString() }));

/**
 * Whether the sidecar says complete, judged by its size: ISO dates have a fixed
 * length, so every complete sidecar is equally long, and no other state has
 * that length. Opening 30,000 of them takes 14s on a USB drive, a stat 0.2s.
 */
export function isCompleteBySize(jsonlPath: string): boolean {
  return fs.statSync(sidecarPathFor(jsonlPath), { throwIfNoEntry: false })?.size === COMPLETE_SIZE;
}

function writeSidecar(jsonlPath: string, state: SyncState): void {
  const sidecar = sidecarPathFor(jsonlPath);
  try {
    const tmp = sidecar + '.tmp';
    fs.writeFileSync(tmp, serialize(state), 'utf-8');
    fs.renameSync(tmp, sidecar);
  } catch {
    // losing a sidecar write is non-fatal
  }
}

interface LegacyFailureEntry {
  attempts: number;
  lastError: string;
  lastAttempt: string;
}

function readLegacyGlobalFailure(jsonlPath: string): LegacyFailureEntry | null {
  try {
    const raw = fs.readFileSync(path.join(getIndexDir(), STATE_FILE), 'utf-8');
    const parsed = JSON.parse(raw);
    const entry = parsed?.failures?.[jsonlPath];
    if (
      entry &&
      typeof entry.attempts === 'number' &&
      typeof entry.lastError === 'string' &&
      typeof entry.lastAttempt === 'string'
    ) {
      return entry;
    }
  } catch {
    // missing or corrupt → no migration signal
  }
  return null;
}

function readLegacyPartial(jsonlPath: string): SyncState | null {
  let raw: string;
  try {
    raw = fs.readFileSync(legacyPartialPathFor(jsonlPath), 'utf-8');
  } catch {
    return null;
  }
  try {
    const parsed = JSON.parse(raw);
    if (
      parsed?.version === LEGACY_PARTIAL_VERSION &&
      Array.isArray(parsed.chunkSummaries) &&
      typeof parsed.totalChunks === 'number' &&
      typeof parsed.totalExchanges === 'number' &&
      typeof parsed.lastUpdated === 'string'
    ) {
      return {
        kind: 'inProgress',
        chunkSummaries: parsed.chunkSummaries as string[],
        totalChunks: parsed.totalChunks,
        totalExchanges: parsed.totalExchanges,
        lastUpdated: parsed.lastUpdated,
      };
    }
  } catch {
    // ignore corrupt partial
  }
  return null;
}

function readLegacySummary(jsonlPath: string): SyncState | null {
  let summaryStat: fs.Stats;
  try {
    summaryStat = fs.lstatSync(legacySummaryPathFor(jsonlPath));
  } catch {
    return null;
  }
  // If the source jsonl outpaces the summary, the summary is stale. When we
  // can't stat the jsonl (degenerate case), fall back to complete.
  let jsonlStat: fs.Stats | null = null;
  try {
    jsonlStat = fs.lstatSync(jsonlPath);
  } catch {
    jsonlStat = null;
  }
  const lastUpdated = summaryStat.mtime.toISOString();
  if (jsonlStat && jsonlStat.mtime.getTime() > summaryStat.mtime.getTime()) {
    return { kind: 'stale', lastUpdated };
  }
  return { kind: 'complete', lastUpdated };
}

/** What releases before sidecars left behind about a conversation. */
function readLegacyState(jsonlPath: string): SyncState | null {
  const failure = readLegacyGlobalFailure(jsonlPath);
  return readLegacyPartial(jsonlPath)
    ?? (failure && { kind: 'poison', attempts: failure.attempts, lastError: failure.lastError, lastAttempt: failure.lastAttempt })
    ?? readLegacySummary(jsonlPath);
}

function migrate(jsonlPath: string, retryAll: boolean): SyncState {
  const legacy = readLegacyState(jsonlPath);
  // RETRY_ALL skips the sidecar write so the legacy global record stays
  // authoritative for the next run when the env is unset.
  if (!legacy || (retryAll && legacy.kind === 'poison')) return { kind: 'pending' };
  writeSidecar(jsonlPath, legacy);
  return legacy;
}

export function isRetriable(state: SyncState): boolean {
  return state.kind !== 'poison' || state.attempts < MAX_ATTEMPTS;
}

/**
 * Whether a sync would still write this conversation's summary, has given it up,
 * or has nothing left to do. Writes nothing, unlike a store's load().
 */
export function summaryProgress(jsonlPath: string): 'waiting' | 'failed' | 'settled' {
  if (isCompleteBySize(jsonlPath) || !fs.existsSync(jsonlPath)) return 'settled';
  const sidecar = readSidecar(jsonlPath);
  const state = sidecar.kind === 'valid' ? sidecar.state : sidecar.kind === 'missing' ? readLegacyState(jsonlPath) : null;
  if (state?.kind === 'complete') return 'settled';
  return !state || isRetriable(state) ? 'waiting' : 'failed';
}

function walkSidecars(dir: string, out: string[]): void {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkSidecars(full, out);
    } else if (entry.isFile() && entry.name.endsWith('.sync.json')) {
      out.push(full);
    }
  }
}

export function openConversationSyncStateStore(opts?: { archiveDir?: string }): ConversationSyncStateStore {
  const archiveDir = opts?.archiveDir ?? getArchiveDir();

  const load = (jsonlPath: string): SyncState => {
    const retryAll = !!process.env.EPISODIC_MEMORY_RETRY_ALL;
    const result = readSidecar(jsonlPath);
    if (result.kind === 'valid') {
      // Honour retry-all by masking poison without rewriting the on-disk record.
      if (retryAll && result.state.kind === 'poison') return { kind: 'pending' };
      return result.state;
    }
    // Invalid sidecar bytes: do NOT migrate (would clobber diagnostic info)
    // and do NOT overwrite the file. Treat as Pending so the next sync retries.
    if (result.kind === 'invalid') return { kind: 'pending' };
    return migrate(jsonlPath, retryAll);
  };

  const save = (jsonlPath: string, next: SyncState): void => {
    writeSidecar(jsonlPath, next);
  };

  const recordFailure = (jsonlPath: string, error: string): SyncState => {
    const next = buildPoisonState(load(jsonlPath), error);
    save(jsonlPath, next);
    return next;
  };

  const clearFailure = (jsonlPath: string): void => {
    // Only act on a confirmed-poison sidecar — invalid sidecars are left in
    // place for diagnosis; missing sidecars have nothing to clear.
    const result = readSidecar(jsonlPath);
    if (result.kind === 'valid' && result.state.kind === 'poison') {
      try {
        fs.unlinkSync(sidecarPathFor(jsonlPath));
      } catch {
        // ignore
      }
    }
  };

  const markStale = (jsonlPath: string): SyncState => {
    const current = load(jsonlPath);
    if (current.kind === 'complete') {
      const next: SyncState = { kind: 'stale', lastUpdated: new Date().toISOString() };
      save(jsonlPath, next);
      return next;
    }
    return current;
  };

  const countPoison = (): number => {
    const sidecars: string[] = [];
    walkSidecars(archiveDir, sidecars);
    let count = 0;
    for (const sc of sidecars) {
      if (isCompleteBySize(sc.replace(/\.sync\.json$/, '.jsonl'))) continue;
      try {
        const parsed = JSON.parse(fs.readFileSync(sc, 'utf-8'));
        if (
          parsed?.version === SCHEMA_VERSION &&
          parsed?.kind === 'poison' &&
          typeof parsed.attempts === 'number' &&
          parsed.attempts >= MAX_ATTEMPTS
        ) {
          count++;
        }
      } catch {
        // skip corrupt sidecar
      }
    }
    return count;
  };

  return { load, save, recordFailure, clearFailure, markStale, countPoison };
}

export function openMemoryConversationSyncStateStore(): ConversationSyncStateStore {
  const map = new Map<string, SyncState>();

  const load = (jsonlPath: string): SyncState => {
    const current = map.get(jsonlPath) ?? { kind: 'pending' };
    // Mirror filesystem store: retry-all masks poison without mutating storage.
    if (process.env.EPISODIC_MEMORY_RETRY_ALL && current.kind === 'poison') {
      return { kind: 'pending' };
    }
    return current;
  };

  const save = (jsonlPath: string, next: SyncState): void => {
    map.set(jsonlPath, next);
  };

  const recordFailure = (jsonlPath: string, error: string): SyncState => {
    const next = buildPoisonState(map.get(jsonlPath) ?? { kind: 'pending' }, error);
    map.set(jsonlPath, next);
    return next;
  };

  const clearFailure = (jsonlPath: string): void => {
    const current = map.get(jsonlPath);
    if (current?.kind === 'poison') {
      map.delete(jsonlPath);
    }
  };

  const markStale = (jsonlPath: string): SyncState => {
    const current = map.get(jsonlPath) ?? { kind: 'pending' };
    if (current.kind === 'complete') {
      const next: SyncState = { kind: 'stale', lastUpdated: new Date().toISOString() };
      map.set(jsonlPath, next);
      return next;
    }
    return current;
  };

  const countPoison = (): number => {
    let count = 0;
    for (const state of map.values()) {
      if (state.kind === 'poison' && state.attempts >= MAX_ATTEMPTS) {
        count++;
      }
    }
    return count;
  };

  return { load, save, recordFailure, clearFailure, markStale, countPoison };
}
