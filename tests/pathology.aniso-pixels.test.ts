/**
 * Issue #282: a slide whose pixels are not square (mpp x ≠ y) is resampled
 * on each axis by its own resolution, and the result says what it used.
 *
 * The slide is tests/fixtures/pathology/colon_aniso_4x8.tif: a crop of the
 * real example H&E section (CPTAC-COAD, IDC, CC BY 4.0, 4 µm/px) with every
 * two rows averaged into one, so a pixel covers 4 µm across and 8 µm down.
 * Its TIFF resolution tags say so; its sidecar JSON records the values.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { openSlide } from '../src/lib/pathology/tilesources/index';
import { runSlideMpp, validatePathologyRunInputs } from '../src/lib/pathology/run-inputs';
import { runTileInference, type PatchOutput } from '../src/lib/pathology/tile-inference';
import { buildResultSidecar } from '../src/lib/pathology/export';
import { slideMppText } from '../src/lib/pathology/mpp-source';
import { pathologyRunAudit } from '../src/lib/pathology/neutral-name';
import { summarizePathologyRun } from '../src/lib/ui/pathology-summary';
import { tileBoxes } from '../src/lib/boxes/coords';
import type { PathologyManifest, PathologyRunOutput, TileLoader } from '../src/types';

const DIR = 'tests/fixtures/pathology';
const sidecar = JSON.parse(readFileSync(`${DIR}/colon_aniso_4x8.json`, 'utf8')) as {
  mpp: { x: number; y: number };
  width: number;
  height: number;
};
const bytes = new Uint8Array(readFileSync(`${DIR}/colon_aniso_4x8.tif`));

/** A model at the source slide's 4 µm/px, 64 px patches. */
const manifest: PathologyManifest = {
  name: 'Tissue (test)',
  version: '1',
  license: 'CC0',
  mpp: 4,
  patch: [64, 64],
  stride: [64, 64],
  channelOrder: 'rgb',
  normalization: { type: 'none' },
  output: { type: 'segmentation', labels: { 0: 'background', 1: 'tissue' } },
  preferredEP: 'wasm',
};

/** Two classes: tissue where the red channel is darker than 200/255. */
async function tissueModel(input: Float32Array, dims: [1, 3, number, number]): Promise<PatchOutput> {
  const [, , h, w] = dims;
  const n = h * w;
  const data = new Float32Array(2 * n);
  for (let i = 0; i < n; i++) data[n + i] = (input[i] as number) < 200 / 255 ? 1 : -1;
  return { data, dims: [1, 2, h, w] };
}

/** Nearest-pixel resize. The loader resamples on a canvas, which Node has
 *  not; the region itself is read from the slide 1:1. */
function nearest(t: { width: number; height: number; rgba: Uint8ClampedArray }, tw: number, th: number) {
  const rgba = new Uint8ClampedArray(tw * th * 4);
  for (let y = 0; y < th; y++) {
    const sy = Math.floor((y * t.height) / th);
    for (let x = 0; x < tw; x++) {
      const o = (sy * t.width + Math.floor((x * t.width) / tw)) * 4;
      rgba.set(t.rgba.subarray(o, o + 4), (y * tw + x) * 4);
    }
  }
  return { width: tw, height: th, rgba };
}

async function open(): Promise<TileLoader> {
  return openSlide({ bytes, filename: 'colon_aniso_4x8.tif' });
}

