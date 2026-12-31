/**
 * Stain normalisation (#391): Macenko and Reinhard.
 *
 * - Macenko recovers the stain vectors that made a set of pixels.
 * - The default targets are the fits of the example section (CPTAC-COAD via
 *   NCI IDC, CC BY 4.0).
 * - A real slide from another source and scanner (a GTEx H&E slide via NCI
 *   IDC, CC BY 4.0, tests/fixtures/pathology/dicom-wsi/gtex) normalised to
 *   the example's fit: its refitted colours move to the target.
 * - Normalising a picture to its own fit leaves it nearly as it was.
 * - The manifest option is read strictly, and a run with it records the
 *   method, the target and the fit in the result.
 */
import { readFileSync } from 'node:fs';
import jpeg from 'jpeg-js';
import { describe, expect, it } from 'vitest';
import { exampleSection } from '../e2e/fixtures/qc-blur';
import { HE, type Vec3 } from '../src/lib/pathology/baseline/deconvolution';
import { applyStainNorm, EXAMPLE_TARGETS, fitMacenko, fitReinhard, stainNormRecord } from '../src/lib/pathology/baseline/stain-norm';
import { stainTarget } from '../src/lib/pathology/baseline/stain-run';
import { parseDicomWsiInstance } from '../src/lib/pathology/tilesources/dicom-wsi';
import { parsePathologyManifest } from '../src/lib/pathology/manifest';
import { runTileInference } from '../src/lib/pathology/tile-inference';
import { buildResultSidecar } from '../src/lib/pathology/export';

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const dist = (a: readonly number[], b: readonly number[]) => Math.hypot(...a.map((v, i) => v - b[i]!));

/** The GTEx level-1 cut (960 × 720 px, 0.99 µm/px), its 12 JPEG frames decoded and put in place. */
function gtex(): { rgba: Uint8ClampedArray; width: number; height: number } {
  const inst = parseDicomWsiInstance(new Uint8Array(readFileSync('tests/fixtures/pathology/dicom-wsi/gtex/level-1.dcm')));
  const W = inst.totalColumns;
  const H = inst.totalRows;
  const tw = inst.tileColumns;
  const th = inst.tileRows;
  const cols = Math.ceil(W / tw);
  const rgba = new Uint8ClampedArray(W * H * 4);
  for (let k = 0; k < inst.frames; k++) {
    const d = jpeg.decode(inst.frame(k), { useTArray: true, formatAsRGBA: true });
    const x0 = (k % cols) * tw;
    const y0 = Math.floor(k / cols) * th;
    for (let y = 0; y < Math.min(th, H - y0); y++) rgba.set(d.data.subarray(y * d.width * 4, (y * d.width + Math.min(tw, W - x0)) * 4), ((y0 + y) * W + x0) * 4);
  }
  return { rgba, width: W, height: H };
}

describe('Macenko', () => {
  it('recovers the stain vectors that made the pixels', () => {
    const [h, e] = HE.vectors;
    const px: number[] = [];
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i < 5000; i++) {
      const a = 0.2 + rnd() * 1.0;
      const b = 0.2 + rnd() * 0.8;
      for (let c = 0; c < 3; c++) px.push(Math.round(255 * 10 ** -(a * h[c]! + b * e[c]!)));
      px.push(255);
    }
    const f = fitMacenko(Uint8ClampedArray.from(px));
    expect(dot(f.vectors[0], h)).toBeGreaterThan(0.99);
    expect(dot(f.vectors[1], e)).toBeGreaterThan(0.95);
  }, 60_000);

  it('refuses a picture with no tissue', () => {
    expect(() => fitMacenko(new Uint8ClampedArray(64 * 4).fill(250))).toThrow(/Too little tissue/);
    expect(() => fitReinhard(new Uint8ClampedArray(64 * 4).fill(250))).toThrow(/Too little tissue/);
  }, 60_000);
});

