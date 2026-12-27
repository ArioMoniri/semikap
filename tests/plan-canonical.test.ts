/**
 * Slice G0 of #258: the canonical JSON form moved out of benchmark/freeze.ts
 * into plan/canonical.ts. The legacy form must stay byte-identical, so every
 * freeze hash a user already recorded still verifies; new callers (locked
 * plans) use canonicalV2.
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, settingsSha256, statisticsSha256 } from '../src/lib/benchmark/freeze';
import { sha256Hex } from '../src/lib/monitor/audit-log';
import { canonical, canonicalV2 } from '../src/lib/plan/canonical';

const MIXED = {
  b: [1, 2.5, -0, 1e21, 0.1, NaN, Infinity, -Infinity, null, undefined, 'é'],
  a: { z: true, y: undefined, x: [{ q: 'x', p: 'Z' }] },
  'ä': 'k',
  Z: 3,
};

describe('legacy canonical form (freeze hashes)', () => {
  it('pins the default comparison settings hash recorded before the move', async () => {
    expect(await settingsSha256(DEFAULT_SETTINGS)).toBe('726238a8cc05a43f1456e83a429d02f968fd5713b04f551a1c6990531afc4998');
  });

  it('pins a statistics hash over mixed values recorded before the move', async () => {
    expect(await statisticsSha256(MIXED)).toBe('1d094123bc535893843796452d642c9ac66b0b1ec5d9eae1b05361c98dc13a36');
  });
});

describe('canonical (legacy) string form', () => {
  it('is the exact string freeze hashes were taken over', () => {
    expect(canonical(MIXED)).toBe(
      '{"Z":3,"a":{"x":[{"p":"Z","q":"x"}],"z":true},"b":[1,2.5,0,1e+21,0.1,"NaN","Infinity","-Infinity",null,null,"é"],"ä":"k"}',
    );
  });

  it('is what freeze.ts hashes', async () => {
    expect(await sha256Hex(canonical(DEFAULT_SETTINGS))).toBe(await settingsSha256(DEFAULT_SETTINGS));
  });
});

describe('canonicalV2', () => {
  it('sorts keys at every depth, whatever order they were written in', () => {
    const a = { b: 1, a: { d: [{ y: 1, x: 2 }], c: 2 } };
    const b = { a: { c: 2, d: [{ x: 2, y: 1 }] }, b: 1 };
    expect(canonicalV2(a)).toBe('{"a":{"c":2,"d":[{"x":2,"y":1}]},"b":1}');
    expect(canonicalV2(b)).toBe(canonicalV2(a));
  });

  it('sorts keys by code point, not by UTF-16 code unit', () => {
    // U+FF61 is one code unit; U+1F600 is a surrogate pair starting 0xD83D.
    // By code unit the emoji sorts first; by code point it sorts last.
    const o = { '\u{1F600}': 1, '\uFF61': 2 };
    expect(canonical(o)).toBe('{"\u{1F600}":1,"\uFF61":2}');
    expect(canonicalV2(o)).toBe('{"\uFF61":2,"\u{1F600}":1}');
  });

  it('gives NFC and NFD text the same hash, in values and in keys', async () => {
    const nfc = 'Ca\u00E9n M\u00FCller';
    const nfd = 'Cae\u0301n Mu\u0308ller';
    expect(nfc).not.toBe(nfd);
    expect(await sha256Hex(canonicalV2({ [nfd]: [nfd] }))).toBe(await sha256Hex(canonicalV2({ [nfc]: [nfc] })));
    expect(canonicalV2(nfd)).toBe(JSON.stringify(nfc));
    // The legacy form does not normalise, by design.
    expect(canonical(nfd)).not.toBe(canonical(nfc));
  });

  it('refuses two keys that are equal after NFC', () => {
    expect(() => canonicalV2({ '\u00E9': 1, 'e\u0301': 2 })).toThrow(TypeError);
  });

  it('writes numbers in shortest round-trip form and refuses non-finite ones', () => {
    expect(canonicalV2([1, 1.0, 2.5, 0.1, -0, 1e21, 1e-7, 123456789012345680000])).toBe(
      '[1,1,2.5,0.1,0,1e+21,1e-7,123456789012345680000]',
    );
    expect(canonicalV2(0.1 + 0.2)).toBe('0.30000000000000004');
    for (const bad of [NaN, Infinity, -Infinity]) expect(() => canonicalV2({ a: [bad] })).toThrow(/finite/);
  });

  it('keeps nested arrays in order', () => {
    expect(canonicalV2([[3, [2, 1]], [], [[{ b: 1, a: 0 }]]])).toBe('[[3,[2,1]],[],[[{"a":0,"b":1}]]]');
    expect(canonicalV2([1, 2])).not.toBe(canonicalV2([2, 1]));
  });

  it('drops undefined object values, keeps null, and refuses undefined elsewhere', () => {
    expect(canonicalV2({ a: undefined, b: null })).toBe('{"b":null}');
    expect(canonicalV2({ a: undefined })).toBe(canonicalV2({}));
    expect(canonicalV2({ a: null })).not.toBe(canonicalV2({}));
    expect(() => canonicalV2([1, undefined])).toThrow(/undefined/);
    expect(() => canonicalV2(undefined)).toThrow(/undefined/);
  });

  it('accepts only plain JSON values', () => {
    expect(canonicalV2({ t: true, f: false, s: '' })).toBe('{"f":false,"s":"","t":true}');
    expect(canonicalV2(Object.assign(Object.create(null) as object, { a: 1 }))).toBe('{"a":1}');
    for (const bad of [1n, () => 1, Symbol('s'), new Date(0), new Map(), new Float32Array(1)]) {
      expect(() => canonicalV2({ a: bad })).toThrow(TypeError);
    }
  });

  it('names the position of a bad value, never a key or text from the data', () => {
    expect(() => canonicalV2({ 'Patient Name': [0, NaN] })).toThrow('canonicalV2: $.<key 0>[1] is not a finite number');
  });
});
