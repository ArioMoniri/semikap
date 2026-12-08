import { describe, expect, it } from 'vitest';
import { backoffMs, NEVER_TRIED, recordResult, retryDue, type RetryState } from '../src/lib/idc/retry';

describe('IDC retry back-off', () => {
  it('doubles from the base delay and stops at the cap', () => {
    const opts = { baseMs: 2000, maxMs: 30_000 };
    expect([0, 1, 2, 3, 4, 5, 9].map((n) => backoffMs(n, opts))).toEqual([0, 2000, 4000, 8000, 16_000, 30_000, 30_000]);
  });

  it('tries the first time and never again after a success', () => {
    expect(retryDue(NEVER_TRIED, 0)).toBe(true);
    const ok = recordResult(NEVER_TRIED, true, 1000);
    expect(ok).toEqual({ failures: 0, lastFailureAt: null, ok: true });
    expect(retryDue(ok, 1_000_000)).toBe(false);
  });

  it('waits out the back-off after each failure', () => {
    const opts = { baseMs: 2000, maxMs: 30_000 };
    let s: RetryState = recordResult(NEVER_TRIED, false, 10_000);
    expect(s).toEqual({ failures: 1, lastFailureAt: 10_000, ok: false });
    expect(retryDue(s, 11_999, opts)).toBe(false);
    expect(retryDue(s, 12_000, opts)).toBe(true);
    s = recordResult(s, false, 12_000);
    expect(retryDue(s, 15_999, opts)).toBe(false);
    expect(retryDue(s, 16_000, opts)).toBe(true);
  });

  it('starts the back-off again after a success then a failure', () => {
    let s = recordResult(NEVER_TRIED, false, 0);
    s = recordResult(s, false, 2000);
    s = recordResult(s, true, 6000);
    s = recordResult(s, false, 7000);
    expect(s.failures).toBe(1);
    expect(retryDue(s, 8999, { baseMs: 2000 })).toBe(false);
    expect(retryDue(s, 9000, { baseMs: 2000 })).toBe(true);
  });

  it('uses a short default back-off', () => {
    const s = recordResult(NEVER_TRIED, false, 0);
    expect(backoffMs(1)).toBeLessThanOrEqual(5000);
    expect(retryDue(s, backoffMs(1))).toBe(true);
  });
});
