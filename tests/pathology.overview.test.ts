/**
 * A2: the slide overview panel (thumbnail geometry, properties) and the label
 * and macro images, which readers list by their tags and decode only when
 * asked.
 *
 * Pixels are real: the example H&E section (examples/pathology/
 * colon_he_cptac_coad.jpg, CPTAC-COAD, CC BY 4.0) inside an SVS built here,
 * whose label and macro are other places of the same section; and, when the
 * public bucket is reachable, the label, overview and thumbnail of a real IDC
 * DICOM whole-slide series (CPTAC-COAD, CC BY 4.0), downloaded at test time
 * to the system temp folder, never committed. Nothing from the label is
 * printed.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as dcmjsNs from 'dcmjs';
import { beforeAll, describe, expect, it } from 'vitest';
import { buildPyramidalOmeTiff } from '../e2e/fixtures/ome-tiff';
import { realSlide, type RealSlide } from '../e2e/fixtures/real-slide';
import { associatedList, fromThumbnail, slideProperties, thumbnailSize, toThumbnail } from '../src/lib/pathology/overview';
import { createDicomWsiTileLoader } from '../src/lib/pathology/tilesources/dicom-wsi';
import { openSlide } from '../src/lib/pathology/tilesources/index';

const dcmjs = ((dcmjsNs as unknown as { default?: typeof dcmjsNs }).default ?? dcmjsNs) as typeof dcmjsNs;

let real: RealSlide;
beforeAll(async () => {
  real = await realSlide();
});
const at = (dx: number, dy: number) => (x: number, y: number) => real.pixel(x + dx, y + dy);

describe('thumbnail geometry', () => {
  const meta = { width: 2560, height: 1024 };
  it('keeps the aspect ratio within the longest side', () => {
    expect(thumbnailSize(meta, 240)).toEqual({ width: 240, height: 96 });
    expect(thumbnailSize({ width: 1000, height: 4000 }, 240)).toEqual({ width: 60, height: 240 });
  });
  it('maps the view to the thumbnail and a click back to level 0', () => {
    expect(toThumbnail({ x: 1280, y: 512, width: 640, height: 256 }, meta, 240, 96)).toEqual({ x: 120, y: 48, width: 60, height: 24 });
    expect(fromThumbnail(120, 48, meta, 240, 96)).toEqual({ x: 1280, y: 512 });
    expect(fromThumbnail(-5, 500, meta, 240, 96)).toEqual({ x: 0, y: 1024 });
  });
});

describe('properties', () => {
  it('lists size, resolution, area, levels and the associated images', () => {
    const rows = slideProperties(
      {
        width: 2560,
        height: 1024,
        mppX: 4,
        mppY: 4,
        levels: 2,
        downsamples: [1, 2],
        levelDims: [
          [2560, 1024],
          [1280, 512],
        ],
        sourceName: 'x',
        vendor: 'Aperio',
      },
      { x: 4, y: 4, source: 'file' },
      ['label', 'macro']
    );
    const get = (k: string) => rows.find((r) => r[0] === k)?.[1];
    expect(get('Size')).toBe('2,560 × 1,024 px');
    expect(get('Area')).toBe('10.24 × 4.10 mm');
    expect(get('Level 1')).toBe('1,280 × 512 px, ×2.00');
    expect(get('Format')).toBe('Aperio');
    expect(get('Label and macro images')).toBe('label and macro in the file');
    expect(associatedList(['label', 'overview', 'thumbnail'])).toBe('label, overview and thumbnail');
  });
});

describe('TIFF label and macro images', () => {
  /** An Aperio-style SVS: two levels of the section, then its label and macro. */
  const svs = () =>
    buildPyramidalOmeTiff({
      width: 512,
      height: 256,
      levels: 2,
      factor: 4,
      tileSize: 128,
      mpp: null,
      layout: 'ifd-chain',
      levelSubfileType: 0,
      description: 'Aperio Image Library v12.0.15 \n512x256 [0,0 512x256] (128x128) |AppMag = 20|MPP = 0.5',
      pixel: at(1200, 300),
      associated: [
        { width: 96, height: 80, description: 'Aperio Image Library v12.0.15\nlabel 96x80', newSubfileType: 1, pixel: at(100, 100) },
        { width: 200, height: 80, description: 'Aperio Image Library v12.0.15\nmacro 200x80', newSubfileType: 9, pixel: at(1800, 600) },
      ],
    });

  it('lists them, keeps them out of the pyramid and decodes them on request', async () => {
    const loader = await openSlide({ bytes: svs(), filename: 'case.svs' });
    expect(loader.meta.levels).toBe(2);
    expect(loader.associated?.kinds).toEqual(['label', 'macro']);
    const label = await loader.associated!.read('label', 480);
    expect([label.width, label.height]).toEqual([96, 80]);
    let diff = 0;
    for (let y = 0; y < 80; y++) for (let x = 0; x < 96; x++) {
      const p = real.pixel(100 + x, 100 + y);
      for (let c = 0; c < 3; c++) diff += Math.abs(label.rgba[(y * 96 + x) * 4 + c]! - p[c]!);
    }
    expect(diff).toBe(0);
    const macro = await loader.associated!.read('macro', 100);
    expect([macro.width, macro.height]).toEqual([100, 40]);
  });

  it('finds the NDPI macro by its SourceLens of -1', async () => {
    const bytes = buildPyramidalOmeTiff({
      width: 256,
      height: 128,
      levels: 1,
      tileSize: 128,
      mpp: null,
      layout: 'ifd-chain',
      pixel: at(1200, 300),
      associated: [{ width: 120, height: 60, sourceLens: -1, pixel: at(1800, 600) }],
    });
    const loader = await openSlide({ bytes, filename: 'scan.ndpi' });
    expect(loader.associated?.kinds).toEqual(['macro']);
  });

  it('gives a slide without them none', async () => {
    const bytes = buildPyramidalOmeTiff({ width: 128, height: 64, levels: 1, tileSize: 64, pixel: at(1200, 300) });
    expect((await openSlide({ bytes, filename: 'plain.ome.tif' })).associated).toBeUndefined();
  });
});

