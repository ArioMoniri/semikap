/**
 * Patch embeddings, similarity search and the in-app linear probe (issue
 * #373). The patch grid and the tissue share run on a real slide (the GTEx
 * H&E DICOM fixture from IDC, CC BY 4.0, 0.4942 µm/px); the index and the
 * probe are checked on tiny MADE-UP vectors with hand-computed answers.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { cellsIn, patchGrid, tissueShare } from '../src/lib/pathology/embeddings/patch-grid';
import { EmbeddingIndex } from '../src/lib/pathology/embeddings/index';
import { predictProbe, trainProbe } from '../src/lib/pathology/embeddings/logreg';
import { probeBytes, probeManifest, probeOutput, similarityManifest, similarityOutput, type EncoderInfo } from '../src/lib/pathology/embeddings/results';
import { openSlide } from '../src/lib/pathology/tilesources/index';

const GTEX = 'tests/fixtures/pathology/dicom-wsi/gtex/level-0.dcm';
const sigmoid = (v: number) => 1 / (1 + Math.exp(-v));

describe('patch grid', () => {
  it('lays encoder patches at the encoder µm/px over the region, from the slide µm/px on each axis', () => {
    const g = patchGrid({ x: 0, y: 0, width: 1920, height: 1440 }, { x: 0.4942, y: 0.4942 }, 0.5, 224);
    const step = (224 * 0.5) / 0.4942;
    expect(g.stepX).toBeCloseTo(step, 9);
    expect([g.cols, g.rows]).toEqual([Math.ceil(1920 / step), Math.ceil(1440 / step)]);
    expect([g.cols, g.rows]).toEqual([9, 7]);
    expect(g.cells).toHaveLength(63);
    expect(g.cells[10]).toMatchObject({ col: 1, row: 1, x: step, y: step, width: step, height: step });
    // Non-square pixels: the steps differ.
    const a = patchGrid({ x: 100, y: 50, width: 400, height: 400 }, { x: 0.25, y: 0.5 }, 1, 100);
    expect([a.stepX, a.stepY]).toEqual([400, 200]);
    expect([a.cols, a.rows]).toEqual([1, 2]);
    expect(a.cells[1]).toMatchObject({ x: 100, y: 250 });
  });

  it('refuses a grid over the limit and a missing resolution', () => {
    expect(() => patchGrid({ x: 0, y: 0, width: 10000, height: 10000 }, { x: 0.25, y: 0.25 }, 0.5, 224, 100)).toThrow(/patches at the encoder's 0.5 µm\/px, over the 100 limit/);
    expect(() => patchGrid({ x: 0, y: 0, width: 10, height: 10 }, { x: 0, y: 0 }, 0.5, 224)).toThrow(/scan resolution/);
  });

  it('finds the cells whose centre is in a rectangle', () => {
    const g = patchGrid({ x: 0, y: 0, width: 300, height: 200 }, { x: 1, y: 1 }, 1, 100);
    expect(cellsIn(g.cells, { x: 0, y: 0, width: 150, height: 100 })).toEqual([0]);
    expect(cellsIn(g.cells, { x: 40, y: 40, width: 200, height: 120 })).toEqual([0, 1, 3, 4]);
  });

  it('tells bare glass from tissue on the real GTEx slide', async () => {
    const loader = await openSlide({ bytes: new Uint8Array(readFileSync(GTEX)), filename: 'level-0.dcm' });
    try {
      // Tile 0 is glass (mean RGB 243, 243, 243 in fixtures.json); tile 1 is stained tissue (213, 166, 187).
      const glass = await loader.readRegion(0, 0, 240, 240, 240, 240);
      const tissue = await loader.readRegion(240, 0, 240, 240, 240, 240);
      expect(tissueShare(glass.rgba)).toBeLessThan(0.05);
      expect(tissueShare(tissue.rgba)).toBeGreaterThan(0.6);
    } finally {
      loader.dispose();
    }
    const outside = new Uint8ClampedArray(16); // transparent: outside the slide
    expect(tissueShare(outside)).toBe(0);
  });
});

describe('embedding index', () => {
  it('ranks by exact cosine, identical first, ties in index order, and skips excluded rows', () => {
    const ix = new EmbeddingIndex(2, 1);
    ix.add(Float32Array.from([1, 0, 0, 1, 3, 3, 2, 0, -1, 0]));
    expect(ix.size).toBe(5);
    expect(Array.from(ix.row(3))).toEqual([1, 0]); // stored normalised
    const top = ix.topK(Float32Array.from([5, 0]), 5);
    expect(top.map((n) => n.index)).toEqual([0, 3, 2, 1, 4]);
    expect(top[0]!.score).toBeCloseTo(1, 6);
    expect(top[2]!.score).toBeCloseTo(Math.SQRT1_2, 6);
    expect(top[4]!.score).toBeCloseTo(-1, 6);
    expect(ix.topK(Float32Array.from([1, 0]), 2, new Set([0])).map((n) => n.index)).toEqual([3, 2]);
  });

  it('makes a region query from the mean of its patches', () => {
    const ix = new EmbeddingIndex(2);
    ix.add(Float32Array.from([1, 0, 0, 1]));
    const q = ix.meanOf([0, 1]);
    expect(q[0]).toBeCloseTo(Math.SQRT1_2, 6);
    expect(q[1]).toBeCloseTo(Math.SQRT1_2, 6);
    expect(() => ix.meanOf([])).toThrow(/No patch/);
    expect(() => ix.scores(Float32Array.from([1, 2, 3]))).toThrow(/3 values, not 2/);
  });
});

describe('linear probe', () => {
  it('reaches the hand-computed optimum of a two-point problem', () => {
    // x = +1 is class 1, x = -1 is class 0. By symmetry the logit gap is 2w x with the optimum
    // where d/dw [log(1 + e^(-2w)) + λ w²] = 0, that is λ w = σ(-2w); bisection gives w.
    const lambda = 0.1;
    let lo = 0;
    let hi = 10;
    for (let i = 0; i < 200; i++) {
      const w = (lo + hi) / 2;
      if (lambda * w - sigmoid(-2 * w) > 0) hi = w;
      else lo = w;
    }
    const w = (lo + hi) / 2;
    const p = trainProbe(Float32Array.from([1, -1]), [1, 0], ['a', 'b'], { lambda, tol: 1e-10, maxIter: 20000 });
    expect(p.weights[1]! - p.weights[0]!).toBeCloseTo(2 * w, 5);
    expect(p.weights[0]!).toBeCloseTo(-w, 5);
    expect(p.bias[0]! - p.bias[1]!).toBeCloseTo(0, 6);
    const probs = predictProbe(p, Float32Array.from([1, -1]));
    expect(probs[1]).toBeCloseTo(sigmoid(2 * w), 5);
    expect(probs[2]).toBeCloseTo(sigmoid(2 * w), 5);
  });

  it('separates three separable classes, the same way on every run', () => {
    // Three clusters in 2-D.
    const pts = [
      [2, 0], [2.2, 0.3], [1.8, -0.2],
      [0, 2], [0.3, 2.1], [-0.2, 1.9],
      [-2, -2], [-2.1, -1.7], [-1.8, -2.2],
    ];
    const x = Float32Array.from(pts.flat());
    const y = [0, 0, 0, 1, 1, 1, 2, 2, 2];
    const a = trainProbe(x, y, ['r', 'g', 'b']);
    const b = trainProbe(x, y, ['r', 'g', 'b']);
    expect(Array.from(a.weights)).toEqual(Array.from(b.weights));
    const probs = predictProbe(a, x);
    for (let i = 0; i < 9; i++) {
      const row = Array.from(probs.slice(i * 3, i * 3 + 3));
      expect(row.indexOf(Math.max(...row)), `point ${i}`).toBe(y[i]);
      expect(row.reduce((s, v) => s + v, 0)).toBeCloseTo(1, 6);
    }
    expect(a.counts).toEqual([3, 3, 3]);
  });

  it('weighs classes the same when one has more regions', () => {
    // Ten points of class 0 at x = 1, one of class 1 at x = -1: balanced, the boundary sits at 0.
    const x = Float32Array.from([...Array(10).fill(1), -1]);
    const y = [...Array(10).fill(0), 1];
    const bal = trainProbe(x, y, ['a', 'b'], { lambda: 0.1, tol: 1e-9, maxIter: 20000 });
    const at0 = predictProbe(bal, Float32Array.from([0]));
    expect(at0[0]).toBeCloseTo(0.5, 3);
    const raw = trainProbe(x, y, ['a', 'b'], { lambda: 0.1, balanced: false, tol: 1e-9, maxIter: 20000 });
    expect(predictProbe(raw, Float32Array.from([0]))[0]!).toBeGreaterThan(0.6);
  });

  it('says which class has no region yet', () => {
    expect(() => trainProbe(Float32Array.from([1, 2]), [0, 0], ['tumour', 'stroma'])).toThrow('No region is labelled stroma yet.');
    expect(() => trainProbe(Float32Array.from([1]), [0], ['one'])).toThrow(/two classes/);
  });
});

describe('results as run outputs', () => {
  const grid = patchGrid({ x: 0, y: 0, width: 300, height: 200 }, { x: 1, y: 1 }, 0.5, 200);
  const enc: EncoderInfo = { name: 'enc', version: '1', sha256: 'a'.repeat(64), licence: 'CC-BY-4.0', mpp: 0.5, size: 200 };

  it('draws similarity per patch, scaled to the slide range, glass clear', () => {
    // 3 × 2 grid of 100 px patches; cells 0, 2 and 4 embedded.
    const out = similarityOutput(grid, [0, 2, 4], Float32Array.from([0.9, 0.5, 0.7]), enc, { x: 1, y: 1 });
    expect([out.kind, out.resultWidth, out.resultHeight, out.mpp]).toEqual(['heatmap', 3, 2, 100]);
    expect(Array.from(out.buffer)).toEqual([255, 0, 1, 0, 128, 0]);
    expect(out.transparentLabel).toBe(0);
    expect(out.roi).toEqual({ x: 0, y: 0, width: 300, height: 200 });
    expect(similarityManifest(enc)).toMatchObject({ mpp: 0.5, patch: [200, 200], output: { type: 'heatmap' } });
  });

  it('draws the probe class per patch with its probability', () => {
    const probs = Float32Array.from([0.8, 0.2, 0.3, 0.7]);
    const out = probeOutput(grid, [1, 5], probs, 2, enc, { x: 1, y: 1 });
    expect(Array.from(out.buffer)).toEqual([255, 0, 255, 255, 255, 1]);
    expect(out.transparentLabel).toBe(255);
    expect(out.patches).toEqual([
      { x: 100, y: 0, width: 100, height: 100, label: 0, score: expect.closeTo(0.8, 6), probs: [expect.closeTo(0.8, 6), expect.closeTo(0.2, 6)] },
      { x: 200, y: 100, width: 100, height: 100, label: 1, score: expect.closeTo(0.7, 6), probs: [expect.closeTo(0.3, 6), expect.closeTo(0.7, 6)] },
    ]);
    const probe = trainProbe(Float32Array.from([1, -1]), [0, 1], ['tumour', 'stroma']);
    const m = probeManifest(enc, probe);
    expect(m).toMatchObject({ name: 'Linear probe on enc', version: '2 patches', output: { type: 'classification', labels: { 0: 'tumour', 1: 'stroma' } } });
    // Traced by the encoder's hash and the probe's numbers.
    const bytes = probeBytes(enc, probe);
    expect(new TextDecoder().decode(bytes.subarray(0, 65))).toBe(`${'a'.repeat(64)}\n`);
    expect(bytes.length).toBeGreaterThan(64 + 4 * probe.weights.length);
  });
});
