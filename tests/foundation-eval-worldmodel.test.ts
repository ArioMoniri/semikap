/**
 * World-model (JEPA predictor) evaluation: layer-normed L1 / cosine latent prediction
 * error, the mean-context baseline, and mask generators. Reference values from NumPy.
 */
import { describe, expect, it } from 'vitest';
import {
  causalFutureMask,
  gatherTokens,
  latentPredictionError,
  layerNorm,
  meanContextBaseline,
  randomTubeMask,
} from '../src/lib/foundation/eval/worldmodel';

const pred = Float32Array.from([0.5, 1, 1.5, 2, 1, 1, 1, 2]);
const tgt = Float32Array.from([1, 2, 3, 4, 0, 0, 1, 3]);

describe('latent prediction error', () => {
  it('layer-normed L1 and cosine error', () => {
    const r = latentPredictionError(pred, tgt, 4, { norm: 'layernorm' });
    expect(r.l1).toBeCloseTo(0.14433771905347126, 8);
    expect(r.cosine).toBeCloseTo(0.028595479208968377, 8);
    expect(r.perTokenL1).toHaveLength(2);
  });

  it('V-JEPA loss form: layer norm on the target only', () => {
    const r = latentPredictionError(pred, tgt, 4, { norm: 'target' });
    expect(r.l1).toBeCloseTo(1.25, 6);
    expect(r.cosine).toBeCloseTo(0.6415725048059766, 6);
  });

  it('raw cosine per token without normalisation', () => {
    const r = latentPredictionError(pred, tgt, 4, { norm: 'none' });
    expect(r.perTokenCosine[0]).toBeCloseTo(1, 10);
    expect(r.perTokenCosine[1]).toBeCloseTo(0.8366600265, 9);
    expect(r.cosine).toBeCloseTo(0.08166998673296227, 10);
  });

  it('layer norm has zero mean and unit variance per token', () => {
    const ln = layerNorm(Float32Array.from([1, 2, 3, 4]), 4);
    expect(ln.reduce((a, b) => a + b, 0)).toBeCloseTo(0, 12);
    expect(ln.reduce((a, b) => a + b * b, 0) / 4).toBeCloseTo(1, 5);
  });

  it('mean-context baseline', () => {
    const ctx = Float32Array.from([1, 0, 0, 1, 0, 1, 1, 0, 2, 2, 0, 0]);
    const base = meanContextBaseline(layerNorm(ctx, 4), 4, 2);
    const r = latentPredictionError(base, layerNorm(tgt, 4), 4, { norm: 'none' });
    expect(r.l1).toBeCloseTo(1.1887947376625863, 6);
  });

  it('rejects shape mismatches', () => {
    expect(() => latentPredictionError(pred, tgt.subarray(0, 4), 4)).toThrow(/same number/);
    expect(() => latentPredictionError(pred, tgt, 3)).toThrow(/multiple/);
  });
});

describe('masks', () => {
  const grid = { t: 4, h: 4, w: 4 };

  it('causal future: context = first frames, target = the rest', () => {
    const m = causalFutureMask(grid, 3);
    expect(m.context).toHaveLength(48);
    expect(m.target).toEqual(Array.from({ length: 16 }, (_, i) => 48 + i));
    expect(() => causalFutureMask(grid, 4)).toThrow(/context frames/);
  });

  it('random tubes cover the same spatial positions in every frame, seeded', () => {
    const a = randomTubeMask(grid, 0.25, 7);
    const b = randomTubeMask(grid, 0.25, 7);
    expect(a).toEqual(b);
    expect(a.target).toHaveLength(4 * 4);
    const spatial = new Set(a.target.map((i) => i % 16));
    expect(spatial.size).toBe(4);
    const all = new Set([...a.context, ...a.target]);
    expect(all.size).toBe(64);
    expect(a.context.some((i) => a.target.includes(i))).toBe(false);
    expect(randomTubeMask(grid, 0.25, 8)).not.toEqual(a);
  });

  it('keeps at least one context and one target position', () => {
    expect(randomTubeMask(grid, 0, 1).target.length).toBe(4);
    expect(randomTubeMask(grid, 1, 1).context.length).toBe(4);
  });

  it('gathers token rows by index', () => {
    const tokens = Float32Array.from([0, 0, 1, 1, 2, 2]);
    expect(Array.from(gatherTokens(tokens, 2, [2, 0]))).toEqual([2, 2, 0, 0]);
  });
});
