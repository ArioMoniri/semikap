import { beforeAll, describe, expect, it } from 'vitest';
import { loadJ2kEncoder, samplesOf, wrapJp2, type J2kEncode } from '../e2e/fixtures/jp2k';
import { buildPyramidalOmeTiff, hePattern } from '../e2e/fixtures/ome-tiff';
import { openSlide } from '../src/lib/pathology/tilesources/index';
import {
  decodeJp2k,
  Jp2kError,
  readJ2kHeader,
  readJp2,
} from '../src/lib/pathology/tilesources/jp2k';

let encode: J2kEncode;
beforeAll(async () => {
  encode = await loadJ2kEncoder();
});

/** JFIF RGB → YCbCr (what Aperio 33003 tiles and sYCC hold). */
function toYCbCr([r, g, b]: number[]): number[] {
  const c = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  return [
    c(0.299 * r! + 0.587 * g! + 0.114 * b!),
    c(-0.168736 * r! - 0.331264 * g! + 0.5 * b! + 128),
    c(0.5 * r! - 0.418688 * g! - 0.081312 * b! + 128),
  ];
}

const near = (got: ArrayLike<number>, want: number[], tol = 3) =>
  want.forEach((v, i) => expect(Math.abs((got[i] as number) - v)).toBeLessThanOrEqual(tol));

const gradient = (x: number, y: number) => [(x * 7) % 256, (y * 5) % 256, (x + y) % 256];

describe('JPEG 2000 codestreams', () => {
  it('reads size, components and wavelet levels from the header', () => {
    const cs = encode(samplesOf(40, 24, gradient), 40, 24, 3, 3);
    expect(readJ2kHeader(cs)).toMatchObject({
      width: 40,
      height: 24,
      components: 3,
      bitDepth: 8,
      signed: false,
      subsampled: false,
      decompositions: 3,
    });
  });

  it('decodes losslessly, and at reduced resolution', async () => {
    const samples = samplesOf(40, 24, gradient);
    const cs = encode(samples, 40, 24, 3, 2);
    const full = await decodeJp2k(cs);
    expect([full.width, full.height, full.components]).toEqual([40, 24, 3]);
    expect(Array.from(full.data)).toEqual(Array.from(samples));
    const half = await decodeJp2k(cs, { reduce: 1 });
    expect([half.width, half.height]).toEqual([20, 12]);
  });

  it('converts YCbCr to RGB when asked (Aperio 33003)', async () => {
    const rgb = [200, 60, 120];
    const cs = encode(samplesOf(8, 8, () => toYCbCr(rgb)), 8, 8, 3);
    const img = await decodeJp2k(cs, { ycbcr: true });
    near(img.data.subarray(0, 3), rgb);
  });

  it('refuses subsampled colour components with a JPEG 2000 message', async () => {
    const cs = encode(samplesOf(8, 8, gradient), 8, 8, 3).slice();
    // SIZ: marker at 2, components from byte 2 + 4 + 36; XRsiz of component 1.
    cs[2 + 4 + 37 + 3] = 2;
    expect(readJ2kHeader(cs).subsampled).toBe(true);
    await expect(decodeJp2k(cs)).rejects.toThrow(/JPEG 2000.*subsampled/);
  });

  it('names JPEG 2000 when the data is damaged', async () => {
    const cs = new Uint8Array([0xff, 0x4f, 0xff, 0x51, 0, 5, 1, 2, 3, 4, 5]);
    await expect(decodeJp2k(cs)).rejects.toThrow(/JPEG 2000/);
    await expect(decodeJp2k(new Uint8Array([1, 2, 3, 4]))).rejects.toThrow(/JPEG 2000/);
  });
});