describe('DICOM label, overview and thumbnail of a real IDC series', () => {
  // CPTAC-COAD series d77f85fb-b172-4077-90d2-1c48b07c53a8 (tests/fixtures/pathology/dicom-wsi/SOURCES.json).
  const SERIES = 'd77f85fb-b172-4077-90d2-1c48b07c53a8';
  const FILES = {
    level: 'c7b53ed9-3dd3-4e10-886e-9784ded4f017.dcm', // VOLUME 2880 x 1545, JPEG 2000
    label: '77b8c148-ae52-4b81-8edc-52bdc3205ffd.dcm', // LABEL 376 x 449, native RGB
    overview: '3e45c3de-5276-4764-88f6-29abb561fbf8.dcm', // OVERVIEW 1280 x 431, native RGB
  };
  const cache = join(tmpdir(), 'tamias-test-idc', SERIES);
  const files: Record<string, Uint8Array> = {};
  let reachable = true;
  beforeAll(async () => {
    mkdirSync(cache, { recursive: true });
    for (const [k, f] of Object.entries(FILES)) {
      const path = join(cache, f);
      if (!existsSync(path)) {
        try {
          const r = await fetch(`https://idc-open-data.s3.amazonaws.com/${SERIES}/${f}`);
          if (!r.ok) throw new Error(String(r.status));
          writeFileSync(path, new Uint8Array(await r.arrayBuffer()));
        } catch {
          reachable = false;
          return;
        }
      }
      files[k] = new Uint8Array(readFileSync(path));
    }
  }, 120_000);

  it('lists them by ImageType without decoding, and decodes the label on request', async (ctx) => {
    if (!reachable) ctx.skip();
    const loader = await createDicomWsiTileLoader(files.level!, FILES.level, [
      { path: `s/${FILES.label}`, bytes: files.label! },
      { path: `s/${FILES.overview}`, bytes: files.overview! },
    ], { decodePool: null });
    expect(loader.meta.width).toBe(2880);
    expect(loader.associated?.kinds.sort()).toEqual(['label', 'overview']);
    const label = await loader.associated!.read('label', 1000);
    expect([label.width, label.height]).toEqual([376, 449]);
    // Native RGB, read here with dcmjs: the decoded label is its pixels as stored.
    const b = files.label!;
    const dict = dcmjs.data.DicomMessage.readFile(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer).dict;
    const raw = new Uint8Array((dict['7FE00010']!.Value as ArrayBuffer[])[0]!);
    expect(raw.length).toBe(376 * 449 * 3);
    let diff = 0;
    for (let i = 0; i < 376 * 449; i++) for (let c = 0; c < 3; c++) diff += Math.abs(label.rgba[i * 4 + c]! - raw[i * 3 + c]!);
    expect(diff).toBe(0);
    const overview = await loader.associated!.read('overview', 320);
    expect([overview.width, overview.height]).toEqual([320, 108]);
  });

  it('opens the slide even when the label has no readable pixels: they are not touched until asked', async (ctx) => {
    if (!reachable) ctx.skip();
    // Cut inside the pixel data: the header reads, the pixels do not.
    const cut = files.label!.slice(0, files.label!.length - 376 * 449 * 3);
    const loader = await createDicomWsiTileLoader(files.level!, FILES.level, [{ path: `s/${FILES.label}`, bytes: cut }], { decodePool: null });
    expect(loader.associated?.kinds).toEqual(['label']);
    await loader.readRegion(0, 0, 512, 512, 128, 128);
    await expect(loader.associated!.read('label', 480)).rejects.toThrow();
  });
});
