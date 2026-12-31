/**
 * Serial-section registration (issue #375).
 *
 * No openly licensed pair of consecutive H&E / IHC sections could be found on
 * an allowed host (the ANHIR copy on huggingface.co is CC BY-NC 2.0), so the
 * accuracy test uses a known warp of a real slide: the CPTAC-COAD example
 * (IDC, CC BY 4.0, 2560 x 1024 px at 4 µm/px) is rotated, shifted, bent by a
 * smooth displacement and given another stain contrast and noise, onto a
 * larger canvas: the "other section". The target registration error (TRE) is
 * measured at landmarks on a grid over the tissue, as the distance between
 * where the registration puts them and where the warp put them.
 *
 * The transform helpers are checked on small MADE-UP values.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { blur, ncc, stainDensity, type GrayImage } from '../src/lib/pathology/registration/image';
import { fieldAt, mapForward, mapInverse, registerImages, rigidInverse, rigidMap, type Rigid } from '../src/lib/pathology/registration/register';
import { aToB, bToA, describeRegistration, quality, rectAToB, transferRun, workMpp, workSize, type SlideSize } from '../src/lib/pathology/registration/slides';
import { decodeRasterImage } from '../src/lib/pathology/tilesources/raster';
import type { PathologyRunOutput } from '../src/types';

describe('transforms', () => {
  const r: Rigid = { theta: 0.3, tx: 5, ty: -2, mirror: false, cx: 10, cy: 20 };
  it('rigid map and its inverse round-trip, mirrored or not', () => {
    for (const mirror of [false, true]) {
      const rr = { ...r, mirror };
      for (const [x, y] of [[0, 0], [10, 20], [33.5, -7]] as [number, number][]) {
        const [u, v] = rigidMap(rr, x, y);
        const [a, b] = rigidInverse(rr, u, v);
        expect(a).toBeCloseTo(x, 9);
        expect(b).toBeCloseTo(y, 9);
      }
    }
    // The centre moves by the translation only; a mirror flips x about it.
    expect(rigidMap(r, 10, 20)).toEqual([15, 18]);
    expect(rigidMap({ ...r, theta: 0, tx: 0, ty: 0, mirror: true }, 13, 20)).toEqual([7, 20]);
  });

  it('inverts a smooth field by fixed-point iteration', () => {
    const w = 20;
    const h = 10;
    const dx = new Float32Array(w * h);
    const dy = new Float32Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      dx[y * w + x] = 1.5 * Math.sin(x / 4);
      dy[y * w + x] = 0.8 * Math.cos(y / 3);
    }
    const res = { rigid: r, field: { width: w, height: h, dx, dy }, nccStart: 0, nccRigid: 0, nccFinal: 0 };
    expect(fieldAt(res.field, 4.5, 2)).toEqual([expect.closeTo((1.5 * (Math.sin(1) + Math.sin(1.25))) / 2, 6), expect.closeTo(0.8 * Math.cos(2 / 3), 6)]);
    const [u, v] = mapForward(res, 7.3, 4.1);
    const [x, y] = mapInverse(res, u, v);
    expect(x).toBeCloseTo(7.3, 3);
    expect(y).toBeCloseTo(4.1, 3);
  });

  it('scores an image against itself 1 and against its negative -1', () => {
    const a: GrayImage = { width: 3, height: 1, data: Float32Array.from([0.1, 0.5, 0.9]) };
    expect(ncc(a, a)).toBeCloseTo(1, 9);
    expect(ncc(a, { ...a, data: Float32Array.from([0.9, 0.5, 0.1]) })).toBeCloseTo(-1, 9);
    const flat = blur({ width: 5, height: 5, data: new Float32Array(25).fill(0.4) }, 1.5);
    expect(Array.from(flat.data).every((v) => Math.abs(v - 0.4) < 1e-6)).toBe(true);
    const dot = blur({ width: 9, height: 9, data: Float32Array.from({ length: 81 }, (_, i) => (i === 40 ? 1 : 0)) }, 1);
    expect(dot.data.reduce((s, v) => s + v, 0)).toBeCloseTo(1, 4); // away from the edges the mass is kept
    expect(quality(0.8)).toBe('good');
    expect(quality(0.6)).toBe('check');
    expect(quality(0.3)).toBe('poor');
  });

  it('picks one work resolution for both slides', () => {
    const a: SlideSize = { width: 2560, height: 1024, mpp: { x: 4, y: 4 } };
    const b: SlideSize = { width: 1920, height: 1440, mpp: { x: 0.5, y: 0.5 } };
    expect(workMpp(a, b, 512)).toBe(20);
    expect(workSize(a, 20)).toEqual({ width: 512, height: 205 });
    expect(workSize(b, 20)).toEqual({ width: 48, height: 36 });
  });
});

// ---- A known warp of the real example slide --------------------------------------------------

interface Rgba {
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
}

const A_MPP = 4;
const B_SIZE = { width: 2900, height: 1500 };

/** The known map from A's level 0 to B's: rotation about A's centre to B's centre, shift, smooth bend, optional mirror. */
function truth(opts: { deg: number; shift: [number, number]; bend: number; mirror?: boolean }, a: { width: number; height: number }) {
  const th = (opts.deg * Math.PI) / 180;
  const c = Math.cos(th);
  const s = Math.sin(th);
  return (x: number, y: number): [number, number] => {
    // The bend, in A's frame first (as tissue stretches within the section), then the rigid placement.
    const bx = x + opts.bend * Math.sin((2 * Math.PI * y) / 900);
    const by = y + opts.bend * Math.cos((2 * Math.PI * x) / 1300);
    let px = bx - a.width / 2;
    const py = by - a.height / 2;
    if (opts.mirror) px = -px;
    return [c * px - s * py + B_SIZE.width / 2 + opts.shift[0], s * px + c * py + B_SIZE.height / 2 + opts.shift[1]];
  };
}