describe('Aperio SVS with JPEG 2000 tiles', () => {
  it('opens a 33005 (RGB) pyramid and reads every level', async () => {
    const bytes = buildPyramidalOmeTiff({
      width: 512,
      height: 384,
      levels: 3,
      tileSize: 128,
      layout: 'ifd-chain',
      compressionTag: 33005,
      tileCodec: (t, size, spp) => encode(t, size, size, spp),
    });
    const loader = await openSlide({ bytes, filename: 'CMU-like-33005.svs' });
    expect(loader.meta.levelDims).toEqual([
      [512, 384],
      [256, 192],
      [128, 96],
    ]);
    for (const ds of [1, 2, 4]) {
      const x0 = 64;
      const y0 = 32;
      const tile = await loader.readRegion(x0, y0, 64 * ds, 64 * ds, 64, 64);
      const o = (10 * 64 + 20) * 4;
      expect(Array.from(tile.rgba.subarray(o, o + 4))).toEqual([
        ...hePattern(x0 + 20 * ds, y0 + 10 * ds),
        255,
      ]);
    }
  });

  it('converts 33003 (YCbCr) tiles to RGB', async () => {
    const bytes = buildPyramidalOmeTiff({
      width: 256,
      height: 256,
      levels: 1,
      tileSize: 128,
      layout: 'ifd-chain',
      photometric: 'ycbcr',
      compressionTag: 33003,
      tileCodec: (t, size, spp) => encode(t, size, size, spp),
    });
    const loader = await openSlide({ bytes, filename: 'aperio-33003.svs' });
    const tile = await loader.readRegion(0, 0, 64, 64, 64, 64);
    // (32, 32) is the centre of a dark disc, (0, 0) the pink background.
    near(tile.rgba.subarray((32 * 64 + 32) * 4), hePattern(32, 32));
    near(tile.rgba.subarray(0, 3), hePattern(0, 0));
  });

  it('reads a single-strip TIFF whose RowsPerStrip is 2^32 - 1', async () => {
    const [w, h] = [40, 24];
    const strip = encode(samplesOf(w, h, gradient), w, h, 3);
    // Little-endian TIFF: header, one IFD of 10 entries, BitsPerSample, strip.
    const ifdAt = 8;
    const bpsAt = ifdAt + 2 + 10 * 12 + 4;
    const stripAt = bpsAt + 6;
    const bytes = new Uint8Array(stripAt + strip.length);
    const dv = new DataView(bytes.buffer);
    bytes.set([0x49, 0x49]);
    dv.setUint16(2, 42, true);
    dv.setUint32(4, ifdAt, true);
    const entries: Array<[tag: number, type: 3 | 4, count: number, value: number]> = [
      [256, 4, 1, w],
      [257, 4, 1, h],
      [258, 3, 3, bpsAt],
      [259, 3, 1, 33005],
      [262, 3, 1, 2],
      [273, 4, 1, stripAt],
      [277, 3, 1, 3],
      [278, 4, 1, 0xffffffff],
      [279, 4, 1, strip.length],
      [284, 3, 1, 1],
    ];
    dv.setUint16(ifdAt, entries.length, true);
    entries.forEach(([tag, type, count, value], i) => {
      const at = ifdAt + 2 + i * 12;
      dv.setUint16(at, tag, true);
      dv.setUint16(at + 2, type, true);
      dv.setUint32(at + 4, count, true);
      if (type === 3 && count === 1) dv.setUint16(at + 8, value, true);
      else dv.setUint32(at + 8, value, true);
    });
    for (let i = 0; i < 3; i++) dv.setUint16(bpsAt + 2 * i, 8, true);
    bytes.set(strip, stripAt);

    const loader = await openSlide({ bytes, filename: 'one-strip.tif' });
    expect(loader.meta.levelDims).toEqual([[w, h]]);
    const tile = await loader.readRegion(0, 0, w, h, w, h);
    for (const [x, y] of [
      [0, 0],
      [13, 7],
      [39, 23],
    ] as const) {
      const o = (y * w + x) * 4;
      expect(Array.from(tile.rgba.subarray(o, o + 4))).toEqual([...gradient(x, y), 255]);
    }
  });

  it('reports undecodable JPEG 2000 tiles when the slide opens', async () => {
    const bytes = buildPyramidalOmeTiff({
      width: 256,
      height: 256,
      levels: 1,
      compressionTag: 33005,
      tileCodec: () => new Uint8Array([0xff, 0x4f, 0xff, 0x51, 0, 5, 1, 2, 3, 4, 5]),
    });
    const err = (await openSlide({ bytes, filename: 'broken-jp2k.svs' }).catch((e) => e)) as Error;
    expect(err.message).toMatch(/broken-jp2k\.svs uses JPEG 2000 compression \(TIFF compression 33005\)/);
    expect(err.message).toContain('vips tiffsave');
  });
});

