/**
 * When to check an IDC service again after it failed (the image proxy ping
 * and the collection list in the IDC browser).
 *
 * A request that succeeded is not repeated. After a failure, the next
 * search may try again once a short back-off has passed: 2 s after the
 * first failure, then doubling up to 30 s, so repeated searches do not
 * hammer a service that is down. An explicit Retry ignores the back-off.
 */

export interface RetryState {
  /** Failures in a row since the last success. */
  failures: number;
  /** When the last failure happened (ms), or null. */
  lastFailureAt: number | null;
  /** Result of the last attempt; null before the first. */
  ok: boolean | null;
}

export interface BackoffOptions {
  baseMs?: number;
  maxMs?: number;
}

const BASE_MS = 2000;
const MAX_MS = 30_000;

export const NEVER_TRIED: RetryState = { failures: 0, lastFailureAt: null, ok: null };

/** Wait after `failures` failures in a row: 0, base, 2·base, 4·base … up to the cap. */
export function backoffMs(failures: number, { baseMs = BASE_MS, maxMs = MAX_MS }: BackoffOptions = {}): number {
  if (failures <= 0) return 0;
  return Math.min(baseMs * 2 ** (failures - 1), maxMs);
}

/** Whether an automatic attempt (on search) should run at `now`. */
export function retryDue(state: RetryState, now: number, opts?: BackoffOptions): boolean {
  if (state.ok === true) return false;
  if (state.failures === 0 || state.lastFailureAt === null) return true;
  return now - state.lastFailureAt >= backoffMs(state.failures, opts);
}

/** The state after an attempt that succeeded (`ok`) or failed at `now`. */
export function recordResult(state: RetryState, ok: boolean, now: number): RetryState {
  return ok
    ? { failures: 0, lastFailureAt: null, ok: true }
    : { failures: state.failures + 1, lastFailureAt: now, ok: false };
}
