/**
 * The address bar as the app writes it (lib/ui/address.ts): user moves are
 * always written; only a redirect yields to an address that moved on.
 */
import { describe, expect, it } from 'vitest';
import { addressTracker } from '../src/lib/ui/address';

function fakeWindow(start: string) {
  const entries = [start];
  let at = 0;
  return {
    entries,
    /** Outside the app: a link, a typed hash. Its hashchange comes later. */
    open(hash: string) {
      entries.splice(at + 1, Infinity, hash);
      at++;
    },
    env: {
      hash: () => entries[at]!,
      push(h: string) {
        entries.splice(at + 1, Infinity, h);
        at++;
      },
      replace(h: string) {
        entries[at] = h;
      },
    },
  };
}

describe('the address bar', () => {
  it('a user move while a hashchange is pending is still written (a shortcut right after load)', () => {
    const w = fakeWindow('#/home');
    const a = addressTracker(w.env);
    w.open('#/evaluate/new/cases?kind=foundation');
    // Alt+Shift+2 before the app read the link: history is written as on any move.
    a.apply({ mode: 'push', hash: '#/review/radiology/open' });
    expect(w.env.hash()).toBe('#/review/radiology/open');
    expect(w.entries).toEqual(['#/home', '#/evaluate/new/cases?kind=foundation', '#/review/radiology/open']);
    expect(a.movedOn('#/review/radiology/open')).toBe(false);
  });

  it('a redirect yields to an address that moved on, and goes ahead once it is read', () => {
    const w = fakeWindow('#/evaluate/new/cases');
    const a = addressTracker(w.env);
    w.open('#/evaluate/new/cases?kind=foundation');
    expect(a.redirect('#/evaluate/new/type', '#/evaluate/new/cases')).toBe(false);
    expect(w.env.hash()).toBe('#/evaluate/new/cases?kind=foundation');
    a.read();
    expect(a.redirect('#/evaluate/new/type', '#/evaluate/new/cases?kind=foundation')).toBe(true);
    expect(w.env.hash()).toBe('#/evaluate/new/type');
    expect(w.entries).toHaveLength(2);
  });

  it('cannot stay stuck: an address that names what the app shows has not moved on', () => {
    const w = fakeWindow('#/home');
    const a = addressTracker(w.env);
    // Some code wrote history without the tracker, to the page on screen.
    w.env.replace('#/evaluate');
    expect(a.movedOn('#/evaluate')).toBe(false);
    expect(a.redirect('#/evaluate/new/type', '#/evaluate')).toBe(true);
    // Any later write or read brings it up to date.
    w.env.replace('#/settings');
    a.apply(null);
    expect(a.movedOn('#/home')).toBe(false);
  });
});
