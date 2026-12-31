/**
 * A5: OME-Zarr opened from a local folder. The two images in
 * tests/fixtures/pathology/ome-zarr/ were written by ome-zarr-py, the
 * OME-NGFF reference writer (scripts/build_ome_zarr_fixture.py), from the
 * example H&E section (CPTAC-COAD, CC BY 4.0): NGFF 0.4 on Zarr v2 with Blosc
 * chunks and NGFF 0.5 on Zarr v3 with Zstandard chunks, three levels each.
 * expected.json holds the SHA-256 of each level as zarr-python reads it, so
 * every level must come back exactly.
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { slideFromFiles, type SlideInputFile } from '../src/lib/pathology/slide-files';
import { openSlide } from '../src/lib/pathology/tilesources/index';

const DIR = 'tests/fixtures/pathology/ome-zarr';
const expected = JSON.parse(readFileSync(`${DIR}/expected.json`, 'utf8')) as Record<string, Record<string, { shape: number[]; sha256: string }>>;

/** The files of a folder as a folder pick gives them: paths from the folder chosen. */
function pick(folder: string, from = DIR): SlideInputFile[] {
  const out: SlideInputFile[] = [];
  const walk = (d: string) => {
    for (const n of readdirSync(d)) {
      const p = join(d, n);
      if (statSync(p).isDirectory()) walk(p);
      else out.push({ name: n, bytes: new Uint8Array(readFileSync(p)), hint: p, relativePath: relative(from, p) });
    }
  };
  walk(join(DIR, folder));
  return out;
}

/** RGBA of a read as zarr stores it (c, y, x planes), for the SHA-256. */
function planes(rgba: Uint8ClampedArray, w: number, h: number): Uint8Array {
  const out = new Uint8Array(3 * w * h);
  for (let i = 0; i < w * h; i++) for (let c = 0; c < 3; c++) out[c * w * h + i] = rgba[i * 4 + c]!;
  return out;
}
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

describe.each(['v04', 'v05'])('OME-Zarr %s', (name) => {
  it('is found in a folder pick, opens with its levels and resolution, and reads every level exactly', async () => {
    const slide = slideFromFiles(pick(`${name}.zarr`))!;
    expect([slide.name, slide.format]).toEqual([`${name}.zarr`, 'ome-zarr']);
    const loader = await openSlide({ bytes: slide.bytes, filename: slide.name, files: slide.files! });
    expect([loader.meta.width, loader.meta.height, loader.meta.levels]).toEqual([256, 192, 3]);
    expect(loader.meta.downsamples).toEqual([1, 2, 4]);
    expect([loader.meta.mppX, loader.meta.mppY]).toEqual([4.0016, 4.0016]);
    // Three 8-bit channels are one colour image.
    expect(loader.meta.channels).toBeUndefined();
    const levels = Object.values(expected[name]!);
    for (const [k, w, h] of [[0, 256, 192], [1, 128, 96], [2, 64, 48]] as const) {
      const t = await loader.readRegion(0, 0, 256, 192, w, h);
      expect(sha(planes(t.rgba, w, h))).toBe(levels[k]!.sha256);
    }
  });
});

describe('OME-Zarr folders', () => {
  it('is found when the folder chosen holds the .zarr folder', () => {
    const files = pick('v04.zarr', 'tests/fixtures/pathology');
    const slide = slideFromFiles(files)!;
    expect(slide.format).toBe('ome-zarr');
    expect(slide.hint).toBe('ome-zarr/v04.zarr');
  });

  it('asks for the folder when only a .zarr name comes', async () => {
    await expect(openSlide({ bytes: new Uint8Array([123, 125]), filename: 'x.zarr' })).rejects.toThrow(/needs its whole folder/);
  });
});
