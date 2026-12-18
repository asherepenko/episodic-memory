/** Age at which a hit has lost half of the most it can lose. */
export const RECENCY_HALF_LIFE_DAYS = 90;

/**
 * The most a fused score can lose to age. At 0.05 a week-old hit passes a
 * year-old one at most two ranks above it in a single RRF list.
 */
export const DEFAULT_RECENCY_WEIGHT = 0.05;

const MAX_RECENCY_WEIGHT = 0.5;
const DAY_MS = 86_400_000;

/** EPISODIC_MEMORY_RECENCY_WEIGHT, or the default when unset, non-numeric or outside [0, 0.5]. */
export function recencyWeight(env: Record<string, string | undefined> = process.env): number {
  const raw = env.EPISODIC_MEMORY_RECENCY_WEIGHT;
  const value = raw === undefined || raw.trim() === '' ? NaN : Number(raw);
  return Number.isFinite(value) && value >= 0 && value <= MAX_RECENCY_WEIGHT ? value : DEFAULT_RECENCY_WEIGHT;
}

/** Multiplier for a fused score: 1 when fresh, falling toward 1 - weight with age. */
export function recencyFactor(ageDays: number, weight: number): number {
  const age = Math.max(0, ageDays);
  return 1 - weight * (1 - 0.5 ** (age / RECENCY_HALF_LIFE_DAYS));
}

/** Rows re-sorted by score × recency factor; ties keep their input order. */
export function rankWithRecency<T>(
  items: Array<{ row: T; score: number; timestamp: string }>,
  now: Date,
  weight: number,
): T[] {
  if (weight === 0) return items.map(i => i.row);
  return items
    .map((item, index) => {
      const age = (now.getTime() - new Date(item.timestamp).getTime()) / DAY_MS;
      return { row: item.row, index, score: item.score * recencyFactor(Number.isFinite(age) ? age : 0, weight) };
    })
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map(x => x.row);
}
