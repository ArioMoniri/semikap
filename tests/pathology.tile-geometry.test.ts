import { describe, expect, it } from 'vitest';
import { buildPyramidalOmeTiff, hePattern } from '../e2e/fixtures/ome-tiff';
import { createOmeTiffTileLoader } from '../src/lib/pathology/tilesources/ome-tiff';
import { osdMaxLevel, osdTileRegion } from '../src/lib/pathology/tile-geometry';

describe('OpenSeadragon tile geometry', () => {
  it('uses one OSD level per power of two of the long edge', () => {
    expect(osdMaxLevel(2048, 1024)).toBe(11);
    expect(osdMaxLevel(512, 512)).toBe(9);
    expect(osdMaxLevel(1000, 10)).toBe(10);
  });

  it('maps OSD tiles to level-0 regions', () => {
    // Full resolution.
    expect(osdTileRegion(11, 1, 0, 512, 2048, 1024)).toEqual({
      x: 512,
      y: 0,
      width: 512,
      height: 512,
      targetWidth: 512,
      targetHeight: 512,
    });
    // Half resolution: one tile covers 1024 level-0 pixels.
    expect(osdTileRegion(10, 1, 0, 512, 2048, 1024)).toEqual({
      x: 1024,
      y: 0,
      width: 1024,
      height: 1024,
      targetWidth: 512,
      targetHeight: 512,
    });
    // Quarter resolution: the whole slide fits in one 512x256 tile.
    expect(osdTileRegion(9, 0, 0, 512, 2048, 1024)).toEqual({
      x: 0,
      y: 0,
      width: 2048,
      height: 1024,
      targetWidth: 512,
      targetHeight: 256,
    });
  });

  it('clips edge tiles and rejects tiles outside the level', () => {
    expect(osdTileRegion(10, 1, 0, 512, 1000, 600)).toEqual({
      x: 512,
      y: 0,
      width: 488,
      height: 512,
      targetWidth: 488,
      targetHeight: 512,
    });
    expect(osdTileRegion(10, 2, 0, 512, 1000, 600)).toBeNull();
  });

  it('serves tiles from a 4x-step pyramid (Aperio-style) at the right scale', async () => {
    const bytes = buildPyramidalOmeTiff({
      width: 1024,
      height: 1024,
      levels: 3,
      factor: 4,
      tileSize: 128,
    });
    const loader = await createOmeTiffTileLoader(bytes, 'aperio-like.tif');
    expect(loader.meta.downsamples).toEqual([1, 4, 16]);
    // OSD level 8 of 10 is a quarter of full resolution.
    const r = osdTileRegion(8, 0, 0, 256, 1024, 1024)!;
    expect(r.targetWidth).toBe(256);
    const tile = await loader.readRegion(
      r.x,
      r.y,
      r.width,
      r.height,
      r.targetWidth,
      r.targetHeight
    );
    for (const [x, y] of [
      [3, 5],
      [100, 200],
    ] as const) {
      const o = (y * 256 + x) * 4;
      expect([tile.rgba[o], tile.rgba[o + 1], tile.rgba[o + 2]]).toEqual(hePattern(x * 4, y * 4));
    }
  });
});
