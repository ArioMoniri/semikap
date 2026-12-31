/**
 * GPU cell markers (#369): the bucket sort the vector worker does, the runs
 * a frame draws, the switch to dots, and the shader's placement of a point
 * through the view transform, against a test of every point and against
 * 64-bit arithmetic.
 */
import { describe, expect, it } from 'vitest';
import {
  DOT_AREA_PX,
  DOTS_UP_TO,
  GPU_POINTS_ABOVE,
  bucketCounts,
  bucketPoints,
  cellLod,
  cellPart,
  countPyramid,
  markerUniforms,
  placeMarker,
  pointsInView,
  runTotal,
  visibleRuns,
} from '../src/lib/pathology/cell-markers';
import { ORIENTATIONS, applyAffine, invertAffine, viewTransform } from '../src/lib/pathology/view-transform';
import { DENSITY_ABOVE, ShapeDraw, ShapeIndex, packFindings, viewRect } from '../src/lib/pathology/vector-layer';
import type { Finding, ImageRef } from '../src/lib/geometry/types';

/** A small seeded generator, so a failure can be run again. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

function randomPoints(n: number, w: number, h: number, seed = 7): Float32Array {
  const r = rng(seed);
  const p = new Float32Array(2 * n);
  for (let i = 0; i < n; i++) {
    p[2 * i] = r() * w;
    p[2 * i + 1] = r() * h;
  }
  return p;
}

describe('bucketPoints', () => {
  it('keeps every point once, with its class, sorted by bucket row by row', () => {
    const pts = randomPoints(5000, 2560, 1024);
    const classes = Uint8Array.from({ length: 5000 }, (_, i) => i % 5);
    const g = bucketPoints(pts, classes);
    expect(g.xy.length).toBe(pts.length);
    expect(g.start[g.cols * g.rows]).toBe(5000);
    // Same multiset of (x, y, class).
    const key = (x: number, y: number, c: number) => `${x},${y},${c}`;
    const want = new Map<string, number>();
    for (let i = 0; i < 5000; i++) want.set(key(pts[2 * i]!, pts[2 * i + 1]!, classes[i]!), (want.get(key(pts[2 * i]!, pts[2 * i + 1]!, classes[i]!)) ?? 0) + 1);
    for (let i = 0; i < 5000; i++) {
      const k = key(g.xy[2 * i]!, g.xy[2 * i + 1]!, g.classes![i]!);
      expect(want.get(k)).toBeGreaterThan(0);
      want.set(k, want.get(k)! - 1);
    }
    // Every point lies in the bucket the start table says it is in.
    for (let b = 0; b < g.cols * g.rows; b++) {
      const col = b % g.cols;
      const row = Math.floor(b / g.cols);
      for (let i = g.start[b]!; i < g.start[b + 1]!; i++) {
        const x = g.xy[2 * i]!;
        const y = g.xy[2 * i + 1]!;
        expect(x).toBeGreaterThanOrEqual(g.ox + col * g.cellW - 1e-3);
        expect(x).toBeLessThanOrEqual(g.ox + (col + 1) * g.cellW + 1e-3);
        expect(y).toBeGreaterThanOrEqual(g.oy + row * g.cellH - 1e-3);
        expect(y).toBeLessThanOrEqual(g.oy + (row + 1) * g.cellH + 1e-3);
      }
    }
  });

  it('puts the points on the far edges in the last bucket, and takes no points', () => {
    const g = bucketPoints(Float32Array.from([0, 0, 100, 50, 100, 0, 0, 50]));
    expect(g.start[g.cols * g.rows]).toBe(4);
    expect(g.start[1]! - g.start[0]!).toBe(1);
    const last = g.cols * g.rows - 1;
    expect(g.start[last + 1]! - g.start[last]!).toBe(1);
    const none = bucketPoints(new Float32Array(0));
    expect(none.xy.length).toBe(0);
    expect(runTotal(visibleRuns(none, { x0: -1e9, y0: -1e9, x1: 1e9, y1: 1e9 }))).toBe(0);
  });

  it('refuses a class list of another length', () => {
    expect(() => bucketPoints(new Float32Array(4), new Uint8Array(3))).toThrow('3 classes were given for 2 points.');
  });
});

describe('visibleRuns', () => {
  const pts = randomPoints(40_000, 50_000, 30_000, 11);
  const g = bucketPoints(pts);

  it('holds every point in the rectangle, and no more than its buckets', () => {
    const r = rng(3);
    for (let t = 0; t < 40; t++) {
      const x0 = r() * 50_000;
      const y0 = r() * 30_000;
      const rect = { x0, y0, x1: x0 + r() * 20_000, y1: y0 + r() * 12_000 };
      const runs = visibleRuns(g, rect);
      const inRuns = new Set<number>();
      for (let i = 0; i < runs.length; i += 2) for (let k = runs[i]!; k < runs[i]! + runs[i + 1]!; k++) inRuns.add(k);
      let inside = 0;
      for (let k = 0; k < g.xy.length / 2; k++) {
        const x = g.xy[2 * k]!;
        const y = g.xy[2 * k + 1]!;
        if (x >= rect.x0 && x <= rect.x1 && y >= rect.y0 && y <= rect.y1) {
          inside++;
          expect(inRuns.has(k)).toBe(true);
        }
      }
      expect(runTotal(runs)).toBe(inRuns.size);
      expect(inRuns.size).toBeGreaterThanOrEqual(inside);
      // Runs are in order and do not overlap.
      for (let i = 2; i < runs.length; i += 2) expect(runs[i]!).toBeGreaterThan(runs[i - 2]! + runs[i - 1]! - 1);
    }
  });

  it('is one run when the whole grid is in view, and none outside it', () => {
    const all = visibleRuns(g, { x0: -10, y0: -10, x1: 60_000, y1: 40_000 });
    expect(Array.from(all)).toEqual([0, 40_000]);
    expect(visibleRuns(g, { x0: 60_000, y0: 0, x1: 70_000, y1: 10 }).length).toBe(0);
  });

  it('estimates the points in a rectangle to within a few per cent for evenly spread points', () => {
    for (const rect of [
      { x0: 1000, y0: 1000, x1: 9000, y1: 4000 },
      { x0: 12_345, y0: 6789, x1: 30_000, y1: 29_000 },
    ]) {
      let inside = 0;
      for (let k = 0; k < g.xy.length / 2; k++) if (g.xy[2 * k]! >= rect.x0 && g.xy[2 * k]! <= rect.x1 && g.xy[2 * k + 1]! >= rect.y0 && g.xy[2 * k + 1]! <= rect.y1) inside++;
      expect(Math.abs(pointsInView(g, rect) - inside) / inside).toBeLessThan(0.05);
    }
    expect(pointsInView(g, { x0: -1e9, y0: -1e9, x1: 1e9, y1: 1e9 })).toBeCloseTo(40_000, 6);
  });

  it('makes at most one run per row of buckets', () => {
    const runs = visibleRuns(g, { x0: 10_000, y0: 0, x1: 20_000, y1: 30_000 });
    expect(runs.length / 2).toBeLessThanOrEqual(g.rows);
  });

  it('finds the points of a turned and mirrored view through viewRect', () => {
    for (const o of ORIENTATIONS) {
      const m = viewTransform({ scale: 0.5, originX: -3000, originY: -2000, pivotX: 720, pivotY: 450, mirrorX: 720 }, o);
      const runs = visibleRuns(g, viewRect(m, 1440, 900, 8));
      const set = new Set<number>();
      for (let i = 0; i < runs.length; i += 2) for (let k = runs[i]!; k < runs[i]! + runs[i + 1]!; k++) set.add(k);
      for (let k = 0; k < g.xy.length / 2; k++) {
        const [sx, sy] = applyAffine(m, g.xy[2 * k]!, g.xy[2 * k + 1]!);
        if (sx >= 0 && sy >= 0 && sx <= 1440 && sy <= 900) expect(set.has(k)).toBe(true);
      }
    }
  });
});

describe('cellLod', () => {
  it('draws markers up to one point per DOT_AREA_PX CSS pixels, dots up to DOTS_UP_TO, counts beyond', () => {
    const limit = Math.floor((1440 * 900) / DOT_AREA_PX);
    expect(cellLod(limit, 1440, 900)).toBe('markers');
    expect(cellLod(limit + 1, 1440, 900)).toBe('dots');
    expect(cellLod(DOTS_UP_TO, 1440, 900)).toBe('dots');
    expect(cellLod(DOTS_UP_TO + 1, 1440, 900)).toBe('counts');
  });
});

describe('countPyramid', () => {
  it('counts the points per bin, then per 2 × 2 bins, saturating at 255, down to one bin', () => {
    const pts = randomPoints(30_000, 2560, 1024, 13);
    const g = bucketPoints(pts);
    const c = countPyramid(g);
    const base = c.levels[0]!;
    expect(Math.max(base.width, base.height)).toBe(2048);
    // Every point is counted in the bin it falls in (no bin here holds more than 255).
    const want = new Uint32Array(base.width * base.height);
    for (let i = 0; i < 30_000; i++) {
      const col = Math.min(base.width - 1, Math.floor((g.xy[2 * i]! - c.ox) / c.bin));
      const row = Math.min(base.height - 1, Math.floor((g.xy[2 * i + 1]! - c.oy) / c.bin));
      want[row * base.width + col]!++;
    }
    expect(Buffer.from(base.counts).equals(Buffer.from(Uint8Array.from(want, (v) => Math.min(255, v))))).toBe(true);
    const top = c.levels[c.levels.length - 1]!;
    expect([top.width, top.height]).toEqual([1, 1]);
    expect(top.counts[0]).toBe(255);
    // Each level's bin is the saturating sum of the 2 × 2 below it.
    for (let k = 1; k < c.levels.length; k++) {
      const lo = c.levels[k - 1]!;
      const hi = c.levels[k]!;
      const sums = new Uint8Array(hi.width * hi.height);
      for (let r = 0; r < hi.height; r++) {
        for (let col = 0; col < hi.width; col++) {
          let sum = 0;
          for (const [dr, dc] of [
            [0, 0],
            [0, 1],
            [1, 0],
            [1, 1],
          ] as const) {
            const rr = 2 * r + dr;
            const cc = 2 * col + dc;
            if (rr < lo.height && cc < lo.width) sum += lo.counts[rr * lo.width + cc]!;
          }
          sums[r * hi.width + col] = Math.min(255, sum);
        }
      }
      expect(Buffer.from(hi.counts).equals(Buffer.from(sums)), `level ${k}`).toBe(true);
    }
  });

  it('saturates a bin of many points at 255', () => {
    const pts = new Float32Array(2 * 1000).fill(7);
    pts[0] = 0;
    pts[1] = 0;
    pts[2] = 2000;
    pts[3] = 2000;
    const c = countPyramid(bucketPoints(pts));
    expect(c.levels[0]!.counts.reduce((a, b) => Math.max(a, b), 0)).toBe(255);
  });
});

describe('cellPart', () => {
  const slide: Extract<ImageRef, { kind: 'slide-level0' }> = { kind: 'slide-level0', slideKey: 's', dims: [2560, 1024], mppX: 4, mppY: 4, mppSource: 'sidecar', reader: 'tamias' };
  const finding = (shape: Finding['shape'], i: number): Finding => ({ id: `f${i}`, image: slide, shape }) as unknown as Finding;

  it('leaves layers of up to GPU_POINTS_ABOVE points to the 2D layer', () => {
    const fs = Array.from({ length: GPU_POINTS_ABOVE }, (_, i) => finding({ kind: 'point', x: i % 2560, y: 5 }, i));
    expect(cellPart(packFindings(fs, { slideKey: 's', mppX: 4, mppY: 4 }))).toBeNull();
  });

  it('gives the GPU the points and the 2D layer the boxes and polygons, with their boxes', () => {
    const fs: Finding[] = [finding({ kind: 'box2d', x0: 10, y0: 20, x1: 30, y1: 40 }, 0)];
    const pts = randomPoints(GPU_POINTS_ABOVE + 1, 2560, 1024, 17);
    for (let i = 0; i < GPU_POINTS_ABOVE + 1; i++) fs.push(finding({ kind: 'point', x: pts[2 * i]!, y: pts[2 * i + 1]! }, i + 1));
    fs.push(finding({ kind: 'polygon', rings: [Float32Array.from([100, 100, 200, 100, 200, 150, 100, 100])] }, 99_999));
    const packed = packFindings(fs, { slideKey: 's', mppX: 4, mppY: 4 });
    const part = cellPart(packed)!;
    expect(part.points.xy.length / 2).toBe(GPU_POINTS_ABOVE + 1);
    const rest = part.rest.packed;
    expect(rest.count).toBe(2);
    expect(rest.points.length).toBe(0);
    expect(Array.from(rest.bounds)).toEqual([10, 20, 30, 40, 100, 100, 200, 150]);
    // The rest's grid finds the polygon, and only it, where the points are thick.
    const hits: number[] = [];
    new ShapeIndex(rest, part.rest.grid).query({ x0: 150, y0: 120, x1: 160, y1: 130 }, (k) => hits.push(k));
    expect(hits).toEqual([1]);
  });
});

describe('markerUniforms', () => {
  it('places points as the view transform does, at every turn and mirrored', () => {
    for (const o of ORIENTATIONS) {
      const m = viewTransform({ scale: 0.37, originX: 120, originY: -45, pivotX: 700, pivotY: 420, mirrorX: 720 }, o);
      const centre = applyAffine(invertAffine(m), 720, 450);
      const u = markerUniforms(m, centre);
      for (const [x, y] of [
        [0, 0],
        [2560, 1024],
        [1234.5, 777.25],
      ] as const) {
        const [ex, ey] = applyAffine(m, x, y);
        const [gx, gy] = placeMarker(u, x, y);
        expect(Math.abs(gx - ex)).toBeLessThan(0.01);
        expect(Math.abs(gy - ey)).toBeLessThan(0.01);
      }
    }
  });

  it('stays within a tenth of a pixel zoomed in 40 times on a slide 200 000 pixels across', () => {
    // 40 CSS px per level-0 px, looking at (199 000.3, 150 000.7).
    const s = 40;
    const cx = 199_000.3;
    const cy = 150_000.7;
    const m = viewTransform({ scale: s, originX: 720 - s * cx, originY: 450 - s * cy, pivotX: 720, pivotY: 450, mirrorX: 720 }, ORIENTATIONS[1]!);
    const u = markerUniforms(m, [cx, cy]);
    let worst = 0;
    let naive = 0;
    const r = rng(5);
    for (let t = 0; t < 200; t++) {
      // A point that is exactly a 32-bit float, as the GPU buffer holds it.
      const x = Math.fround(cx + (r() - 0.5) * 30);
      const y = Math.fround(cy + (r() - 0.5) * 20);
      const [ex, ey] = applyAffine(m, x, y);
      const [gx, gy] = placeMarker(u, x, y);
      worst = Math.max(worst, Math.hypot(gx - ex, gy - ey));
      // a·x + c·y + e in 32-bit floats, as a shader without the split would do it.
      const f = Math.fround;
      const nx = f(f(f(m.a) * x) + f(f(m.c) * y)) + f(m.e);
      const ny = f(f(f(m.b) * x) + f(f(m.d) * y)) + f(m.f);
      naive = Math.max(naive, Math.hypot(f(nx) - ex, f(ny) - ey));
    }
    expect(worst).toBeLessThan(0.1);
    // The split matters: without it a marker is off by a large part of a
    // pixel, and jumps by as much as the view pans.
    expect(naive).toBeGreaterThan(0.25);
  });
});

describe('the 2D rest of a GPU layer', () => {
  it('is drawn as density cells when it and the GPU points in view are more than DENSITY_ABOVE together', () => {
    const slide = { slideKey: 's', mppX: 4, mppY: 4 };
    const img: Extract<ImageRef, { kind: 'slide-level0' }> = { kind: 'slide-level0', slideKey: 's', dims: [2560, 1024], mppX: 4, mppY: 4, mppSource: 'sidecar', reader: 'tamias' };
    const fs: Finding[] = Array.from({ length: 1000 }, (_, i) => ({ id: `b${i}`, image: img, shape: { kind: 'box2d', x0: i, y0: 10, x1: i + 2, y1: 12 } }) as unknown as Finding);
    const packed = packFindings(fs, slide);
    const index = new ShapeIndex(packed);
    const m = { a: 0.5, b: 0, c: 0, d: 0.5, e: 0, f: 0 };
    expect(new ShapeDraw(packed, index, m, { width: 1280, height: 512 }, 'circle').mode).toBe('outline');
    expect(new ShapeDraw(packed, index, m, { width: 1280, height: 512 }, 'circle', DENSITY_ABOVE - 1000).mode).toBe('outline');
    expect(new ShapeDraw(packed, index, m, { width: 1280, height: 512 }, 'circle', DENSITY_ABOVE - 999).mode).toBe('density');
  });

  it('counts the GPU points in view from a copy of the bucket grid alone', () => {
    const g = bucketPoints(randomPoints(30_000, 2560, 1024, 21));
    const c = bucketCounts(g);
    // A copy: the points' own arrays may go to the worker.
    expect(c.start).not.toBe(g.start);
    const r = { x0: 100, y0: 100, x1: 900, y1: 700 };
    expect(pointsInView(c, r)).toBe(pointsInView(g, r));
  });
});
