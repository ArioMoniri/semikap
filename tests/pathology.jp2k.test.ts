import { beforeAll, describe, expect, it } from 'vitest';
import { loadJ2kEncoder, samplesOf, wrapJp2, type J2kEncode } from '../e2e/fixtures/jp2k';
import { buildPyramidalOmeTiff, hePattern } from '../e2e/fixtures/ome-tiff';
import { openSlide } from '../src/lib/pathology/tilesources/index';
import {
  decodeJp2k,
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