describe('stand-alone JPEG 2000 images', () => {
  it('opens a .jp2 with its resolution and wavelet levels as the pyramid', async () => {
    const samples = samplesOf(600, 400, (x, y) => hePattern(x, y));
    const cs = encode(samples, 600, 400, 3, 3);
    const bytes = wrapJp2(cs, { width: 600, height: 400, components: 3, colourSpace: 16, pixelsPerMetre: 2_000_000 });
    expect(readJp2(bytes).mpp?.x).toBeCloseTo(0.5);
    const loader = await openSlide({ bytes, filename: 'image.jp2' });
    expect(loader.meta).toMatchObject({ width: 600, height: 400, levels: 2 });
    expect(loader.meta.mppX).toBeCloseTo(0.5);
    expect(loader.meta.levelDims).toEqual([
      [600, 400],
      [300, 200],
    ]);
    const tile = await loader.readRegion(100, 50, 64, 64, 64, 64);
    const o = (5 * 64 + 7) * 4;
    expect(Array.from(tile.rgba.subarray(o, o + 4))).toEqual([...hePattern(107, 55), 255]);
    // Shrunk view: the mean of the pink background stays pink.
    const overview = await loader.readRegion(0, 0, 600, 400, 150, 100);
    near(overview.rgba.subarray(0, 4), [...hePattern(0, 0), 255], 2);
  });

  it('converts sYCC and opens a raw codestream', async () => {
    const rgb = [40, 180, 90];
    const cs = encode(samplesOf(32, 32, () => toYCbCr(rgb)), 32, 32, 3);
    const sycc = await openSlide({
      bytes: wrapJp2(cs, { width: 32, height: 32, components: 3, colourSpace: 18 }),
      filename: 'sycc.jp2',
    });
    near((await sycc.readRegion(0, 0, 32, 32, 32, 32)).rgba.subarray(0, 3), rgb);
    const raw = await openSlide({ bytes: encode(samplesOf(32, 32, () => rgb), 32, 32, 3), filename: 'raw.j2k' });
    expect(raw.meta.mppX).toBeNull();
    near((await raw.readRegion(0, 0, 32, 32, 32, 32)).rgba.subarray(0, 3), rgb, 0);
  });

  it('names JP2 when a box is cut short', () => {
    const sig = [0, 0, 0, 0x0c, 0x6a, 0x50, 0x20, 0x20, 0x0d, 0x0a, 0x87, 0x0a];
    const ascii = (s: string) => Array.from(s, (c) => c.charCodeAt(0));
    // An XL box (length 1) whose 64-bit length runs past the end of the file.
    const xl = new Uint8Array([...sig, 0, 0, 0, 1, ...ascii('jp2c'), 0, 0, 0, 0]);
    expect(() => readJp2(xl)).toThrow(Jp2kError);
    expect(() => readJp2(xl)).toThrow(/JP2 file is damaged: its 'jp2c' box ends inside its 64-bit length/);
    // A capture resolution box with 4 of its 10 bytes.
    const resc = [0, 0, 0, 12, ...ascii('resc'), 0, 1, 0, 1];
    const res = [0, 0, 0, 8 + resc.length, ...ascii('res '), ...resc];
    const jp2h = [0, 0, 0, 8 + res.length, ...ascii('jp2h'), ...res];
    const short = new Uint8Array([...sig, ...jp2h]);
    expect(() => readJp2(short)).toThrow(/JP2 file is damaged: its resolution box 'resc' holds 4 bytes, not 10/);
  });

  it('refuses images too large to decode whole, with a conversion command', async () => {
    // A header-only codestream: SOC and a SIZ marker for 20000 × 20000 px.
    const siz = new Uint8Array(2 + 2 + 41);
    const dv = new DataView(siz.buffer);
    dv.setUint16(0, 0xff51);
    dv.setUint16(2, 41);
    dv.setUint32(6, 20000);
    dv.setUint32(10, 20000);
    dv.setUint16(38, 1);
    siz.set([7, 1, 1], 40);
    const bytes = new Uint8Array([0xff, 0x4f, ...siz]);
    const err = (await openSlide({ bytes, filename: 'big.j2k' }).catch((e) => e)) as Error;
    expect(err.message).toMatch(/JPEG 2000 file big\.j2k is 20000 × 20000 pixels/);
    expect(err.message).toContain('vips tiffsave');
  });
});
