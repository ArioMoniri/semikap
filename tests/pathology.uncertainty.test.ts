/**
 * Confidence layer, regions to look at first, and two runs compared on one
 * slide (issue #374). Small MADE-UP result buffers with hand-computed answers;
 * the real comparison of two tissue models on the real CPTAC-COAD example is
 * opt-in (E2E_PATHO_MODELS with the catalogue's tissue model).
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { suspiciousRegions, uncertainty, uncertaintyOutput, patchUncertainty } from '../src/lib/pathology/uncertainty';
import { compareRuns, labelAt, runLabels } from '../src/lib/pathology/run-compare';
import { classProbabilities, runTileInference } from '../src/lib/pathology/tile-inference';
import { parsePathologyManifest } from '../src/lib/pathology/manifest';
import { catalogueEntry, type DownloadEntry } from '../src/lib/pathology/model-catalog';
import { decodeRasterImage } from '../src/lib/pathology/tilesources/raster';
import type { PathologyRunOutput } from '../src/types';

const run = (o: Partial<PathologyRunOutput>): PathologyRunOutput => ({
  kind: 'heatmap',
  roi: { x: 0, y: 0, width: 4, height: 1 },
  mpp: 1,
  resultWidth: 4,
  resultHeight: 1,
  buffer: new Uint8Array(4),
  transparentLabel: null,
  provider: 'wasm',
  attempted: ['wasm'],
  durationMs: 0,
  ...o,
});

describe('uncertainty measures', () => {
  it('are 0 when certain and 1 at the most unsure, with the hand-computed values between', () => {
    for (const m of ['least-confidence', 'margin', 'entropy'] as const) {
      expect(uncertainty([1, 0], m)).toBeCloseTo(0, 9);
      expect(uncertainty([0.5, 0.5], m)).toBeCloseTo(1, 9);
      expect(uncertainty([1 / 3, 1 / 3, 1 / 3], m)).toBeCloseTo(m === 'margin' ? 1 : 1, 9);
    }
    // [0.7, 0.2, 0.1]: (1 - 0.7) · 3/2 = 0.45; 1 - (0.7 - 0.2) = 0.5; H / ln 3 = 0.7298467.
    expect(uncertainty([0.7, 0.2, 0.1], 'least-confidence')).toBeCloseTo(0.45, 9);
    expect(uncertainty([0.2, 0.7, 0.1], 'margin')).toBeCloseTo(0.5, 9);
    expect(uncertainty([0.1, 0.2, 0.7], 'entropy')).toBeCloseTo(0.7298466991620975, 9);
  });

  it('come from the class probabilities a classification run now keeps', () => {
    const soft = classProbabilities(Float32Array.from([0, Math.log(3)]), 'softmax')!;
    expect(soft[0]).toBeCloseTo(0.25, 6);
    expect(soft[1]).toBeCloseTo(0.75, 6);
    expect(classProbabilities(Float32Array.from([0]), 'sigmoid')).toEqual([0.5, 0.5]);
    expect(classProbabilities(Float32Array.from([0.8]), 'none')![1]).toBeCloseTo(0.8, 6);
    expect(classProbabilities(Float32Array.from([0.2, 0.9]), 'sigmoid')).toBeUndefined(); // independent sigmoids
  });
});

describe('confidence layer', () => {
  it('of a heatmap is the binary entropy of each pixel', () => {
    const out = uncertaintyOutput(run({ buffer: Uint8Array.from([0, 64, 128, 255]) }), 'entropy', 2);
    expect(out.kind).toBe('heatmap');
    // p = 0 and 1: certain (kept at 1 so they stay drawn); 64/255 ≈ 0.251: 0.8129 · 255 = 207; 128/255: 0.99999 · 255.
    expect(Array.from(out.buffer)).toEqual([1, 207, 255, 1]);
    // A heatmap that marks "not computed" with 0 keeps those pixels clear.
    expect(Array.from(uncertaintyOutput(run({ buffer: Uint8Array.from([0, 128, 0, 0]), transparentLabel: 0 }), 'entropy', 2).buffer)).toEqual([0, 255, 0, 0]);
  });

  it('of a classification paints each patch with its uncertainty', () => {
    const r = run({
      kind: 'classification',
      roi: { x: 0, y: 0, width: 40, height: 20 },
      resultWidth: 4,
      resultHeight: 2,
      buffer: new Uint8Array(8),
      patches: [
        { x: 0, y: 0, width: 20, height: 20, label: 0, score: 0.9, probs: [0.9, 0.1] },
        { x: 20, y: 0, width: 20, height: 20, label: 1, score: 0.5, probs: [0.5, 0.5] },
      ],
    });
    const out = uncertaintyOutput(r, 'least-confidence', 2);
    // 1 - 0.9 → 0.2 · 255 = 51; 0.5 → 255.
    expect(Array.from(out.buffer)).toEqual([51, 51, 255, 255, 51, 51, 255, 255]);
    expect(out.patches).toBeUndefined();
    // An older result without probabilities: least confidence from its top score.
    expect(patchUncertainty({ ...r, patches: [{ x: 0, y: 0, width: 1, height: 1, label: 0, score: 0.8 }] }, 'entropy', 4)[0]).toBeCloseTo((0.2 * 4) / 3, 9);
  });

  it('is refused for segmentation, which keeps no probabilities', () => {
    expect(() => uncertaintyOutput(run({ kind: 'segmentation' }), 'entropy', 2)).toThrow(/keeps no class probabilities/);
  });
});

describe('regions to look at first', () => {
  // 16 × 8 heatmap, windows of 4: a hot window at column 2 row 0, a warm one at column 0 row 1.
  const buffer = new Uint8Array(16 * 8).fill(26);
  const paint = (c: number, r: number, v: number) => {
    for (let y = r * 4; y < r * 4 + 4; y++) for (let x = c * 4; x < c * 4 + 4; x++) buffer[y * 16 + x] = v;
  };
  paint(2, 0, 255);
  paint(3, 0, 230); // next to the hot one: skipped for spread
  paint(0, 1, 200);
  const hm = run({ roi: { x: 100, y: 0, width: 160, height: 80 }, resultWidth: 16, resultHeight: 8, buffer });

  it('ranks heatmap windows by their mean, best first, without neighbours of a chosen one', () => {
    const top = suspiciousRegions(hm, { by: 'positive', window: 4, k: 3 });
    // The 4 × 2 windows: (2, 0) first; (3, 0) touches it; (0, 1) next; every other window touches one of the two.
    expect(top.map((t) => t.rect)).toEqual([
      { x: 180, y: 0, width: 40, height: 40 },
      { x: 100, y: 40, width: 40, height: 40 },
    ]);
    expect(top[0]!.score).toBeCloseTo(1, 9);
    expect(top[1]!.score).toBeCloseTo(200 / 255, 9);
  });

  it('ranks by uncertainty, and keeps only regions inside tissue when asked', () => {
    const top = suspiciousRegions(hm, { by: 'uncertainty', window: 4, k: 1 });
    // 200/255 ≈ 0.784 is the most uncertain painted value.
    expect(top[0]!.rect).toEqual({ x: 100, y: 40, width: 40, height: 40 });
    const right = suspiciousRegions(hm, { by: 'positive', window: 4, k: 5, inTissue: (x) => x > 200 });
    expect(right.every((t) => t.rect.x + t.rect.width / 2 > 200)).toBe(true);
    expect(right[0]!.rect.x).toBe(220);
  });

  it('ranks classification patches by the positive class probability', () => {
    const r = run({
      kind: 'classification',
      patches: [
        { x: 0, y: 0, width: 1, height: 1, label: 0, score: 0.9, probs: [0.9, 0.1] },
        { x: 1, y: 0, width: 1, height: 1, label: 1, score: 0.8, probs: [0.2, 0.8] },
        { x: 2, y: 0, width: 1, height: 1, label: 1, score: 0.6, probs: [0.4, 0.6] },
      ],
    });
    expect(suspiciousRegions(r, { by: 'positive', classes: 2 }).map((t) => t.rect.x)).toEqual([1, 2, 0]);
    expect(suspiciousRegions(r, { by: 'uncertainty', measure: 'margin', classes: 2 }).map((t) => t.rect.x)).toEqual([2, 1, 0]);
  });
});

describe('two runs compared', () => {
  it('counts the hand-built table and gives its kappa', () => {
    // First: 8 × 1 heatmap; second: a 4 × 1 segmentation of the same 8 px, so cells are 2 px.
    const a = run({ roi: { x: 0, y: 0, width: 8, height: 1 }, resultWidth: 8, resultHeight: 1, buffer: Uint8Array.from([255, 255, 255, 255, 0, 0, 0, 0]) });
    const b = run({ kind: 'segmentation', roi: { x: 0, y: 0, width: 8, height: 1 }, resultWidth: 4, resultHeight: 1, buffer: Uint8Array.from([1, 1, 1, 0]), transparentLabel: 0 });
    const c = compareRuns({ output: a, labels: { 0: 'not tissue', 1: 'tissue' } }, { output: b, labels: { 0: 'background', 1: 'tissue' } });
    expect(c.mode).toBe('positive');
    expect(c.cell).toEqual({ width: 2, height: 1 });
    // Cells (centres 1, 3, 5, 7): first +, +, -, -; second +, +, +, -.
    expect(c.table).toEqual([
      [1, 1],
      [0, 2],
    ]);
    expect(c.n).toBe(4);
    expect(c.agreement).toBe(0.75);
    // po 0.75, pe 0.5 · 0.25 + 0.5 · 0.75 = 0.5: kappa 0.5.
    expect(c.kappa.kappa).toBeCloseTo(0.5, 9);
    expect(Array.from(c.map.buffer)).toEqual([0, 0, 2, 0]);
  });

  it('compares multi-class runs by label name and skips cells either run leaves out', () => {
    const a = run({ kind: 'classification', roi: { x: 0, y: 0, width: 4, height: 1 }, buffer: Uint8Array.from([0, 1, 2, 255]), transparentLabel: 255 });
    const b = run({ kind: 'classification', roi: { x: 0, y: 0, width: 4, height: 1 }, buffer: Uint8Array.from([1, 0, 2, 0]), transparentLabel: 255 });
    const c = compareRuns({ output: a, labels: { 0: 'TUM', 1: 'STR', 2: 'LYM' } }, { output: b, labels: { 0: 'STR', 1: 'TUM', 2: 'DEB' } });
    expect(c.mode).toBe('labels');
    expect(c.categories).toEqual(['DEB', 'LYM', 'STR', 'TUM']);
    expect(c.n).toBe(3);
    // TUM=TUM, STR=STR, LYM vs DEB.
    expect(c.agreement).toBeCloseTo(2 / 3, 9);
    expect(labelAt(a, 3.5, 0.5)).toBeNull();
    expect(runLabels(parsePathologyManifest({ name: 'h', version: '1', license: 'MIT', mpp: 1, patch: [2, 2], stride: [2, 2], channelOrder: 'rgb', normalization: { type: 'none' }, output: { type: 'heatmap', label: 'tissue' } }))).toEqual({ 0: 'not tissue', 1: 'tissue' });
  });

  it('refuses runs with no common part', () => {
    const a = run({});
    const b = run({ roi: { x: 10, y: 0, width: 4, height: 1 } });
    expect(() => compareRuns({ output: a, labels: {} }, { output: b, labels: {} })).toThrow(/no common part/);
  });
});

const MODELS = process.env.E2E_PATHO_MODELS;
describe.skipIf(!MODELS || !existsSync(join(MODELS ?? '', 'cx-tissue-seg.onnx')))('two real tissue models on the real example slide', () => {
  it('agree on most of the section, and the uncertain pixels sit on its border', async () => {
    const { ort } = await import('../src/lib/inference/ort-runtime');
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.wasmBinary = new Uint8Array(readFileSync('node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.asyncify.wasm'));
    const image = await decodeRasterImage(new Uint8Array(readFileSync('examples/pathology/colon_he_cptac_coad.jpg')), 'jpeg', 'example');
    const roi = { x: 0, y: 0, width: image.width, height: image.height };
    // A box-filter reader, as in tests/pathology.model-catalog.real.test.ts.
    const loader = {
      async readRegion(x0: number, y0: number, w: number, h: number, tw: number, th: number) {
        const out = new Uint8ClampedArray(tw * th * 4);
        const sx = w / tw;
        const sy = h / th;
        for (let ty = 0; ty < th; ty++)
          for (let tx = 0; tx < tw; tx++) {
            let r = 0, g = 0, b = 0, n = 0;
            for (let y = Math.floor(y0 + ty * sy); y < Math.ceil(y0 + (ty + 1) * sy); y++)
              for (let x = Math.floor(x0 + tx * sx); x < Math.ceil(x0 + (tx + 1) * sx); x++) {
                if (x < 0 || y < 0 || x >= image.width || y >= image.height) continue;
                const i = (y * image.width + x) * 4;
                r += image.rgba[i]!;
                g += image.rgba[i + 1]!;
                b += image.rgba[i + 2]!;
                n++;
              }
            const o = (ty * tw + tx) * 4;
            if (n) [out[o], out[o + 1], out[o + 2], out[o + 3]] = [r / n, g / n, b / n, n >= sx * sy - 1e-6 ? 255 : 0];
          }
        return { width: tw, height: th, rgba: out };
      },
    };
    const go = async (manifest: ReturnType<typeof parsePathologyManifest>, bytes: Uint8Array) => {
      const s = await ort.InferenceSession.create(bytes, { executionProviders: ['wasm'] });
      const out = await runTileInference({
        manifest,
        slideMpp: 4,
        roi,
        loader,
        async runPatch(input, dims) {
          const o = await s.run({ [s.inputNames[0]!]: new ort.Tensor('float32', input, dims) });
          const t = o[s.outputNames[0]!]!;
          return { data: t.data as Float32Array, dims: t.dims };
        },
      });
      return { ...out, provider: 'wasm' as const, attempted: ['wasm'], durationMs: 0 };
    };
    const exManifest = parsePathologyManifest(JSON.parse(readFileSync('examples/pathology/tissue_mask.json', 'utf8')));
    const ex = await go(exManifest, new Uint8Array(readFileSync('examples/pathology/tissue_mask.onnx')));
    const cxEntry = catalogueEntry('cx-tissue-seg') as DownloadEntry;
    const cx = await go(cxEntry.manifest, new Uint8Array(readFileSync(join(MODELS!, 'cx-tissue-seg.onnx'))));
    const c = compareRuns({ output: cx, labels: runLabels(cxEntry.manifest) }, { output: ex, labels: runLabels(exManifest) });
    // Uncertain (entropy over 0.5) CxTissueSeg pixels: how many lie within 2 px (80 µm) of its own mask edge.
    const u = uncertaintyOutput(cx, 'entropy', 2);
    const W = cx.resultWidth;
    const mask = (i: number) => cx.buffer[i]! >= 128;
    let unsure = 0;
    let onEdge = 0;
    for (let i = 0; i < u.buffer.length; i++) {
      if (u.buffer[i]! < 128) continue;
      unsure++;
      const x = i % W;
      const y = Math.floor(i / W);
      let edge = false;
      for (let dy = -2; dy <= 2 && !edge; dy++)
        for (let dx = -2; dx <= 2 && !edge; dx++) {
          const j = (y + dy) * W + (x + dx);
          if (x + dx >= 0 && x + dx < W && y + dy >= 0 && y + dy < cx.resultHeight && mask(j) !== mask(i)) edge = true;
        }
      if (edge) onEdge++;
    }
    const top = suspiciousRegions(cx, { by: 'uncertainty', window: 4, k: 5 });
    console.info(
      `CxTissueSeg vs the example tissue model on the CPTAC-COAD example: ${c.n} cells of ${c.cell.width} px, agreement ${c.agreement.toFixed(3)}, ` +
        `kappa ${c.kappa.kappa.toFixed(3)} (${c.kappa.low.toFixed(3)} to ${c.kappa.high.toFixed(3)}), table ${JSON.stringify(c.table)}; ` +
        `uncertain pixels ${unsure}, ${onEdge} of them within 2 px of the mask edge; most uncertain window score ${top[0]?.score.toFixed(3)}`
    );
    expect(c.agreement).toBeGreaterThan(0.85);
    expect(c.kappa.kappa).toBeGreaterThan(0.7);
    expect(unsure).toBeGreaterThan(0);
    expect(onEdge / unsure).toBeGreaterThan(0.8);
  }, 120_000);
});
