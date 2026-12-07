import { describe, expect, it } from 'vitest';
import { buildPyramidalOmeTiff, hePattern } from '../e2e/fixtures/ome-tiff';
import { createOmeTiffTileLoader } from '../src/lib/pathology/tilesources/ome-tiff';

describe('OME-TIFF tile loader', () => {
  it('ignores SVS label and macro images that are not part of the pyramid', async () => {
    const bytes = buildPyramidalOmeTiff({
      width: 2048,
      height: 1536,
      levels: 3,
      factor: 4,
      tileSize: 256,
      layout: 'ifd-chain',
      associated: [
        { width: 900, height: 300 }, // macro: wrong aspect ratio
        { width: 300, height: 300 }, // label
      ],
    });
    const loader = await createOmeTiffTileLoader(bytes, 'aperio-like.svs');
    expect(loader.meta.levelDims).toEqual([
      [2048, 1536],
      [512, 384],
      [128, 96],
    ]);
  });

  it.each(['ifd-chain', 'subifds'] as const)(
    'reads every pyramid level and the OME-XML MPP (%s layout)',
    async (layout) => {
      const bytes = buildPyramidalOmeTiff({
        width: 512,
        height: 384,
        levels: 3,
        tileSize: 128,
        mpp: 0.25,
        layout,
      });
      const loader = await createOmeTiffTileLoader(bytes, 'fixture.ome.tif');
      expect(loader.meta.width).toBe(512);
      expect(loader.meta.height).toBe(384);
      expect(loader.meta.levels).toBe(3);
      expect(loader.meta.levelDims).toEqual([
        [512, 384],
        [256, 192],
        [128, 96],
      ]);
      expect(loader.meta.downsamples).toEqual([1, 2, 4]);
      expect(loader.meta.mppX).toBeCloseTo(0.25);
      expect(loader.meta.mppY).toBeCloseTo(0.25);
    }
  );

  it('leaves MPP null when the file carries no calibration', async () => {
    const bytes = buildPyramidalOmeTiff({ width: 256, height: 256, levels: 1, mpp: null });
    const loader = await createOmeTiffTileLoader(bytes, 'plain.tif');
    expect(loader.meta.mppX).toBeNull();
  });

  it('reads a region from the matching pyramid level', async () => {
    const bytes = buildPyramidalOmeTiff({ width: 512, height: 384, levels: 3, tileSize: 128 });
    const loader = await createOmeTiffTileLoader(bytes, 'fixture.ome.tif');
    // 2x downsample request: served from level 1 without resampling.
    const tile = await loader.readRegion(128, 64, 256, 128, 128, 64);
    expect(tile.width).toBe(128);
    expect(tile.height).toBe(64);
    for (const [x, y] of [
      [0, 0],
      [17, 33],
      [127, 63],
    ] as const) {
      const expected = hePattern(128 + x * 2, 64 + y * 2);
      const o = (y * 128 + x) * 4;
      expect([tile.rgba[o], tile.rgba[o + 1], tile.rgba[o + 2], tile.rgba[o + 3]]).toEqual([
        ...expected,
        255,
      ]);
    }
  });

  it('pads regions that extend past the slide edge instead of failing', async () => {
    const bytes = buildPyramidalOmeTiff({ width: 300, height: 200, levels: 1, tileSize: 128 });
    const loader = await createOmeTiffTileLoader(bytes, 'edge.ome.tif');
    const tile = await loader.readRegion(256, 128, 128, 128, 128, 128);
    expect(tile.width).toBe(128);
    expect(tile.height).toBe(128);
    // Inside the slide (x=256+10, y=128+10).
    const inside = (10 * 128 + 10) * 4;
    expect(tile.rgba[inside + 3]).toBe(255);
    expect([tile.rgba[inside], tile.rgba[inside + 1], tile.rgba[inside + 2]]).toEqual(
      hePattern(266, 138)
    );
    // Outside the slide (x=256+100 > 300): transparent padding.
    const outside = (10 * 128 + 100) * 4;
    expect(tile.rgba[outside + 3]).toBe(0);
  });
});