describe('on real slides', () => {
  it('the default targets are the example section’s fits', () => {
    const ex = exampleSection();
    const m = fitMacenko(ex.data);
    const r = fitReinhard(ex.data);
    const t = EXAMPLE_TARGETS;
    m.vectors.forEach((v, i) => v.forEach((x, j) => expect(x).toBeCloseTo(t.macenko.vectors[i]![j]!, 3)));
    m.maxC.forEach((x, i) => expect(x).toBeCloseTo(t.macenko.maxC[i]!, 3));
    r.mean.forEach((x, i) => expect(x).toBeCloseTo(t.reinhard.mean[i]!, 3));
    r.std.forEach((x, i) => expect(x).toBeCloseTo(t.reinhard.std[i]!, 3));
  }, 60_000);

  it('moves another lab’s slide (GTEx) to the example’s colours', () => {
    const g = gtex();
    // Reinhard: the refitted lαβ statistics land on the target.
    const r0 = fitReinhard(g.rgba);
    const rn = g.rgba.slice();
    applyStainNorm(rn, { source: r0, target: EXAMPLE_TARGETS.reinhard });
    const r1 = fitReinhard(rn);
    const before = dist([...r0.mean, ...r0.std], [...EXAMPLE_TARGETS.reinhard.mean, ...EXAMPLE_TARGETS.reinhard.std]);
    const after = dist([...r1.mean, ...r1.std], [...EXAMPLE_TARGETS.reinhard.mean, ...EXAMPLE_TARGETS.reinhard.std]);
    expect(after).toBeLessThan(before / 3);
    // Macenko: the refitted stain vectors and maxima move to the target's.
    const m0 = fitMacenko(g.rgba);
    const mn = g.rgba.slice();
    applyStainNorm(mn, { source: m0, target: EXAMPLE_TARGETS.macenko });
    const m1 = fitMacenko(mn);
    const t = EXAMPLE_TARGETS.macenko;
    expect(dot(m1.vectors[0], t.vectors[0])).toBeGreaterThan(dot(m0.vectors[0], t.vectors[0]));
    expect(dist(m1.maxC, t.maxC)).toBeLessThan(dist(m0.maxC, t.maxC));
    console.log(
      JSON.stringify({
        reinhard: { before: Number(before.toFixed(4)), after: Number(after.toFixed(4)) },
        macenko: {
          hCosBefore: Number(dot(m0.vectors[0], t.vectors[0]).toFixed(4)),
          hCosAfter: Number(dot(m1.vectors[0], t.vectors[0]).toFixed(4)),
          maxCBefore: m0.maxC.map((x) => Number(x.toFixed(3))),
          maxCAfter: m1.maxC.map((x) => Number(x.toFixed(3))),
          target: t.maxC,
        },
      }),
    );
  }, 60_000);

  it('leaves a picture nearly as it was when normalised to its own fit', () => {
    const ex = exampleSection();
    for (const fit of [fitMacenko(ex.data), fitReinhard(ex.data)]) {
      const out = ex.data.slice();
      applyStainNorm(out, { source: fit, target: fit });
      let d = 0;
      let n = 0;
      for (let i = 0; i < out.length; i += 4 * 17) {
        for (let c = 0; c < 3; c++) d += Math.abs(out[i + c]! - ex.data[i + c]!);
        n += 3;
      }
      // Macenko keeps only the two stains' part of each pixel; Reinhard is exact up to rounding.
      expect(d / n, fit.method).toBeLessThan(fit.method === 'reinhard' ? 1 : 6);
    }
  }, 60_000);
});

