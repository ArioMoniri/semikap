import { describe, expect, it } from 'vitest';
import { erf, erfc, normalCdf, normalTwoTailedP } from '../src/lib/stats/normal';

// Reference values: scipy.special.erfc / erf and 2·scipy.stats.norm.sf, SciPy 1.18.1.
const ERFC: [number, number, number][] = [
  [0, 1.0, 0.0],
  [1e-8, 0.9999999887162083, 1.1283791670955125e-8],
  [0.1, 0.8875370839817152, 0.1124629160182849],
  [0.5, 0.4795001221869535, 0.5204998778130465],
  [1, 0.15729920705028516, 0.8427007929497148],
  [1.2, 0.08968602177036462, 0.9103139782296353],
  [1.3, 0.06599205505934758, 0.9340079449406524],
  [2, 0.004677734981047266, 0.9953222650189527],
  [3, 2.2090496998585445e-5, 0.9999779095030014],
  [5, 1.5374597944280347e-12, 0.9999999999984626],
  [8, 1.1224297172982928e-29, 1.0],
  [12, 1.3562611692059047e-64, 1.0],
];
const P2: [number, number][] = [
  [0, 1.0],
  [0.5, 0.6170750774519738],
  [1.959963984540054, 0.05],
  [3, 0.0026997960632601866],
  [5, 5.733031437583866e-7],
  [7, 2.55962508777167e-12],
  [10, 1.523970604832094e-23],
];

const rel = (a: number, b: number) => (b === 0 ? Math.abs(a) : Math.abs(a - b) / Math.abs(b));

describe('erfc / erf with relative accuracy in the tails (= scipy.special)', () => {
  it('erfc matches SciPy to 1e-12 relative, from 0 to the far tail', () => {
    for (const [x, c] of ERFC) expect(rel(erfc(x), c), `erfc(${x})`).toBeLessThan(1e-12);
  });
  it('erf matches SciPy, including tiny arguments (relative, not absolute)', () => {
    for (const [x, , e] of ERFC) expect(rel(erf(x), e), `erf(${x})`).toBeLessThan(1e-12);
    expect(erf(-0.5)).toBe(-erf(0.5));
    expect(erfc(-1)).toBeCloseTo(2 - 0.15729920705028516, 14);
  });
  it('two-tailed normal p = 2·norm.sf(|z|), exactly 1 at z = 0', () => {
    for (const [z, p] of P2) expect(rel(normalTwoTailedP(z), p), `p(${z})`).toBeLessThan(1e-12);
    expect(normalTwoTailedP(0)).toBe(1);
    expect(normalTwoTailedP(-3)).toBe(normalTwoTailedP(3));
    expect(normalCdf(0)).toBe(0.5);
    expect(rel(normalCdf(-5), 2.866515718791933e-7)).toBeLessThan(1e-12);
  });
});
