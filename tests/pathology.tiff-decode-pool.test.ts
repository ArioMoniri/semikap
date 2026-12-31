import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fromArrayBuffer, type Pool } from 'geotiff';
import { describe, expect, it } from 'vitest';
import { buildPyramidalOmeTiff } from '../e2e/fixtures/ome-tiff';
import { realJpegTiledSlide } from '../e2e/fixtures/real-jpeg-slide';
import { realSlide } from '../e2e/fixtures/real-slide';
import { createOmeTiffTileLoader } from '../src/lib/pathology/tilesources/ome-tiff';
import { decodeTiffTile } from '../src/lib/pathology/tilesources/tiff-decoders';
import {
  createTiffDecodePool,
  isAbortError,
  type TiffDecodeBackend,
} from '../src/lib/pathology/tilesources/tiff-decode-pool';

// Tile decoding moves to a worker pool (#285). These tests drive the pool
// with an in-process stand-in for the worker that does what the worker does
// (structured-clone the message, run decodeTiffTile), so the bytes that
// reach the page can be compared with geotiff decoding in the calling thread.

function inProcessBackend(log: { calls: number }): TiffDecodeBackend {
  return {
    async decode(compression, params, buffer) {
      log.calls++;
      const msg = structuredClone({ compression, params, buffer }, { transfer: [buffer] });
      return decodeTiffTile(msg.compression, msg.params, msg.buffer);
    },
    // Node has no canvas: these tests read stored levels at their own pixels.
    resample: () => Promise.reject(new Error('no canvas in Node')),
    transformColour: () => Promise.reject(new Error('not used')),
    decodeImage: () => Promise.reject(new Error('not used')),
    decodeSamples: () => Promise.reject(new Error('not used')),
    terminate() {},
  };
}

