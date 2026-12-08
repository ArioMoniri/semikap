import { describe, expect, it } from 'vitest';
import { FOCUS_TTL_MS, clearAlertsFocus, onAlertsFocus, peekAlertsFocus, requestAlertsFocus } from '../src/lib/monitor/focus-firing';

/** Home's Decide and Settings' link hand Alerts what to open, in memory (no router change). */
describe('the Alerts focus request', () => {
  it('holds one request until Alerts clears it', () => {
    expect(peekAlertsFocus()).toBeNull();
    requestAlertsFocus({ kind: 'firing', key: 'input|psi|kvp' });
    expect(peekAlertsFocus()).toEqual({ kind: 'firing', key: 'input|psi|kvp' });
    // Peeking does not take it: Alerts may still be reading the audit log.
    expect(peekAlertsFocus()).toEqual({ kind: 'firing', key: 'input|psi|kvp' });
    requestAlertsFocus({ kind: 'audit' });
    expect(peekAlertsFocus()).toEqual({ kind: 'audit' });
    clearAlertsFocus();
    expect(peekAlertsFocus()).toBeNull();
  });

  it('tells a mounted Alerts about a new request, until it unsubscribes', () => {
    let calls = 0;
    const off = onAlertsFocus(() => calls++);
    requestAlertsFocus({ kind: 'audit' });
    expect(calls).toBe(1);
    off();
    requestAlertsFocus({ kind: 'audit' });
    expect(calls).toBe(1);
    clearAlertsFocus();
  });

  it('a request no one took expires, so it cannot fire later unasked', () => {
    requestAlertsFocus({ kind: 'audit' }, 1_000);
    expect(peekAlertsFocus(1_000 + FOCUS_TTL_MS - 1)).toEqual({ kind: 'audit' });
    expect(peekAlertsFocus(1_000 + FOCUS_TTL_MS + 1)).toBeNull();
    // Expired means gone, not just hidden.
    expect(peekAlertsFocus(1_000)).toBeNull();
  });
});
