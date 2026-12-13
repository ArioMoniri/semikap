/**
 * Review › Radiology › Open remembers where the study was chosen from last
 * (lib/ui/open-source.ts, #140 flow step 9), per profile.
 */
import { describe, expect, it } from 'vitest';
import { openSourceKey, readOpenSource, writeOpenSource } from '../src/lib/ui/open-source';
import { profileScope } from '../src/lib/workspace/profiles';

function memStore() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    keys: () => [...m.keys()],
  };
}

describe('Open source memory', () => {
  it('starts at Local and keeps the last choice', () => {
    const s = memStore();
    expect(readOpenSource('p1', s)).toBe('local');
    writeOpenSource('p1', 'examples', s);
    expect(readOpenSource('p1', s)).toBe('examples');
    writeOpenSource('p1', 'idc', s);
    expect(readOpenSource('p1', s)).toBe('idc');
  });

  it('is kept per profile, under the profile’s own storage prefix', () => {
    const s = memStore();
    writeOpenSource('p1', 'examples', s);
    expect(readOpenSource('p2', s)).toBe('local');
    expect(s.keys()).toEqual([openSourceKey('p1')]);
    // Deleting a profile sweeps every key with its prefix.
    expect(openSourceKey('p1')).toBe(profileScope('p1').key('tamias.radiology.openSource.v1'));
    expect(openSourceKey('p1')).not.toBe(openSourceKey('p2'));
  });

  it('falls back to Local on a value it does not know, or blocked storage', () => {
    const s = memStore();
    s.setItem(openSourceKey('p1'), 'cloud');
    expect(readOpenSource('p1', s)).toBe('local');
    expect(readOpenSource('p1', null)).toBe('local');
    const broken = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
      removeItem: () => undefined,
    };
    expect(readOpenSource('p1', broken)).toBe('local');
    expect(() => writeOpenSource('p1', 'examples', broken)).not.toThrow();
  });
});