/** A backend whose decodes finish only when the test says so. */
function gatedBackend() {
  const started: Array<{ release(): void; compression: number }> = [];
  const backend: TiffDecodeBackend = {
    decode(compression) {
      return new Promise<ArrayBuffer>((resolve) => {
        started.push({ compression, release: () => resolve(new ArrayBuffer(4)) });
      });
    },
    resample: () => Promise.reject(new Error('not used')),
    transformColour: () => Promise.reject(new Error('not used')),
    decodeImage: () => Promise.reject(new Error('not used')),
    decodeSamples: () => Promise.reject(new Error('not used')),
    terminate() {},
  };
  return { backend, started };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

let example: Promise<Uint8Array> | null = null;
/** The real example section as JPEG tiles, encoded once for this file. */
const exampleSlide = () => (example ??= realJpegTiledSlide());

/** Level-0 rectangles read at a stored level's own pixels (Node has no
 *  canvas for resampling): levels 0, 1 and 2 of the example, across tile
 *  edges and the slide's right and bottom edges. */
const READS: Array<[number, number, number, number, number, number]> = [
  [0, 0, 240, 240, 240, 240],
  [480, 240, 512, 512, 512, 512],
  [2300, 900, 512, 512, 512, 512],
  [1000, 300, 1024, 600, 512, 300],
  [0, 0, 2560, 1024, 1280, 512],
  [0, 0, 2560, 1024, 640, 256],
];

describe('TIFF tile decode pool', () => {
  it('decodes the real example slide in the pool, byte for byte as in the calling thread', async () => {
    const bytes = await exampleSlide();
    const log = { calls: 0 };
    const pool = createTiffDecodePool({ size: 3, spawn: () => inProcessBackend(log) });
    const pooled = await createOmeTiffTileLoader(bytes, 'example.svs', { decodePool: pool });
    const direct = await createOmeTiffTileLoader(bytes, 'example.svs', { decodePool: null });
    for (const r of READS) {
      const a = await pooled.readRegion(...r);
      const b = await direct.readRegion(...r);
      expect([a.width, a.height]).toEqual([b.width, b.height]);
      expect(Buffer.from(a.rgba).equals(Buffer.from(b.rgba)), `read ${r.join(',')}`).toBe(true);
    }
    // Every tile went through the pool.
    expect(log.calls).toBeGreaterThan(20);
    expect(pool.pending()).toBe(0);
  }, 60_000);

  it('puts 8-bit RGB tiles from the pool together byte for byte as geotiff does', async () => {
    // The real example as stored RGB tiles (no colour conversion on the way),
    // the layout the SVS tiles of the opt-in suite also take.
    const slide = await realSlide();
    const bytes = buildPyramidalOmeTiff({
      width: slide.width,
      height: slide.height,
      levels: 3,
      tileSize: 240,
      layout: 'ifd-chain',
      mpp: 4,
      pixel: slide.pixel,
    });
    const log = { calls: 0 };
    const pool = createTiffDecodePool({ size: 3, spawn: () => inProcessBackend(log) });
    const pooled = await createOmeTiffTileLoader(bytes, 'example-rgb.tif', { decodePool: pool });
    const direct = await createOmeTiffTileLoader(bytes, 'example-rgb.tif', { decodePool: null });
    for (const r of READS) {
      const a = await pooled.readRegion(...r);
      const b = await direct.readRegion(...r);
      expect(Buffer.from(a.rgba).equals(Buffer.from(b.rgba)), `read ${r.join(',')}`).toBe(true);
    }
    expect(log.calls).toBeGreaterThan(20);
  }, 60_000);

  it('runs no more decodes at a time than it has workers', async () => {
    const { backend, started } = gatedBackend();
    let spawned = 0;
    const pool = createTiffDecodePool({ size: 2, spawn: () => (spawned++, backend) });
    const reads = [1, 2, 3, 4, 5].map((c) => pool.decode(c, {}, new ArrayBuffer(1)));
    await tick();
    expect(started.map((s) => s.compression)).toEqual([1, 2]);
    expect(spawned).toBe(2);
    started[0]!.release();
    await tick();
    expect(started.map((s) => s.compression)).toEqual([1, 2, 3]);
    for (const s of started) s.release();
    await tick();
    for (const s of started) s.release();
    await tick();
    for (const s of started) s.release();
    await Promise.all(reads);
    expect(started.map((s) => s.compression)).toEqual([1, 2, 3, 4, 5]);
    expect(pool.pending()).toBe(0);
  });

  it('drops a tile that is cancelled while it waits, without decoding it', async () => {
    const { backend, started } = gatedBackend();
    const pool = createTiffDecodePool({ size: 1, spawn: () => backend });
    const first = pool.decode(1, {}, new ArrayBuffer(1));
    const cancel = new AbortController();
    const second = pool.decode(2, {}, new ArrayBuffer(1), cancel.signal);
    const third = pool.decode(3, {}, new ArrayBuffer(1));
    await tick();
    cancel.abort();
    await expect(second).rejects.toSatisfy(isAbortError);
    started[0]!.release();
    await first;
    await tick();
    started[1]!.release();
    await third;
    // Tile 2 never reached a worker.
    expect(started.map((s) => s.compression)).toEqual([1, 3]);
  });

  it('settles a cancelled tile at once while its worker finishes', async () => {
    const { backend, started } = gatedBackend();
    const pool = createTiffDecodePool({ size: 1, spawn: () => backend });
    const cancel = new AbortController();
    const read = pool.decode(1, {}, new ArrayBuffer(1), cancel.signal);
    const next = pool.decode(2, {}, new ArrayBuffer(1));
    await tick();
    cancel.abort();
    await expect(read).rejects.toSatisfy(isAbortError);
    // The worker is still busy with tile 1: tile 2 waits for it.
    expect(started.map((s) => s.compression)).toEqual([1]);
    started[0]!.release();
    await tick();
    started[1]!.release();
    await next;
    await tick();
    expect(pool.pending()).toBe(0);
  });

  it('a slide read whose signal is aborted rejects and decodes nothing more', async () => {
    const bytes = await exampleSlide();
    const log = { calls: 0 };
    const pool = createTiffDecodePool({ size: 2, spawn: () => inProcessBackend(log) });
    const loader = await createOmeTiffTileLoader(bytes, 'example.svs', { decodePool: pool });
    const before = log.calls;
    const cancel = new AbortController();
    cancel.abort();
    await expect(loader.readRegion(0, 0, 512, 512, 512, 512, { signal: cancel.signal })).rejects.toSatisfy(
      isAbortError
    );
    expect(log.calls).toBe(before);
  }, 60_000);
});

// The review's real Aperio AT2 slide (Zenodo 14225659, CC BY 4.0) and three
// of its tiles decoded with libjpeg-turbo (tifffile + imagecodecs) during that
// review. The script that wrote them is not in this repository: each file is
// one 240 x 240 tile as raw RGB bytes, named ref_p<page>_<x>_<y>.rgb for the
// page and the level's pixel position, as `cases` below lists them. Put
// 340DD_HE.svs, and the reference tiles in a "ref" folder next to it, in
// E2E_WSI_DIR to run.
describe('real Aperio AT2 slide against the libjpeg-turbo reference', () => {
  const dir = process.env.E2E_WSI_DIR ?? '';
  const svs = join(dir, '340DD_HE.svs');
  const ref = (name: string) => join(dir, 'ref', name);
  const run = !!dir && existsSync(svs) && existsSync(ref('ref_p0_83760_11520.rgb'));

  it.skipIf(!run)('decoded tiles: pool equals the calling thread, and both match the reference', async () => {
    const bytes = new Uint8Array(readFileSync(svs));
    const pool = createTiffDecodePool({ size: 3, spawn: () => inProcessBackend({ calls: 0 }) });
    const tiff = await fromArrayBuffer(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
    // Level 0 through the slide's tile loader, as the viewer reads it.
    const pooled = await createOmeTiffTileLoader(bytes, '340DD_HE.svs', { decodePool: pool });
    const direct = await createOmeTiffTileLoader(bytes, '340DD_HE.svs', { decodePool: null });
    const level0 = await pooled.readRegion(83760, 11520, 240, 240, 240, 240);
    expect(Buffer.from(level0.rgba).equals(Buffer.from((await direct.readRegion(83760, 11520, 240, 240, 240, 240)).rgba))).toBe(true);
    // Pages 2 and 3 (pyramid levels 1 and 2; their downsamples are not whole
    // numbers, so the loader would resample): one tile each, read the way
    // the loader reads a level.
    const tile = async (page: number, x: number, y: number, withPool: boolean) => {
      const image = await tiff.getImage(page);
      const raster = await image.readRasters({
        window: [x, y, x + 240, y + 240],
        interleave: true,
        ...(withPool ? { pool: pool.forRead() as unknown as Pool } : {}),
      });
      const rgba = new Uint8Array(240 * 240 * 4);
      for (let i = 0, o = 0; o < rgba.length; i += 3, o += 4) {
        rgba.set([raster[i] as number, raster[i + 1] as number, raster[i + 2] as number, 255], o);
      }
      return rgba;
    };
    const cases: Array<[string, Uint8Array, Uint8Array]> = [
      ['ref_p0_83760_11520.rgb', new Uint8Array(level0.rgba), new Uint8Array(level0.rgba)],
      ['ref_p2_20880_2880.rgb', await tile(2, 20880, 2880, true), await tile(2, 20880, 2880, false)],
      ['ref_p3_5280_720.rgb', await tile(3, 5280, 720, true), await tile(3, 5280, 720, false)],
    ];
    for (const [file, a, b] of cases) {
      expect(Buffer.from(a).equals(Buffer.from(b)), file).toBe(true);
      const expected = readFileSync(ref(file));
      let max = 0;
      let sum = 0;
      for (let i = 0, j = 0; i < expected.length; i += 3, j += 4) {
        for (let c = 0; c < 3; c++) {
          const d = Math.abs(a[j + c]! - expected[i + c]!);
          max = Math.max(max, d);
          sum += d;
        }
      }
      // geotiff's JPEG decoder and libjpeg-turbo round the inverse DCT and
      // chroma upsampling differently: a few levels at most, never a shift.
      process.stderr.write(`${file}: max |diff| ${max}, mean ${(sum / expected.length).toFixed(3)}\n`);
      expect(max, file).toBeLessThanOrEqual(REF_MAX_DIFF);
      expect(sum / expected.length, file).toBeLessThanOrEqual(REF_MEAN_DIFF);
    }
  }, 120_000);
});

/** geotiff's decoder against libjpeg-turbo on these three tiles, measured
 *  before decoding moved to workers: at most 1 level, mean 0.03 to 0.07. */
const REF_MAX_DIFF = 1;
const REF_MEAN_DIFF = 0.1;
