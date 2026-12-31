import { zstdCompressSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { buildCzi, cziSamples, type CziSubblock } from '../e2e/fixtures/czi';
import { solidJpeg } from '../e2e/fixtures/raster';
import { openSlide, sniffSlideContainer } from '../src/lib/pathology/tilesources/index';

const fine = (x: number, y: number) => [(x * 5) % 256, (y * 7) % 256, ((x + y) * 3) % 256];

const pixelAt = (rgba: Uint8ClampedArray, w: number, x: number, y: number) =>
  Array.from(rgba.subarray((y * w + x) * 4, (y * w + x) * 4 + 4));

/** A level-0 subblock covering (x, y, w, h) of `pixel`. */
function tile(
  x: number,
  y: number,
  w: number,
  h: number,
  pixel: (x: number, y: number) => number[],
  more: Partial<CziSubblock> = {}
): CziSubblock {
  const pixelType = (more.pixelType ?? 3) as 0 | 1 | 3 | 4 | 9;
  return {
    x,
    y,
    w,
    h,
    pixelType,
    compression: 0,
    data: cziSamples(w, h, pixelType, (u, v) => pixel(x + u, y + v)),
    ...more,
  };
}

/** A pyramid subblock: level-0 rectangle (x, y, w, h) stored at 1/ds. */
function pyramidTile(x: number, y: number, w: number, h: number, ds: number, pixel: (x: number, y: number) => number[]) {
  const sw = w / ds;
  const sh = h / ds;
  return {
    x,
    y,
    w,
    h,
    storedW: sw,
    storedH: sh,
    pixelType: 3,
    compression: 0,
    data: cziSamples(sw, sh, 3, (u, v) => pixel(x + u * ds, y + v * ds)),
  };
}

const open = (bytes: Uint8Array, filename = 'scan.czi') => openSlide({ bytes, filename });

describe('Zeiss CZI', () => {
  it('composites the mosaic tiles of every scene, with its pyramid and pixel size', async () => {
    const shifted = (x: number, y: number) => fine(x - 1000, y - 500);
    const czi = buildCzi({
      mpp: 0.22,
      subblocks: [
        tile(1000, 500, 64, 48, shifted, { dims: { C: 0, M: 0, S: 0 } }),
        tile(1064, 500, 64, 48, shifted, { dims: { C: 0, M: 1, S: 0 } }),
        // A second scene further down.
        tile(1000, 548, 128, 48, shifted, { dims: { C: 0, M: 0, S: 1 } }),
        // A second channel that must not be shown.
        tile(1000, 500, 128, 96, () => [255, 0, 0], { dims: { C: 1 } }),
        // Pyramid level 2: the whole slide in one subblock.
        { ...pyramidTile(1000, 500, 128, 96, 2, shifted), dims: { C: 0 } },
      ],
    });
    expect(sniffSlideContainer(czi)).toBe('czi');
    const loader = await open(czi);
    expect(loader.meta).toMatchObject({ width: 128, height: 96, vendor: 'Zeiss', levels: 2 });
    expect(loader.meta.downsamples).toEqual([1, 2]);
    expect(loader.meta.mppX).toBeCloseTo(0.22);
    expect(loader.meta.mppY).toBeCloseTo(0.22);
    const full = await loader.readRegion(0, 0, 128, 96, 128, 96);
    for (const [x, y] of [
      [10, 10],
      [70, 20],
      [100, 60],
      [5, 90],
    ] as const) {
      expect(pixelAt(full.rgba, 128, x, y)).toEqual([...fine(x, y), 255]);
    }
    // The pyramid subblock serves the zoomed-out view.
    const half = await loader.readRegion(0, 0, 128, 96, 64, 48);
    expect(pixelAt(half.rgba, 64, 30, 20)).toEqual([...fine(60, 40), 255]);
  });

  it('works out zoomed-out views from full resolution when there is no pyramid', async () => {
    const flat = (x: number) => [x < 32 ? 40 : 200, 100, 50];
    const loader = await open(buildCzi({ subblocks: [tile(0, 0, 32, 32, flat), tile(32, 0, 32, 32, flat)] }));
    expect(loader.meta.levels).toBe(1);
    expect(loader.meta.mppX).toBeNull();
    const small = await loader.readRegion(0, 0, 64, 32, 16, 8);
    expect(pixelAt(small.rgba, 16, 2, 4)).toEqual([40, 100, 50, 255]);
    expect(pixelAt(small.rgba, 16, 12, 4)).toEqual([200, 100, 50, 255]);
  });

  it('reads Zstandard subblocks, including hi-lo packed 16-bit ones, through a display window', async () => {
    const grey8 = (x: number, y: number) => [(x + y) % 256];
    const a = tile(0, 0, 16, 16, grey8, { pixelType: 0 });
    const zstd8 = buildCzi({ subblocks: [{ ...a, compression: 5, data: zstdCompressSync(a.data) }] });
    const l8 = await open(zstd8);
    expect(l8.display).toBeUndefined();
    expect(pixelAt((await l8.readRegion(0, 0, 16, 16, 16, 16)).rgba, 16, 5, 3)).toEqual([8, 8, 8, 255]);

    // Gray16, values 1000..1000 + 4 × 255.
    const grey16 = (x: number, y: number) => [1000 + 4 * ((x * 16 + y) % 256)];
    const b = tile(0, 0, 16, 16, grey16, { pixelType: 1 });
    const half = b.data.length / 2;
    const packed = new Uint8Array(b.data.length);
    for (let i = 0; i < half; i++) {
      packed[i] = b.data[i * 2]!;
      packed[half + i] = b.data[i * 2 + 1]!;
    }
    const header = new Uint8Array([3, 1, 1]);
    const zstd16 = buildCzi({
      subblocks: [{ ...b, compression: 6, data: new Uint8Array([...header, ...zstdCompressSync(packed)]) }],
    });
    const l16 = await open(zstd16);
    expect(l16.display?.auto.low).toBeGreaterThanOrEqual(1000);
    expect(l16.display?.auto.high).toBeLessThanOrEqual(2020);
    l16.display!.set({ low: 1000, high: 2020 });
    const got = await l16.readRegion(0, 0, 16, 16, 16, 16);
    // (x 2, y 3): 1000 + 4 × 35 = 1140 → (140 / 1020) × 255 = 35.
    expect(pixelAt(got.rgba, 16, 2, 3)).toEqual([35, 35, 35, 255]);
    l16.display!.set({ low: 1000, high: 1255 });
    const brighter = await l16.readRegion(0, 0, 16, 16, 16, 16);
    expect(pixelAt(brighter.rgba, 16, 2, 3)[0]).toBe(140);
  });

  it('reads JPEG, Bgr48 and Bgra32 subblocks', async () => {
    const jpeg = buildCzi({
      subblocks: [{ x: 0, y: 0, w: 32, h: 16, pixelType: 3, compression: 1, data: solidJpeg(32, 16, [200, 60, 120]) }],
    });
    const lj = await open(jpeg);
    const pj = pixelAt((await lj.readRegion(0, 0, 32, 16, 32, 16)).rgba, 32, 10, 10);
    [200, 60, 120].forEach((v, i) => expect(Math.abs(pj[i]! - v)).toBeLessThanOrEqual(2));

    const wide = await open(buildCzi({ subblocks: [tile(0, 0, 8, 8, () => [4000, 2000, 1000], { pixelType: 4 })] }));
    wide.display!.set({ low: 0, high: 4000 });
    const pw = pixelAt((await wide.readRegion(0, 0, 8, 8, 8, 8)).rgba, 8, 1, 1);
    expect(pw).toEqual([255, 128, 64, 255]);

    const alpha = await open(buildCzi({ subblocks: [tile(0, 0, 8, 8, () => [10, 20, 30, 255], { pixelType: 9 })] }));
    expect(pixelAt((await alpha.readRegion(0, 0, 8, 8, 8, 8)).rgba, 8, 3, 3)).toEqual([10, 20, 30, 255]);
  });

  it('opens JPEG XR subblocks (A5, tests/pathology.jpegxr.test.ts); bytes that are not JPEG XR fail when read, by name', async () => {
    const czi = buildCzi({ subblocks: [{ ...tile(0, 0, 8, 8, fine), compression: 4 }] });
    const loader = await open(czi, 'scanner.czi');
    await expect(loader.readRegion(0, 0, 8, 8, 8, 8)).rejects.toThrow(/CZI file scanner\.czi could not be opened: a JPEG XR subblock could not be decoded/);
  });

  it('explains other unsupported files', async () => {
    await expect(open(buildCzi({ subblocks: [{ ...tile(0, 0, 8, 8, fine), compression: 2 }] }))).rejects.toThrow(
      /CZI file scan\.czi uses LZW compression/
    );
    const float = buildCzi({ subblocks: [{ ...tile(0, 0, 8, 8, fine), pixelType: 2 }] });
    await expect(open(float)).rejects.toThrow(/CZI file scan\.czi stores Gray32Float pixels/);
    const part = buildCzi({ filePart: 1, subblocks: [tile(0, 0, 8, 8, fine)] });
    await expect(open(part)).rejects.toThrow(/part 2 of a CZI slide split over several files/);
    const cut = buildCzi({ subblocks: [tile(0, 0, 8, 8, fine)] });
    await expect(open(cut.subarray(0, 600))).rejects.toThrow(/CZI file scan\.czi could not be opened/);
    const short = buildCzi({ subblocks: [{ ...tile(0, 0, 8, 8, fine), data: new Uint8Array(10) }] });
    const loader = await open(short);
    await expect(loader.readRegion(0, 0, 8, 8, 8, 8)).rejects.toThrow(/fewer pixels than its size says/);
  });

  it('refuses a subblock with a negative metadata size', async () => {
    const czi = buildCzi({ subblocks: [tile(0, 0, 8, 8, fine)] }).slice();
    const segment = new TextDecoder('latin1').decode(czi).indexOf('ZISRAWSUBBLOCK');
    expect(segment).toBeGreaterThan(0);
    // MetadataSize follows the 32-byte segment header.
    new DataView(czi.buffer).setInt32(segment + 32, -1000, true);
    const loader = await open(czi);
    await expect(loader.readRegion(0, 0, 8, 8, 8, 8)).rejects.toThrow(
      /CZI file scan\.czi could not be opened: a subblock header has a negative size/
    );
  });
});
