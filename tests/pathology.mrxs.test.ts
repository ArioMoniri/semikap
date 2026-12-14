import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { buildMrxs, type MrxsFiles } from '../e2e/fixtures/mrxs';
import { solidJpeg } from '../e2e/fixtures/raster';
import { slideFromFiles, type SlideInputFile } from '../src/lib/pathology/slide-files';
import { openSlide } from '../src/lib/pathology/tilesources/index';
import { parseIni } from '../src/lib/pathology/tilesources/mrxs';
import type { Bytes, PickedSlide } from '../src/types';

const fine = (x: number, y: number) => [(x * 5) % 256, (y * 7) % 256, ((x + y) * 3) % 256];

function input(path: string, bytes: Uint8Array): SlideInputFile {
  return { name: path.split('/').pop()!, bytes: bytes as Bytes, hint: path, relativePath: path };
}

/** The files as a drop of the .mrxs file together with its folder. */
function dropped(f: MrxsFiles, folder = 'CMU-1'): SlideInputFile[] {
  return [
    input(`${folder}.mrxs`, f.mrxs),
    input(`${folder}/Slidedat.ini`, f.slidedat),
    input(`${folder}/Index.dat`, f.index),
    input(`${folder}/Data0000.dat`, f.data),
  ];
}

async function open(slide: PickedSlide | null) {
  if (!slide) throw new Error('no slide');
  return openSlide({ bytes: slide.bytes, filename: slide.name, files: slide.files ?? [] });
}

const pixelAt = (rgba: Uint8ClampedArray, w: number, x: number, y: number) =>
  Array.from(rgba.subarray((y * w + x) * 4, (y * w + x) * 4 + 4));

describe('MRXS slides', () => {
  it('reads the zoom levels, resolution and tiles of a gridded slide', async () => {
    const files = buildMrxs({ imagesX: 4, imagesY: 3, imageW: 64, imageH: 48, levels: 3, mpp: 0.243, pixel: fine });
    const loader = await open(slideFromFiles(dropped(files)));
    expect(loader.meta).toMatchObject({ width: 256, height: 144, vendor: '3DHISTECH', levels: 3 });
    expect(loader.meta.levelDims).toEqual([
      [256, 144],
      [128, 72],
      [64, 36],
    ]);
    expect(loader.meta.downsamples).toEqual([1, 2, 4]);
    expect(loader.meta.mppX).toBeCloseTo(0.243);
    for (const ds of [1, 2, 4]) {
      const x0 = 32;
      const y0 = 16;
      const tile = await loader.readRegion(x0, y0, 32 * ds, 32 * ds, 32, 32);
      // Read across an image seam (x 64, y 48 at level 0).
      expect(pixelAt(tile.rgba, 32, 20, 10)).toEqual([...fine(x0 + 20 * ds, y0 + 10 * ds), 255]);
    }
  });

  it('leaves images missing from the index transparent', async () => {
    const files = buildMrxs({ imagesX: 3, imagesY: 2, imageW: 32, imageH: 32, pixel: fine, skip: [4] });
    const loader = await open(slideFromFiles(dropped(files)));
    const tile = await loader.readRegion(0, 0, 96, 64, 96, 64);
    expect(pixelAt(tile.rgba, 96, 40, 40)[3]).toBe(0); // image (1, 1)
    expect(pixelAt(tile.rgba, 96, 10, 40)).toEqual([...fine(10, 40), 255]);
  });

  it.each(['VIMSLIDE_POSITION_BUFFER', 'StitchingIntensityLayer'] as const)(
    'places camera photos where the %s record says',
    async (positionRecord) => {
      const files = buildMrxs({
        imagesX: 2,
        imagesY: 2,
        imageW: 64,
        imageH: 48,
        overlap: [4, 2],
        pixel: fine,
        positions: [
          [0, 0],
          [60, 1],
          [2, 46],
          [61, 47],
        ],
        positionRecord,
        deflate: (b) => deflateSync(b),
      });
      const loader = await open(slideFromFiles(dropped(files)));
      // 64 + 64 - 4 across, 48 + 48 - 2 down.
      expect([loader.meta.width, loader.meta.height]).toEqual([124, 94]);
      const tile = await loader.readRegion(0, 0, 124, 94, 124, 94);
      for (const [x, y] of [
        [100, 20],
        [10, 70],
        [110, 90],
        [62, 30],
      ] as const) {
        expect(pixelAt(tile.rgba, 124, x, y)).toEqual([...fine(x, y), 255]);
      }
    }
  );

  it('decodes JPEG tiles', async () => {
    const colour = (x: number, y: number) => [Math.floor(x / 64) * 80 + 20, Math.floor(y / 48) * 90 + 30, 128];
    const files = buildMrxs({
      imagesX: 2,
      imagesY: 2,
      imageW: 64,
      imageH: 48,
      pixel: colour,
      format: 'JPEG',
      encode: (w, h, pixel) => solidJpeg(w, h, pixel(0, 0) as [number, number, number]),
    });
    const loader = await open(slideFromFiles(dropped(files)));
    const tile = await loader.readRegion(0, 0, 128, 96, 128, 96);
    for (const [x, y] of [
      [10, 10],
      [100, 10],
      [10, 80],
      [100, 80],
    ] as const) {
      const got = pixelAt(tile.rgba, 128, x, y);
      colour(x, y).forEach((v, i) => expect(Math.abs(got[i]! - v)).toBeLessThanOrEqual(2));
    }
  });

  it('explains what is missing, naming MRXS', async () => {
    const files = buildMrxs({ imagesX: 2, imagesY: 1, imageW: 16, imageH: 16, pixel: fine });
    const noData = dropped(files).filter((f) => f.name !== 'Data0000.dat');
    await expect(open(slideFromFiles(noData))).rejects.toThrow(
      /MRXS slide CMU-1\.mrxs could not be opened: Data0000\.dat is missing/
    );
    const other = buildMrxs({ imagesX: 2, imagesY: 1, imageW: 16, imageH: 16, pixel: fine, slideId: 'another-slide' });
    const mixed = dropped(files).map((f) => (f.name === 'Index.dat' ? input(f.relativePath!, other.index) : f));
    await expect(open(slideFromFiles(mixed))).rejects.toThrow(/MRXS .*different slide/);
    // The .mrxs file alone.
    await expect(
      openSlide({ bytes: files.mrxs, filename: 'CMU-1.mrxs' })
    ).rejects.toThrow(/MRXS slide CMU-1\.mrxs is only the index file.*Open folder/s);
  });

  it('refuses tile formats it cannot read', async () => {
    const files = buildMrxs({ imagesX: 1, imagesY: 1, imageW: 16, imageH: 16, pixel: fine });
    const ini = new TextDecoder().decode(files.slidedat).replace('IMAGE_FORMAT = BMP24', 'IMAGE_FORMAT = JPEGXR');
    const slide = slideFromFiles(dropped({ ...files, slidedat: new TextEncoder().encode(ini) }));
    await expect(open(slide)).rejects.toThrow(/MRXS .*image format JPEGXR/);
  });
});

