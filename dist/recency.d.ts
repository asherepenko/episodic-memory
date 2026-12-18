/** Age at which a hit has lost half of the most it can lose. */
export declare const RECENCY_HALF_LIFE_DAYS = 90;
/**
 * The most a fused score can lose to age. At 0.05 a week-old hit passes a
 * year-old one at most two ranks above it in a single RRF list.
 */
export declare const DEFAULT_RECENCY_WEIGHT = 0.05;
/** EPISODIC_MEMORY_RECENCY_WEIGHT, or the default when unset, non-numeric or outside [0, 0.5]. */
export declare function recencyWeight(env?: Record<string, string | undefined>): number;
/** Multiplier for a fused score: 1 when fresh, falling toward 1 - weight with age. */
export declare function recencyFactor(ageDays: number, weight: number): number;
/** Rows re-sorted by score × recency factor; ties keep their input order. */
export declare function rankWithRecency<T>(items: Array<{
    row: T;
    score: number;
    timestamp: string;
}>, now: Date, weight: number): T[];
