import { describe, expect, it } from 'vitest';
import { drawerForRenderer } from '../src/lib/pathology/osd-drawer';
import { osdTileRegion, tileWanted, type SlideView, type TileRegion } from '../src/lib/pathology/tile-geometry';
import { createTileQueue, type TileJob } from '../src/lib/pathology/tile-queue';
import { isAbortError, abortError } from '../src/lib/pathology/tilesources/tiff-decode-pool';
import type { TileBitmap } from '../src/types';

// Tiles that leave the view are cancelled (#285). Geometry on the example
// slide's size (2560 x 1024 px; OSD max level 12, 512 px tiles).

const W = 2560;
const H = 1024;
const tile = (level: number, col: number, row: number) => osdTileRegion(level, col, row, 512, W, H)!;

describe('tileWanted', () => {
  // The left half of the slide at full resolution on a 1280 px wide screen.
  const leftHalf: SlideView = { x: 0, y: 0, width: 1280, height: 1024, level0PerPx: 1 };

  it('keeps tiles in view and one tile around it, drops tiles further out', () => {
    expect(tileWanted(tile(12, 0, 0), [leftHalf])).toBe(true);
    expect(tileWanted(tile(12, 2, 1), [leftHalf])).toBe(true);
    // Columns 2 (x 1024-1536) touch the view, 3 is the margin, 4 is out.
    expect(tileWanted(tile(12, 3, 0), [leftHalf])).toBe(true);
    expect(tileWanted(tile(12, 4, 0), [leftHalf])).toBe(false);
  });

  it('drops tiles more than two levels finer than the view shows', () => {
    // The whole slide on a 640 px wide screen: 4 level-0 px per screen px.
    const whole: SlideView = { x: 0, y: 0, width: W, height: H, level0PerPx: 4 };
    expect(tileWanted(tile(10, 0, 0), [whole])).toBe(true); // 4 px per tile px
    expect(tileWanted(tile(11, 0, 0), [whole])).toBe(true); // 2
    expect(tileWanted(tile(12, 0, 0), [whole])).toBe(true); // 1: two levels finer
    const far: SlideView = { ...whole, level0PerPx: 8 };
    expect(tileWanted(tile(12, 0, 0), [far])).toBe(false);
    expect(tileWanted(tile(11, 0, 0), [far])).toBe(true);
  });

  it('keeps a tile wanted by either the current view or the target of an animation', () => {
    const right: SlideView = { x: 1800, y: 0, width: 760, height: 1024, level0PerPx: 1 };
    expect(tileWanted(tile(12, 0, 0), [right])).toBe(false);
    expect(tileWanted(tile(12, 0, 0), [right, leftHalf])).toBe(true);
  });
});

describe('drawerForRenderer', () => {
  it('uses the 2D canvas drawer where WebGL runs on the CPU or is missing', () => {
    expect(drawerForRenderer(null)).toBe('canvas');
    expect(
      drawerForRenderer('ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)')
    ).toBe('canvas');
    expect(drawerForRenderer('llvmpipe (LLVM 15.0.7, 256 bits)')).toBe('canvas');
    expect(drawerForRenderer('ANGLE (Microsoft, Microsoft Basic Render Driver Direct3D11)')).toBe('canvas');
  });

  it("keeps OpenSeadragon's default on a GPU", () => {
    expect(drawerForRenderer('ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0)')).toBeUndefined();
    expect(drawerForRenderer('Apple M2')).toBeUndefined();
  });
});

describe('tile queue', () => {
  function harness() {
    const reads: Array<{ region: TileRegion; signal: AbortSignal; resolve(b: TileBitmap): void }> = [];
    let wanted = new Set<TileRegion>();
    let clock = 0;
    const queue = createTileQueue({
      read: (region, signal) =>
        new Promise<TileBitmap>((resolve, reject) => {
          reads.push({ region, signal, resolve });
          signal.addEventListener('abort', () => reject(abortError()));
        }),
      wanted: (r) => wanted.has(r),
      isAbort: isAbortError,
      resumeAfterMs: 60_000,
      now: () => clock,
    });
    const job = () => {
      const log: string[] = [];
      const j: TileJob = {
        finish: () => log.push('finish'),
        fail: (m) => log.push(`fail ${m}`),
        drop: () => log.push('drop'),
      };
      return { j, log };
    };
    return {
      queue,
      reads,
      job,
      want: (...r: TileRegion[]) => (wanted = new Set(r)),
      advance: (ms: number) => (clock += ms),
    };
  }
  const bitmap: TileBitmap = { width: 1, height: 1, rgba: new Uint8ClampedArray(4) };
  const flush = () => new Promise((r) => setTimeout(r, 0));

  it('cancels a tile that leaves the view and reads it again when it is back', async () => {
    const h = harness();
    const a = tile(12, 0, 0);
    const b = tile(12, 4, 0);
    h.want(a, b);
    const ja = h.job();
    const jb = h.job();
    h.queue.start(ja.j, a);
    h.queue.start(jb.j, b);
    expect(h.reads).toHaveLength(2);
    h.want(a);
    h.queue.review();
    expect(h.reads[1]!.signal.aborted).toBe(true);
    expect(h.reads[0]!.signal.aborted).toBe(false);
    await flush();
    // Parked, not failed: OSD keeps it as loading and does not give it up.
    expect(jb.log).toEqual([]);
    expect(h.queue.stats()).toEqual({ reading: 1, parked: 1 });
    h.reads[0]!.resolve(bitmap);
    await flush();
    expect(ja.log).toEqual(['finish']);
    h.want(a, b);
    h.queue.review();
    expect(h.reads).toHaveLength(3);
    h.reads[2]!.resolve(bitmap);
    await flush();
    expect(jb.log).toEqual(['finish']);
    expect(h.queue.stats()).toEqual({ reading: 0, parked: 0 });
  });

  it('does not start a tile that is already out of view, and reads it after a minute', async () => {
    const h = harness();
    const out = tile(12, 4, 1);
    const jo = h.job();
    h.queue.start(jo.j, out);
    expect(h.reads).toHaveLength(0);
    h.advance(59_000);
    h.queue.review();
    expect(h.reads).toHaveLength(0);
    h.advance(1_000);
    h.queue.review();
    expect(h.reads).toHaveLength(1);
    h.reads[0]!.resolve(bitmap);
    await flush();
    expect(jo.log).toEqual(['finish']);
  });

  it('reports a real read error, and drops every tile on clear', async () => {
    const h = harness();
    const a = tile(12, 0, 0);
    const c = tile(12, 1, 0);
    h.want(a, c);
    const ja = h.job();
    const jc = h.job();
    const queue = createTileQueue({
      read: () => Promise.reject(new Error('bad tile')),
      wanted: () => true,
      isAbort: isAbortError,
      resumeAfterMs: 60_000,
    });
    queue.start(ja.j, a);
    await flush();
    expect(ja.log).toEqual(['fail bad tile']);
    h.queue.start(jc.j, c);
    h.queue.clear();
    expect(h.reads[0]!.signal.aborted).toBe(true);
    await flush();
    expect(jc.log).toEqual(['drop']);
  });
});
