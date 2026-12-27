/**
 * Issue #262, parts 1 and 2: a scan resolution the file only pretends to
 * have, and label or macro images taken for pyramid levels.
 *
 * Every slide here is a TIFF made from the real example H&E section
 * (examples/pathology/colon_he_cptac_coad.jpg, CPTAC-COAD, IDC, CC BY 4.0,
 * 2560 x 1024 px at 4 µm/px): the same pixels written with other resolution
 * tags, as a pyramid, and with a "macro" image that is the section shrunk.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { GeoTIFFImage } from 'geotiff';
import { buildPyramidalOmeTiff, type AssociatedImage, type OmeTiffOptions } from '../e2e/fixtures/ome-tiff';
import { realSlide, type RealSlide } from '../e2e/fixtures/real-slide';
import { createOmeTiffTileLoader } from '../src/lib/pathology/tilesources/ome-tiff';

let real: RealSlide;
beforeAll(async () => {
  real = await realSlide();
});

/** The real section as a 3-level pyramid (factor 2), with the given extras. */
function realTiff(opts: Partial<OmeTiffOptions> = {}): Uint8Array {
  return buildPyramidalOmeTiff({
    width: real.width,
    height: real.height,
    levels: 3,
    factor: 2,
    tileSize: 256,
    layout: 'ifd-chain',
    mpp: null,
    pixel: real.pixel,
    ...opts,
  });
}

const PYRAMID = [
  [2560, 1024],
  [1280, 512],
  [640, 256],
];

describe('scan resolution read from a TIFF (#262)', () => {
  it('the section is the real example', () => {
    expect([real.width, real.height]).toEqual([2560, 1024]);
  });

  it('keeps a plausible resolution: 2500 px/cm is 4 µm/px', async () => {
    const loader = await createOmeTiffTileLoader(realTiff({ resolution: { x: 2500, y: 2500, unit: 3 } }), 'slide.tif');
    expect(loader.meta.mppX).toBeCloseTo(4);
    expect(loader.meta.mppY).toBeCloseTo(4);
    expect(loader.meta.mppIgnored).toBeUndefined();
  });

  it('ignores 72 dpi, the value image programs write by default', async () => {
    const loader = await createOmeTiffTileLoader(realTiff({ resolution: { x: 72, y: 72, unit: 2 } }), 'slide.tif');
    expect(loader.meta.mppX).toBeNull();
    expect(loader.meta.mppY).toBeNull();
    expect(loader.meta.mppIgnored?.reason).toBe('default-dpi');
    expect(loader.meta.mppIgnored?.x).toBeCloseTo(352.78, 1);
  });

  it('ignores 96 dpi too', async () => {
    const loader = await createOmeTiffTileLoader(realTiff({ resolution: { x: 96, y: 96, unit: 2 } }), 'slide.tif');
    expect(loader.meta.mppX).toBeNull();
    expect(loader.meta.mppIgnored?.reason).toBe('default-dpi');
  });

  it('ignores 10 px/cm (1000 µm/px), outside any scanner range', async () => {
    const loader = await createOmeTiffTileLoader(realTiff({ resolution: { x: 10, y: 10, unit: 3 } }), 'slide.tif');
    expect(loader.meta.mppX).toBeNull();
    expect(loader.meta.mppIgnored?.reason).toBe('out-of-range');
    expect(loader.meta.mppIgnored?.x).toBeCloseTo(1000);
  });

  it('ignores a resolution with no ResolutionUnit tag', async () => {
    // 6350 px/inch would be 4 µm/px, but without the unit tag nothing says it is per inch.
    const loader = await createOmeTiffTileLoader(realTiff({ resolution: { x: 6350, y: 6350, unit: null } }), 'slide.tif');
    expect(loader.meta.mppX).toBeNull();
    expect(loader.meta.mppIgnored?.reason).toBe('no-unit');
  });

  it('ignores ResolutionUnit 1 (no absolute unit)', async () => {
    const loader = await createOmeTiffTileLoader(realTiff({ resolution: { x: 2500, y: 2500, unit: 1 } }), 'slide.tif');
    expect(loader.meta.mppX).toBeNull();
    expect(loader.meta.mppIgnored?.reason).toBe('no-unit');
  });

  it('ignores an OME-XML pixel size outside 0.05 to 20 µm/px', async () => {
    const loader = await createOmeTiffTileLoader(realTiff({ mpp: 350 }), 'slide.ome.tif');
    expect(loader.meta.mppX).toBeNull();
    expect(loader.meta.mppIgnored).toMatchObject({ reason: 'out-of-range', x: 350, y: 350 });
  });
});

