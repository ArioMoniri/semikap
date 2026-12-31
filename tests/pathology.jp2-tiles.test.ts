/**
 * Stand-alone JPEG 2000 images over the whole-decode limit (64 megapixels)
 * are decoded by their codestream tiles. Checked on a real tiled JPEG 2000
 * image of the app's example tissue (CPTAC-COAD, CC BY 4.0), 2500 × 1000 px
 * in 512 × 512 tiles encoded by OpenJPEG's opj_compress
 * (tests/fixtures/pathology/jp2, scripts/build_jp2_tiled_fixture.py), with
 * the limit lowered so this small image takes the tiled path: every read,
 * at every level, must give exactly the pixels a whole decode gives.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createJp2TileLoader } from '../src/lib/pathology/tilesources/jp2-image';
import { decodeJp2k, readJp2 } from '../src/lib/pathology/tilesources/jp2k';
import { indexJ2kTiles, tileCodestream, tileRect } from '../src/lib/pathology/tilesources/jp2-tiles';

const DIR = 'tests/fixtures/pathology/jp2';
const record = JSON.parse(readFileSync(`${DIR}/jp2.json`, 'utf8')) as {
  file: string;
  bytes: number;
  sha256: string;
  size: [number, number];
  tile: [number, number];
};
const bytes = new Uint8Array(readFileSync(`${DIR}/${record.file}`));
const cs = readJp2(bytes).codestream;

describe('the fixture', () => {
  it('is the file jp2.json describes', () => {
    expect(bytes.length).toBe(record.bytes);
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(record.sha256);
  });
});

describe('codestream tiles', () => {
  it('are indexed from the SIZ marker and the tile-part headers', () => {
    const t = indexJ2kTiles(cs);
    expect([t.x1 - t.x0, t.y1 - t.y0]).toEqual(record.size);
    expect([t.tileWidth, t.tileHeight]).toEqual(record.tile);
    expect([t.columns, t.rows]).toEqual([5, 2]);
    expect([...t.parts.keys()].sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });

  it('each decode alone to exactly the pixels of a whole decode, at full and reduced resolution', async () => {
    const t = indexJ2kTiles(cs);
    for (const reduce of [0, 2]) {
      const whole = await decodeJp2k(cs, { reduce });
      for (const i of [0, 4, 6, 9]) {
        const r = tileRect(t, i, reduce);
        const tile = await decodeJp2k(tileCodestream(cs, t, i), { reduce });
        expect([tile.width, tile.height], `tile ${i} at 1/${2 ** reduce}`).toEqual([r.w, r.h]);
        for (let y = 0; y < r.h; y++) {
          const a = tile.data.subarray(y * r.w * 3, (y + 1) * r.w * 3);
          const o = ((r.y + y) * whole.width + r.x) * 3;
          const b = whole.data.subarray(o, o + r.w * 3);
          if (!Buffer.from(a).equals(Buffer.from(b))) throw new Error(`tile ${i} at 1/${2 ** reduce}, row ${y}`);
        }
      }
    }
  });
});

describe('the slide view', () => {
  it('over the limit, reads by tiles exactly what the whole decode reads, at every level', async () => {
    const whole = await createJp2TileLoader(bytes, 'colon.jp2');
    const tiled = await createJp2TileLoader(bytes, 'colon.jp2', { maxWholePixels: 1_000_000 });
    expect(tiled.meta).toEqual(whole.meta);
    expect(tiled.meta.width).toBe(2500);
    const reads: [number, number, number, number, number, number][] = [
      [400, 300, 300, 400, 300, 400], // across four tiles at full resolution
      [2300, 800, 200, 200, 200, 200], // the partial bottom right tile
      [0, 0, 2500, 1000, 625, 250], // the whole image at a quarter
      [1000, 0, 1024, 1000, 256, 250],
    ];
    for (const r of reads) {
      const a = await tiled.readRegion(...r);
      const b = await whole.readRegion(...r);
      expect(Buffer.from(a.rgba).equals(Buffer.from(b.rgba)), `read ${r.join(', ')}`).toBe(true);
    }
  });

  it('refuses, with the reason, an image over the limit in one tile or in tiles over it', async () => {
    const t = indexJ2kTiles(cs);
    // One real tile of the image, a codestream of its own (512 × 512 in a single tile).
    const single = tileCodestream(cs, t, 0);
    const one = (await createJp2TileLoader(single, 'one.j2k', { maxWholePixels: 100_000 }).catch((e: Error) => e)) as Error;
    expect(one.message).toMatch(/one\.j2k is 512 × 512 pixels in a single tile\. TAMIAS decodes stand-alone JPEG 2000 images over 0\.1 megapixels tile by tile/);
    expect(one.message).toMatch(/vips tiffsave/);
    const big = (await createJp2TileLoader(bytes, 'big.jp2', { maxWholePixels: 200_000 }).catch((e: Error) => e)) as Error;
    expect(big.message).toMatch(/big\.jp2 is 2500 × 1000 pixels in tiles of 512 × 512\..*with tiles of up to 0\.2 megapixels/);
  });
});