describe('the model manifest option and the run record', () => {
  const base = {
    name: 'Tissue mask',
    version: '1',
    license: 'Apache-2.0',
    mpp: 4,
    patch: [64, 64],
    stride: [64, 64],
    channelOrder: 'rgb',
    normalization: { type: 'none' },
    output: { type: 'segmentation', labels: { 0: 'background', 1: 'tissue' } },
  };

  it('is read strictly', () => {
    expect(parsePathologyManifest(base).stainNormalization).toBeUndefined();
    expect(parsePathologyManifest({ ...base, stainNormalization: { method: 'reinhard' } }).stainNormalization).toEqual({ method: 'reinhard' });
    const m = parsePathologyManifest({ ...base, stainNormalization: { method: 'macenko', target: { vectors: [[2, 0, 0], [0, 3, 0]], maxC: [1, 0.5] } } });
    expect(m.stainNormalization).toEqual({ method: 'macenko', target: { vectors: [[1, 0, 0], [0, 1, 0]], maxC: [1, 0.5] } });
    expect(() => parsePathologyManifest({ ...base, stainNormalization: { method: 'vahadane' } })).toThrow(/"method" must be "macenko" or "reinhard"/);
    expect(() => parsePathologyManifest({ ...base, stainNormalization: { method: 'reinhard', extra: 1 } })).toThrow(/unknown key "extra"/);
    expect(() => parsePathologyManifest({ ...base, stainNormalization: { method: 'reinhard', target: { mean: [0, 0, 0], std: [0, 1, 1] } } })).toThrow(/std above 0/);
    expect(stainTarget({ method: 'reinhard' })).toBe(EXAMPLE_TARGETS.reinhard);
  }, 60_000);

  it('normalises every patch of a run on the example section and records it', async () => {
    const ex = exampleSection();
    const manifest = parsePathologyManifest({ ...base, stainNormalization: { method: 'reinhard' } });
    const W = 256;
    const H = 128;
    const loader = {
      async readRegion(x: number, y: number, w: number, h: number, tw: number, th: number) {
        const rgba = new Uint8ClampedArray(tw * th * 4);
        for (let j = 0; j < th; j++)
          for (let i = 0; i < tw; i++) {
            const sx = Math.min(ex.width - 1, Math.floor(1024 + x + ((i + 0.5) * w) / tw));
            const sy = Math.min(ex.height - 1, Math.floor(256 + y + ((j + 0.5) * h) / th));
            rgba.set(ex.data.subarray((sy * ex.width + sx) * 4, (sy * ex.width + sx) * 4 + 4), (j * tw + i) * 4);
          }
        return { rgba, width: tw, height: th };
      },
    };
    const inputs: Float32Array[] = [];
    const r = await runTileInference({
      loader,
      manifest,
      roi: { x: 0, y: 0, width: W, height: H },
      slideMpp: 4,
      async runPatch(input, dims) {
        inputs.push(input.slice());
        return { data: new Float32Array(2 * dims[2] * dims[3]), dims: [1, 2, dims[2], dims[3]] };
      },
    });
    expect(r.stainNormalization!.method).toBe('reinhard');
    expect(r.stainNormalization!.target).toEqual(stainNormRecord({ source: EXAMPLE_TARGETS.reinhard, target: EXAMPLE_TARGETS.reinhard }).target);
    // The input differs from the stored pixels: the patches were normalised.
    const raw = await loader.readRegion(0, 0, 64, 64, 64, 64);
    expect(Math.abs(inputs[0]![0]! - raw.rgba[0]! / 255)).toBeGreaterThan(0);
    const sidecar = buildResultSidecar({
      appVersion: 'test',
      slide: { name: 'x', bytes: new Uint8Array(1) } as never,
      model: { manifest, fileName: 'm.onnx', sha256: 'a'.repeat(64) },
      result: { ...r, provider: 'wasm', attempted: ['wasm'], durationMs: 1 } as never,
      files: {},
    } as never) as { model: { stainNormalization?: unknown }; result: { stainNormalization?: { method: string } } };
    expect(sidecar.model.stainNormalization).toEqual({ method: 'reinhard' });
    expect(sidecar.result.stainNormalization!.method).toBe('reinhard');
  }, 60_000);
});