/** The whole section shrunk to `w` x `h`: a macro or label image made from real pixels. */
const shrunk = (w: number, h: number, extra: Partial<AssociatedImage> = {}): AssociatedImage => ({
  width: w,
  height: h,
  pixel: real.shrunk(w, h),
  ...extra,
});

const APERIO_BASE = 'Aperio Image Library v12.0.15\r\n2560x1024 [0,0 2560x1024] (256x256) JPEG Q=70|AppMag = 2.5|MPP = 4';

describe('label and macro images are never pyramid levels (#262)', () => {
  it('drops a macro with another aspect ratio', async () => {
    const loader = await createOmeTiffTileLoader(realTiff({ associated: [shrunk(600, 400)] }), 'slide.tif');
    expect(loader.meta.levelDims).toEqual(PYRAMID);
  });

  it('drops an untagged macro with the same aspect ratio whose size is no downsample of the base', async () => {
    // 2560 / 125 = 20.48: no whole-number downsample of the base is 125 x 50 px.
    const loader = await createOmeTiffTileLoader(realTiff({ associated: [shrunk(125, 50)] }), 'slide.tif');
    expect(loader.meta.levelDims).toEqual(PYRAMID);
    expect(loader.meta.levels).toBe(3);
  });

  it('drops an Aperio macro that is tagged as one, even when its size is a downsample', async () => {
    // 160 x 64 is exactly the base / 16: only the tag says it is not a level.
    const bytes = realTiff({
      description: APERIO_BASE,
      levelSubfileType: 0,
      associated: [shrunk(160, 64, { description: 'Aperio Image Library v12.0.15\r\nmacro 160x64', newSubfileType: 9 })],
    });
    const loader = await createOmeTiffTileLoader(bytes, 'slide.svs');
    expect(loader.meta.levelDims).toEqual(PYRAMID);
  });

  it('drops an Aperio label tagged by its description alone', async () => {
    const bytes = realTiff({
      description: APERIO_BASE,
      levelSubfileType: 0,
      associated: [shrunk(160, 64, { description: 'Aperio Image Library v12.0.15\r\nlabel 160x64', newSubfileType: 0 })],
    });
    const loader = await createOmeTiffTileLoader(bytes, 'slide.svs');
    expect(loader.meta.levelDims).toEqual(PYRAMID);
  });

  it('drops an Aperio label tagged by NewSubfileType alone', async () => {
    const bytes = realTiff({
      description: APERIO_BASE,
      levelSubfileType: 0,
      associated: [shrunk(160, 64, { newSubfileType: 1 })],
    });
    const loader = await createOmeTiffTileLoader(bytes, 'slide.svs');
    expect(loader.meta.levelDims).toEqual(PYRAMID);
    expect(loader.meta.mppX).toBeCloseTo(4);
  });

  it('drops an NDPI macro (SourceLens -1) and map (-2)', async () => {
    const bytes = realTiff({
      resolution: { x: 2500, y: 2500, unit: 3 },
      associated: [shrunk(160, 64, { sourceLens: -1 }), shrunk(80, 32, { sourceLens: -2 })],
    });
    const loader = await createOmeTiffTileLoader(bytes, 'slide.ndpi');
    expect(loader.meta.levelDims).toEqual(PYRAMID);
  });

  it('keeps NDPI pyramid pages, whose SourceLens is the objective', async () => {
    const bytes = realTiff({ resolution: { x: 2500, y: 2500, unit: 3 }, associated: [shrunk(320, 128, { sourceLens: 20 })] });
    const loader = await createOmeTiffTileLoader(bytes, 'slide.ndpi');
    expect(loader.meta.levelDims).toEqual([...PYRAMID, [320, 128]]);
  });

  it('drops another OME series stored after a SubIFD pyramid', async () => {
    const bytes = realTiff({ layout: 'subifds', mpp: 4, associated: [shrunk(160, 64)] });
    const loader = await createOmeTiffTileLoader(bytes, 'slide.ome.tif');
    expect(loader.meta.levelDims).toEqual(PYRAMID);
  });

  it('never reads the macro, even for the most zoomed-out view', async () => {
    const loader = await createOmeTiffTileLoader(realTiff({ associated: [shrunk(125, 50)] }), 'slide.tif');
    const read = vi.spyOn(GeoTIFFImage.prototype, 'readRasters');
    try {
      // The whole slide drawn 125 px wide: the macro's own size.
      await loader.readRegion(0, 0, 2560, 1024, 125, 50).catch(() => undefined); // Node has no canvas to resample
      const widths = read.mock.contexts.map((img) => (img as GeoTIFFImage).getWidth());
      expect(widths.length).toBeGreaterThan(0);
      expect(widths).not.toContain(125);
      expect(widths).toEqual([640]);
    } finally {
      read.mockRestore();
    }
  });
});
