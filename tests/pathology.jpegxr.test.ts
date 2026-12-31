/**
 * A5: JPEG XR in CZI and MRXS. The codestreams in tests/fixtures/pathology/
 * jpegxr/ are real pixels of the example H&E section (CPTAC-COAD, CC BY 4.0)
 * encoded losslessly by jxrlib's own encoder (scripts/build_jpegxr_fixture.py),
 * so a decode must give back exactly the samples encoded (their SHA-256 is in
 * expected.json). The CZI and MRXS containers around them are built here.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { buildCzi, type CziSubblock } from '../e2e/fixtures/czi';
import { buildMrxs } from '../e2e/fixtures/mrxs';
import { realSlide, type RealSlide } from '../e2e/fixtures/real-slide';
import { decodeJpegXr } from '../src/lib/pathology/tilesources/jpegxr';
import { openSlide } from '../src/lib/pathology/tilesources/index';

const DIR = 'tests/fixtures/pathology/jpegxr';
const jxr = (name: string) => new Uint8Array(readFileSync(`${DIR}/${name}.jxr`));
const expected = JSON.parse(readFileSync(`${DIR}/expected.json`, 'utf8')) as Record<string, { width: number; height: number; samples: number; bits: number; sha256: string }>;
const sha = (a: Uint8Array | Uint16Array) => createHash('sha256').update(new Uint8Array(a.buffer, a.byteOffset, a.byteLength)).digest('hex');
/** The fixture's pixels came from Pillow's JPEG decode, the tests' from geotiff's: under 2 levels apart on average. */
const JPEG_DECODERS = 2;

let real: RealSlide;
beforeAll(async () => {
  real = await realSlide();
});

function meanDiff(rgba: Uint8ClampedArray, w: number, h: number, pixel: (x: number, y: number) => number[]) {
  let s = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++) s += Math.abs(rgba[(y * w + x) * 4 + c]! - pixel(x, y)[c]!);
  return s / (w * h * 3);
}

describe('JPEG XR decoder', () => {
  it('gives back exactly the samples encoded, colour (B, G, R) and 16-bit grey', async () => {
    for (const name of ['bgr24_a', 'bgr24_b', 'gray16']) {
      const img = await decodeJpegXr(jxr(name));
      const e = expected[name]!;
      expect([img.width, img.height, img.samples, img.data instanceof Uint16Array ? 16 : 8]).toEqual([e.width, e.height, e.samples, e.bits]);
      expect(sha(img.data)).toBe(e.sha256);
    }
  });

  it('refuses what is not JPEG XR', async () => {
    await expect(decodeJpegXr(new Uint8Array([1, 2, 3, 4]))).rejects.toThrow();
  });
});

describe('CZI with JPEG XR subblocks', () => {
  const block = (x: number, name: string, pixelType: number): CziSubblock => ({ x, y: 0, w: 128, h: 96, pixelType, compression: 4, data: jxr(name) });

  it('opens a Bgr24 mosaic of two subblocks with the section where it was', async () => {
    const loader = await openSlide({ bytes: buildCzi({ mpp: 0.25, subblocks: [block(0, 'bgr24_a', 3), block(128, 'bgr24_b', 3)] }), filename: 'scan.czi' });
    expect([loader.meta.width, loader.meta.height]).toEqual([256, 96]);
    const tile = await loader.readRegion(0, 0, 256, 96, 256, 96);
    expect(meanDiff(tile.rgba, 256, 96, (x, y) => real.pixel(1400 + x, 300 + y))).toBeLessThan(JPEG_DECODERS);
    // Exactly the decoded samples, in RGB.
    const a = await decodeJpegXr(jxr('bgr24_a'));
    let d = 0;
    for (let y = 0; y < 96; y++) for (let x = 0; x < 128; x++) for (let c = 0; c < 3; c++) d += Math.abs(tile.rgba[(y * 256 + x) * 4 + c]! - a.data[(y * 128 + x) * 3 + 2 - c]!);
    expect(d).toBe(0);
  });

  it('opens a Gray16 subblock through the display window', async () => {
    const loader = await openSlide({ bytes: buildCzi({ mpp: 0.25, subblocks: [block(0, 'gray16', 1)] }), filename: 'fluo.czi' });
    expect(loader.display).toBeDefined();
    loader.display!.set({ low: 0, high: 25500 });
    const tile = await loader.readRegion(0, 0, 128, 96, 128, 96);
    expect(meanDiff(tile.rgba, 128, 96, (x, y) => {
      const g = real.pixel(1400 + x, 300 + y)[1];
      return [g, g, g];
    })).toBeLessThan(JPEG_DECODERS);
  });

  it('says what is wrong with a damaged JPEG XR subblock', async () => {
    const bad = { ...block(0, 'bgr24_a', 3), data: jxr('bgr24_a').slice(0, 200) };
    const loader = await openSlide({ bytes: buildCzi({ subblocks: [bad] }), filename: 'bad.czi' });
    await expect(loader.readRegion(0, 0, 128, 96, 128, 96)).rejects.toThrow(/JPEG XR subblock could not be decoded/);
  });
});

describe('MRXS with JPEG XR tiles', () => {
  it('opens a slide whose camera images are JPEG XR', async () => {
    const tiles = [jxr('bgr24_a'), jxr('bgr24_b')];
    let k = 0;
    const f = buildMrxs({ imagesX: 2, imagesY: 1, imageW: 128, imageH: 96, pixel: () => [0, 0, 0], format: 'JPEGXR', encode: () => tiles[k++ % 2]! });
    const loader = await openSlide({
      bytes: f.slidedat,
      filename: 'jxr.mrxs',
      files: [
        { path: 'jxr/Index.dat', bytes: f.index },
        { path: 'jxr/Data0000.dat', bytes: f.data },
      ],
    });
    const tile = await loader.readRegion(0, 0, 256, 96, 256, 96);
    expect(meanDiff(tile.rgba, 256, 96, (x, y) => real.pixel(1400 + x, 300 + y))).toBeLessThan(JPEG_DECODERS);
  });
});