describe('choosing an MRXS slide from picked or dropped files', () => {
  const files = buildMrxs({ imagesX: 1, imagesY: 1, imageW: 8, imageH: 8, pixel: fine });

  it('takes the .mrxs file and its folder', () => {
    const slide = slideFromFiles(dropped(files))!;
    expect(slide.name).toBe('CMU-1.mrxs');
    expect(slide.format).toBe('mrxs');
    expect(new TextDecoder().decode(slide.bytes)).toContain('SLIDE_ID');
    expect(slide.files?.map((f) => f.path).sort()).toEqual(['CMU-1/Data0000.dat', 'CMU-1/Index.dat']);
  });

  it('takes the data folder alone, or the folder above it', () => {
    const alone = slideFromFiles(dropped(files).slice(1))!;
    expect(alone.name).toBe('CMU-1.mrxs');
    const parent = slideFromFiles([
      ...dropped(files).map((f) => input(`scans/${f.relativePath}`, f.bytes)),
      input('scans/notes.txt', new Uint8Array([1])),
    ])!;
    expect(parent.name).toBe('CMU-1.mrxs');
    expect(parent.files?.map((f) => f.path).sort()).toEqual(['scans/CMU-1/Data0000.dat', 'scans/CMU-1/Index.dat']);
  });

  it('refuses two slides at once, and passes single files through', () => {
    expect(() => slideFromFiles([...dropped(files, 'A'), ...dropped(files, 'B')])).toThrow(/2 MRXS slides/);
    const svs = slideFromFiles([input('notes.txt', new Uint8Array([1])), input('a.svs', new Uint8Array([2]))])!;
    expect(svs).toMatchObject({ name: 'a.svs', format: 'svs' });
    expect(svs.files).toBeUndefined();
    expect(slideFromFiles([])).toBeNull();
  });

  it('reads INI files with a byte order mark, comments and CRLF', () => {
    const ini = parseIni('﻿[GENERAL]\r\n; comment\r\nSLIDE_ID = abc\r\nKEY=a = b\r\n');
    expect(ini.get('GENERAL')?.get('SLIDE_ID')).toBe('abc');
    expect(ini.get('GENERAL')?.get('KEY')).toBe('a = b');
  });
});