/** B = A pushed through `t` (each B pixel from the A point that maps onto it), with another contrast and noise. */
function warpSlide(a: Rgba, t: (x: number, y: number) => [number, number]): Rgba {
  const out = new Uint8ClampedArray(B_SIZE.width * B_SIZE.height * 4).fill(255);
  let seed = 12345;
  const noise = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return (seed / 0x7fffffff - 0.5) * 12;
  };
  // Forward splat at 2 × 2 supersampling is simpler and exact enough at this resolution.
  for (let y = 0; y < a.height; y += 0.5)
    for (let x = 0; x < a.width; x += 0.5) {
      const [u, v] = t(x, y);
      const qx = Math.round(u);
      const qy = Math.round(v);
      if (qx < 0 || qy < 0 || qx >= B_SIZE.width || qy >= B_SIZE.height) continue;
      const i = (Math.floor(y) * a.width + Math.floor(x)) * 4;
      const o = (qy * B_SIZE.width + qx) * 4;
      // Another stain: darker brown-blue, lower contrast.
      const r = a.rgba[i]!;
      const g = a.rgba[i + 1]!;
      const b = a.rgba[i + 2]!;
      out[o] = 255 - (255 - g) * 0.75 + noise();
      out[o + 1] = 255 - (255 - b) * 0.8 + noise();
      out[o + 2] = 255 - (255 - r) * 0.6 + noise();
    }
  return { width: B_SIZE.width, height: B_SIZE.height, rgba: out };
}

function boxDown(img: Rgba, w: number, h: number): Rgba {
  const out = new Uint8ClampedArray(w * h * 4);
  const sx = img.width / w;
  const sy = img.height / h;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const acc = [0, 0, 0];
      let n = 0;
      for (let yy = Math.floor(y * sy); yy < Math.min(img.height, Math.floor((y + 1) * sy)); yy++)
        for (let xx = Math.floor(x * sx); xx < Math.min(img.width, Math.floor((x + 1) * sx)); xx++) {
          const i = (yy * img.width + xx) * 4;
          acc[0]! += img.rgba[i]!;
          acc[1]! += img.rgba[i + 1]!;
          acc[2]! += img.rgba[i + 2]!;
          n++;
        }
      const o = (y * w + x) * 4;
      out[o] = acc[0]! / n;
      out[o + 1] = acc[1]! / n;
      out[o + 2] = acc[2]! / n;
      out[o + 3] = 255;
    }
  return { width: w, height: h, rgba: out };
}

