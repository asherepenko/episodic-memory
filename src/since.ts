/** A bad command line: the caller prints the message and usage, then exits 2. */
export class UsageError extends Error {}

const SINCE = /^(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;

/** The literal date, before any offset, must exist on the calendar. */
function realDate(y: number, m: number, d: number): boolean {
  const t = new Date(0);
  t.setUTCFullYear(y, m - 1, d);
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

/** Parse a `--since` value to ISO 8601 UTC with milliseconds, the form stored in the index. */
export function parseSince(value: string): string {
  const m = SINCE.exec(value);
  const ms = Date.parse(value);
  if (!m || !Number.isFinite(ms) || !realDate(Number(m[1]), Number(m[2]), Number(m[3]))) {
    throw new UsageError(`invalid --since "${value}"`);
  }
  const iso = new Date(ms).toISOString();
  if (!/^\d{4}-/.test(iso)) throw new UsageError(`--since "${value}" is outside years 0000-9999`);
  return iso;
}
