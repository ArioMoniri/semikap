import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseManifest } from '../src/lib/inference/manifest';

const base = () => JSON.parse(readFileSync('examples/threshold_seg.json', 'utf8')) as Record<string, unknown>;

describe('manifest orientation', () => {
  it('defaults to native when the field is absent', () => {
    const m = base();
    delete m.orientation;
    expect(parseManifest(m).orientation).toBe('native');
  });

  it('accepts native and three-letter axis codes', () => {
    for (const o of ['native', 'RAS', 'LPS', 'LAS', 'RAI', 'PIR']) {
      expect(parseManifest({ ...base(), orientation: o }).orientation).toBe(o);
    }
  });

  it('rejects invalid codes with a precise message', () => {
    for (const o of ['RRS', 'ras', 'XYZ', 7]) {
      expect(() => parseManifest({ ...base(), orientation: o })).toThrow(/orientation/);
    }
  });
});
