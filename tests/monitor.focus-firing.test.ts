import { describe, expect, it } from 'vitest';
import { clearAlertsFocus, onAlertsFocus, peekAlertsFocus, requestAlertsFocus } from '../src/lib/monitor/focus-firing';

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
});