const pct = (v: number[], q: number) => [...v].sort((x, y) => x - y)[Math.min(v.length - 1, Math.floor(q * v.length))]!;

describe('registration of the real example slide onto a known warp of itself', async () => {
  const jpeg = await decodeRasterImage(new Uint8Array(readFileSync('examples/pathology/colon_he_cptac_coad.jpg')), 'jpeg', 'example');
  const A: Rgba = { width: jpeg.width, height: jpeg.height, rgba: jpeg.rgba };
  const sa: SlideSize = { width: A.width, height: A.height, mpp: { x: A_MPP, y: A_MPP } };
  const sb: SlideSize = { width: B_SIZE.width, height: B_SIZE.height, mpp: { x: A_MPP, y: A_MPP } };
  const mpp = workMpp(sa, sb, 512);
  const wa = workSize(sa, mpp);
  const wb = workSize(sb, mpp);
  const densA = stainDensity(boxDown(A, wa.width, wa.height).rgba, wa.width, wa.height);
  // Landmarks: every 64 level-0 px where A's work image shows tissue.
  const marks: [number, number][] = [];
  for (let y = 32; y < A.height; y += 64)
    for (let x = 32; x < A.width; x += 64) {
      const v = densA.data[Math.min(wa.height - 1, Math.floor((y * A_MPP) / mpp)) * wa.width + Math.min(wa.width - 1, Math.floor((x * A_MPP) / mpp))]!;
      if (v > 0.3) marks.push([x, y]);
    }

  function run(opts: Parameters<typeof truth>[0], nonRigid: boolean) {
    const t = truth(opts, A);
    const B = warpSlide(A, t);
    const densB = stainDensity(boxDown(B, wb.width, wb.height).rgba, wb.width, wb.height);
    const t0 = performance.now();
    const res = registerImages(densA, densB, { nonRigid });
    const ms = performance.now() - t0;
    const reg = describeRegistration(sa, sb, mpp, res);
    const tre = (map: (x: number, y: number) => [number, number]) =>
      marks.map(([x, y]) => {
        const [u, v] = map(x, y);
        const [p, q] = t(x, y);
        return Math.hypot(u - p, v - q) * A_MPP;
      });
    return { reg, ms, before: tre((x, y) => [x, y]), after: tre((x, y) => aToB(reg, x, y)), t, B };
  }

  it('rigid: recovers the rotation within 1° and the placement within 2 work pixels', () => {
    const r = run({ deg: 12, shift: [40, -30], bend: 0 }, false);
    const med = pct(r.after, 0.5);
    console.info(
      `rigid, 12° and (40, -30) px on a ${wb.width} x ${wb.height} work image at ${mpp.toFixed(2)} µm/px, ${marks.length} landmarks: ` +
        `TRE median ${pct(r.before, 0.5).toFixed(0)} µm before, ${med.toFixed(1)} µm after (p90 ${pct(r.after, 0.9).toFixed(1)}); ` +
        `rotation found ${r.reg.rotationDeg.toFixed(2)}°, mirror ${r.reg.mirror}, NCC ${r.reg.result.nccStart.toFixed(3)} → ${r.reg.result.nccRigid.toFixed(3)}, ${r.ms.toFixed(0)} ms`
    );
    expect(marks.length).toBeGreaterThan(150);
    expect(Math.abs(r.reg.rotationDeg - 12)).toBeLessThan(1);
    expect(r.reg.mirror).toBe(false);
    expect(med).toBeLessThan(2 * mpp);
    expect(r.reg.quality).toBe('good');
  }, 120_000);

  it('rigid then non-rigid: a bent section comes back within the stated bound, better than rigid alone', () => {
    const rigidOnly = run({ deg: -8, shift: [-25, 20], bend: 14 }, false);
    const full = run({ deg: -8, shift: [-25, 20], bend: 14 }, true);
    const m0 = pct(rigidOnly.after, 0.5);
    const m1 = pct(full.after, 0.5);
    console.info(
      `rigid + bend of 14 px (56 µm): TRE median ${pct(full.before, 0.5).toFixed(0)} µm before, ${m0.toFixed(1)} µm rigid only, ` +
        `${m1.toFixed(1)} µm rigid + non-rigid (p90 ${pct(full.after, 0.9).toFixed(1)}, max ${pct(full.after, 1).toFixed(1)}); ` +
        `NCC ${full.reg.result.nccRigid.toFixed(3)} → ${full.reg.result.nccFinal.toFixed(3)}, ${full.ms.toFixed(0)} ms`
    );
    expect(m1).toBeLessThan(m0);
    // Bound: 1.5 work pixels (the work image is the resolution registration sees).
    expect(m1).toBeLessThan(1.5 * mpp);
    expect(full.reg.result.nccFinal).toBeGreaterThan(full.reg.result.nccRigid);
  }, 240_000);

  it('finds a section laid face down (mirrored)', () => {
    const r = run({ deg: 30, shift: [0, 0], bend: 0, mirror: true }, false);
    console.info(`mirrored, 30°: found ${r.reg.rotationDeg.toFixed(2)}°, mirror ${r.reg.mirror}, TRE median ${pct(r.after, 0.5).toFixed(1)} µm`);
    expect(r.reg.mirror).toBe(true);
    expect(pct(r.after, 0.5)).toBeLessThan(2 * mpp);
  }, 120_000);

  it('carries a region and a model result across within the TRE', () => {
    const r = run({ deg: 5, shift: [10, 10], bend: 8 }, true);
    // A region of A on B: its corners where the warp put them.
    const rect = { x: 1400, y: 300, width: 256, height: 256 };
    const poly = rectAToB(r.reg, rect);
    const [tx, ty] = r.t(1400, 300);
    expect(Math.hypot(poly[0]![0] - tx, poly[0]![1] - ty) * A_MPP).toBeLessThan(3 * mpp);
    // B to A and back.
    const [bx, by] = aToB(r.reg, 1500, 400);
    const [ax, ay] = bToA(r.reg, bx, by);
    expect(Math.hypot(ax - 1500, ay - 400)).toBeLessThan(0.5);
    // A tissue result (4 µm/px, 1 = tissue) moves onto B's tissue.
    const W = A.width / 8;
    const H = A.height / 8;
    const buffer = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) buffer[y * W + x] = densA.data[Math.floor(((y * 8 + 4) * A_MPP) / mpp) * wa.width + Math.floor(((x * 8 + 4) * A_MPP) / mpp)]! > 0.3 ? 1 : 0;
    const res: PathologyRunOutput = { kind: 'segmentation', roi: { x: 0, y: 0, width: A.width, height: A.height }, mpp: 32, slideMpp: { x: 4, y: 4 }, resultWidth: W, resultHeight: H, buffer, transparentLabel: 0, provider: 'wasm', attempted: [], durationMs: 0 };
    const moved = transferRun(r.reg, res);
    // Each tissue cell of A, put where the known warp puts it: the moved result says tissue there.
    let hit = 0;
    let n = 0;
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        if (buffer[y * W + x] !== 1) continue;
        const [u, v] = r.t(x * 8 + 4, y * 8 + 4);
        const i = Math.floor((u - moved.roi.x) / 8);
        const j = Math.floor((v - moved.roi.y) / 8);
        if (i < 0 || j < 0 || i >= moved.resultWidth || j >= moved.resultHeight) continue;
        n++;
        if (moved.buffer[j * moved.resultWidth + i] === 1) hit++;
      }
    console.info(`transferred tissue result: ${n} tissue cells of A, ${((100 * hit) / n).toFixed(1)} % land on tissue in the moved result`);
    expect(n).toBeGreaterThan(1000);
    expect(hit / n).toBeGreaterThan(0.95);
  }, 240_000);
});
