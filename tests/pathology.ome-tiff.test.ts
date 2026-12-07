import { describe, expect, it } from 'vitest';
import { buildJpegTiff, buildPyramidalOmeTiff, hePattern } from '../e2e/fixtures/ome-tiff';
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

  it.each([
    { unit: 3 as const, perUnit: 40000, label: 'centimetre' },
    { unit: 2 as const, perUnit: 101600, label: 'inch' },
  ])('reads RATIONAL XResolution/YResolution per $label', async ({ unit, perUnit }) => {
    const bytes = buildPyramidalOmeTiff({
      width: 256,
      height: 256,
      levels: 1,
      mpp: null,
      resolution: { x: perUnit, y: perUnit, unit },
    });
    const loader = await createOmeTiffTileLoader(bytes, 'scanner.tif');
    expect(loader.meta.mppX).toBeCloseTo(0.25, 6);
    expect(loader.meta.mppY).toBeCloseTo(0.25, 6);
  });

  it('converts YCbCr pixels to RGB', async () => {
    const bytes = buildPyramidalOmeTiff({
      width: 256,
      height: 256,
      levels: 1,
      tileSize: 128,
      photometric: 'ycbcr',
    });
    const loader = await createOmeTiffTileLoader(bytes, 'ndpi-like.tif');
    const tile = await loader.readRegion(0, 0, 128, 128, 128, 128);
    for (const [x, y] of [
      [0, 0],
      [32, 32],
      [100, 5],
    ] as const) {
      const o = (y * 128 + x) * 4;
      const [r, g, b] = hePattern(x, y);
      expect(Math.abs((tile.rgba[o] as number) - r)).toBeLessThanOrEqual(2);
      expect(Math.abs((tile.rgba[o + 1] as number) - g)).toBeLessThanOrEqual(2);
      expect(Math.abs((tile.rgba[o + 2] as number) - b)).toBeLessThanOrEqual(2);
    }
  });

  it.each(['subifds', 'ifd-chain'] as const)(
    'opens a big-endian pyramid (%s layout)',
    async (layout) => {
      const bytes = buildPyramidalOmeTiff({
        width: 512,
        height: 384,
        levels: 3,
        tileSize: 64,
        layout,
        byteOrder: 'MM',
        // Bio-Formats writes a single SampleFormat value for RGB.
        sampleFormat: [1],
        mpp: null,
        resolution: { x: 40000, y: 40000, unit: 3 },
      });
      const loader = await createOmeTiffTileLoader(bytes, 'bioformats.ome.tif');
      expect(loader.meta.levelDims).toEqual([
        [512, 384],
        [256, 192],
        [128, 96],
      ]);
      expect(loader.meta.mppX).toBeCloseTo(0.25, 6);
      for (const [x0, y0, ds] of [
        [200, 100, 1],
        [256, 128, 2],
        [0, 0, 4],
      ] as const) {
        const tile = await loader.readRegion(x0, y0, 64 * ds, 64 * ds, 64, 64);
        const o = (10 * 64 + 20) * 4;
        expect([tile.rgba[o], tile.rgba[o + 1], tile.rgba[o + 2], tile.rgba[o + 3]]).toEqual([
          ...hePattern(x0 + 20 * ds, y0 + 10 * ds),
          255,
        ]);
      }
    }
  );

  it.each([33003, 33005])('reports JPEG 2000 tiles that do not decode (compression %i) when the slide opens', async (c) => {
    const bytes = buildPyramidalOmeTiff({ width: 256, height: 256, levels: 1, compressionTag: c });
    await expect(createOmeTiffTileLoader(bytes, 'aperio.svs')).rejects.toThrow(/JPEG 2000/);
  });

  it('decodes JPEG tiles that rely on the standard Huffman tables', async () => {
    // Tile 0 carries its own DHT, tile 1 carries none and JPEGTables only
    // holds the quantisation tables (as in OpenSlide's CMU-1 JPEG TIFF).
    // libjpeg falls back to the JPEG Annex K tables for tile 1.
    const b64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
    const bytes = buildJpegTiff({
      width: 32,
      height: 16,
      tileSize: 16,
      photometric: 6,
      jpegTables: b64(JPEG_TABLES),
      tiles: [b64(JPEG_TILE_WITH_DHT), b64(JPEG_TILE_WITHOUT_DHT)],
    });
    const loader = await createOmeTiffTileLoader(bytes, 'jpeg.tif');
    // Read tile 1 on its own first: it must not depend on tile 0's tables.
    const right = await loader.readRegion(16, 0, 16, 16, 16, 16);
    const left = await loader.readRegion(0, 0, 16, 16, 16, 16);
    const near = (got: ArrayLike<number>, want: number[]) =>
      want.forEach((v, i) => expect(Math.abs((got[i] as number) - v)).toBeLessThanOrEqual(4));
    near(Array.from(right.rgba.subarray(0, 3)), [70, 40, 120]);
    near(Array.from(left.rgba.subarray(0, 3)), [236, 190, 214]);
  });

  describe('16-bit display window', () => {
    // Left half 1000, right half 3000: one tile each.
    const bytes = () =>
      buildPyramidalOmeTiff({
        width: 256,
        height: 128,
        levels: 2,
        tileSize: 128,
        photometric: 'gray16',
        gray16: (x) => (x < 128 ? 1000 : 3000),
      });

    it('uses one window for the whole slide, so tiles do not seam', async () => {
      const loader = await createOmeTiffTileLoader(bytes(), 'fluo.ome.tif');
      expect(loader.display?.auto).toEqual({ low: 1000, high: 3000 });
      const left = await loader.readRegion(0, 0, 128, 128, 128, 128);
      const right = await loader.readRegion(128, 0, 128, 128, 128, 128);
      expect(left.rgba[0]).toBe(0);
      expect(right.rgba[0]).toBe(255);
    });

    it('applies a manual window', async () => {
      const loader = await createOmeTiffTileLoader(bytes(), 'fluo.ome.tif');
      loader.display!.set({ low: 0, high: 4000 });
      expect(loader.display!.current()).toEqual({ low: 0, high: 4000 });
      const right = await loader.readRegion(128, 0, 128, 128, 128, 128);
      expect(right.rgba[0]).toBe(Math.round((3000 / 4000) * 255));
    });

    it('has no display window for 8-bit slides', async () => {
      const loader = await createOmeTiffTileLoader(
        buildPyramidalOmeTiff({ width: 128, height: 128, levels: 1 }),
        'rgb.tif'
      );
      expect(loader.display).toBeUndefined();
    });
  });
});

// Baseline JPEG pieces (16 × 16, 4:4:4, PIL quality 90, standard tables).
const JPEG_TABLES =
  '/9j/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/2wBDAQMEBAUEBQkFBQkUDQsNFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBT/2Q==';
const JPEG_TILE_WITH_DHT =
  '/9j/wAARCAAQABADAREAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD7QrrPuAoAKACgD//Z';
const JPEG_TILE_WITHOUT_DHT = '/9j/wAARCAAQABADAREAAhEBAxEB/9oADAMBAAIRAxEAPwD5Er9dPVCgAoAKAP/Z';