describe('a slide with non-square pixels', () => {
  it('opens with both of its resolutions', async () => {
    const loader = await open();
    try {
      expect([loader.meta.width, loader.meta.height]).toEqual([sidecar.width, sidecar.height]);
      expect(loader.meta.mppX).toBeCloseTo(sidecar.mpp.x, 9);
      expect(loader.meta.mppY).toBeCloseTo(sidecar.mpp.y, 9);
    } finally {
      loader.dispose();
    }
  });

  it('runs at the resolution of each axis: the grid is twice as tall as the slide', async () => {
    const loader = await open();
    try {
      const slideMpp = runSlideMpp(loader.meta, undefined);
      expect(slideMpp).toEqual({ x: sidecar.mpp.x, y: sidecar.mpp.y });
      const reads: number[][] = [];
      const out = await runTileInference({
        loader: {
          readRegion: async (x, y, w, h, tw, th) => {
            reads.push([x, y, w, h, tw, th]);
            return nearest(await loader.readRegion(x, y, w, h, w, h), tw, th);
          },
        },
        manifest,
        roi: { x: 0, y: 0, width: sidecar.width, height: sidecar.height },
        slideMpp: slideMpp!,
        runPatch: tissueModel,
      });
      // 384 px × 4 µm = 1536 µm across, 256 px × 8 µm = 2048 µm down, at 4 µm/px.
      expect([out.resultWidth, out.resultHeight]).toEqual([
        (sidecar.width * sidecar.mpp.x) / manifest.mpp,
        (sidecar.height * sidecar.mpp.y) / manifest.mpp,
      ]);
      expect(out.slideMpp).toEqual({ x: 4, y: 8 });
      // Each 64 × 64 patch covers 64 slide columns and 32 slide rows.
      expect(reads.length).toBe(6 * 8);
      for (const [, , w, h, tw, th] of reads) expect([w, h, tw, th]).toEqual([64, 32, 64, 64]);
      expect(reads.map((r) => r[1])).toContain(224);

      // Real tissue: the model finds it, and its area is in true µm².
      const counts = new Map<number, number>();
      for (const v of out.buffer) counts.set(v, (counts.get(v) ?? 0) + 1);
      const tissue = (counts.get(1) ?? 0) / out.buffer.length;
      expect(tissue).toBeGreaterThan(0.3);
      expect(tissue).toBeLessThan(0.95);
      const run: PathologyRunOutput = { ...out, provider: 'wasm', attempted: ['wasm'], durationMs: 1 };
      const summary = summarizePathologyRun(run, manifest.output.type === 'segmentation' ? manifest.output.labels : {});
      // 1.536 mm × 2.048 mm = 3.15 mm²; with the y resolution ignored it would be 1.57.
      expect(summary.headline).toMatch(/^Analysed area 3\.1[45] mm²/);
    } finally {
      loader.dispose();
    }
  });

  it('takes boxes found in a patch to level 0 on each axis', () => {
    // A 4 µm/px model on the 4 × 8 µm slide: a result pixel is 1 slide column and half a slide row.
    const [box] = tileBoxes([{ x0: 10, y0: 20, x1: 30, y1: 60, label: 0, score: 0.9, query: 0 }], { x: 100, y: 200, scale: 1, scaleY: 2 }, { 0: 'nucleus' });
    expect(box!.shape).toEqual({ kind: 'box2d', x0: 110, y0: 210, x1: 130, y1: 230 });
  });

  it('takes both values of an entered or sidecar resolution', () => {
    const meta = { mppX: 0.25, mppY: 0.25 };
    expect(runSlideMpp(meta, { x: 4, y: 8 })).toEqual({ x: 4, y: 8 });
    expect(runSlideMpp({ mppX: 0.32857, mppY: 0.32703 }, null)).toEqual({ x: 0.32857, y: 0.32703 });
    const request = {
      slideBytes: new Uint8Array([1]),
      slideName: 's.tif',
      modelBytes: new Uint8Array([1]),
      manifest,
      roi: { x: 0, y: 0, width: 10, height: 10 },
    };
    expect(() => validatePathologyRunInputs({ ...request, mppOverride: { x: 4, y: 0 } })).toThrow(/µm per pixel/);
    expect(() => validatePathologyRunInputs({ ...request, mppOverride: { x: 4, y: 8 } })).not.toThrow();
  });

  it('records the resolution used on each axis in the result JSON and the audit entry', () => {
    const result: PathologyRunOutput = {
      kind: 'segmentation',
      roi: { x: 0, y: 0, width: 384, height: 256 },
      mpp: 4,
      slideMpp: { x: 4, y: 8 },
      resultWidth: 384,
      resultHeight: 512,
      buffer: new Uint8Array(384 * 512),
      transparentLabel: 0,
      provider: 'wasm',
      attempted: ['wasm'],
      durationMs: 1,
      calibration: { x: 4, y: 8, source: 'file' },
    };
    const json = buildResultSidecar({
      appVersion: '0',
      slide: { name: 'slide-0', bytes: 1, width: 384, height: 256, mppX: 4, mppY: 8, mppSource: 'file' },
      model: { manifest, sha256: '00', fileName: 'm.onnx' },
      result,
      files: {},
    });
    expect(json.slide.mpp).toEqual({ x: 4, y: 8, source: 'file' });
    expect(json.result.slideMpp).toEqual({ x: 4, y: 8 });
    expect([json.result.width, json.result.height]).toEqual([384, 512]);
    const audit = pathologyRunAudit({
      slide: { name: 'a.tif' },
      sha256: null,
      example: false,
      model: { name: 'm', hash: '00' },
      kind: 'segmentation',
      roi: result.roi,
      calibration: { x: 4, y: 8, source: 'file' },
      provider: 'wasm',
      durationMs: 1,
    });
    expect(audit.details).toMatchObject({ slideMpp: 4, slideMppY: 8 });
  });

  it('shows both values on screen when they differ, one when they agree', () => {
    expect(slideMppText({ x: 4, y: 8, source: 'file' }, 3)).toBe('4.000 × 8.000 µm/px (≈ 1.7× objective, from the slide file)');
    expect(slideMppText({ x: 0.32857, y: 0.32703, source: 'file' }, 3)).toBe('0.329 × 0.327 µm/px (≈ 31× objective, from the slide file)');
    expect(slideMppText({ x: 0.5, y: 0.5, source: 'manual' }, 4)).toBe('0.5000 µm/px (≈ 20× objective, entered by you)');
  });
});
