/**
 * #284: slides that hold more than the one image the viewer shows. The
 * channel list (fluorescence MRXS, CZI, OME-TIFF) and the focal-plane count
 * (CZI, OME-TIFF, NDPI) reach the slide metadata, the details say which one
 * is shown, and a model runs on such a slide only when its manifest names the
 * channel or plane it takes.
 *
 * Pixels are real: the example H&E section (examples/pathology/
 * colon_he_cptac_coad.jpg, CPTAC-COAD, CC BY 4.0) and the two-plane OME-TIFF
 * built from it by scripts/build_zstack_fixture.py. The channel and plane
 * structure around them is written as each format stores it.
 */
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { buildCzi, cziSamples, type CziSubblock } from '../e2e/fixtures/czi';
import { buildMrxs } from '../e2e/fixtures/mrxs';
import { buildPyramidalOmeTiff } from '../e2e/fixtures/ome-tiff';
import { realSlide, type RealSlide } from '../e2e/fixtures/real-slide';
import { parsePathologyManifest } from '../src/lib/pathology/manifest';
import { slideStackNotes, slideStackRefusal } from '../src/lib/pathology/slide-stack';
import { openSlide } from '../src/lib/pathology/tilesources/index';
import type { SlideMetadata } from '../src/types';

let real: RealSlide;
beforeAll(async () => {
  real = await realSlide();
});

/** The example at an offset: a different place of the same section. */
const at = (dx: number, dy: number) => (x: number, y: number) => real.pixel(x + dx, y + dy);

/** Mean absolute RGB difference between a read tile and the expected pixels. */
function meanDiff(rgba: Uint8ClampedArray, w: number, h: number, pixel: (x: number, y: number) => number[]) {
  let sum = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = pixel(x, y);
      for (let c = 0; c < 3; c++) sum += Math.abs(rgba[(y * w + x) * 4 + c]! - p[c]!);
    }
  }
  return sum / (w * h * 3);
}

describe('3DHISTECH MRXS fluorescence', () => {
  const filters = [
    { name: 'DAPI 02', color: [0, 0, 255] as [number, number, number], storingChannel: 0 },
    { name: 'FITC 38', color: [0, 255, 0] as [number, number, number], storingChannel: 1 },
    { name: 'TRITC 43', color: [255, 0, 0] as [number, number, number], storingChannel: 2 },
  ];
  const files = (more: Partial<Parameters<typeof buildMrxs>[0]> = {}) =>
    buildMrxs({ imagesX: 2, imagesY: 1, imageW: 32, imageH: 32, pixel: at(1400, 300), ...more });
  const open = async (f: ReturnType<typeof files>) =>
    openSlide({
      bytes: f.slidedat,
      filename: 'fluo.mrxs',
      files: [
        { path: 'fluo/Index.dat', bytes: f.index },
        { path: 'fluo/Data0000.dat', bytes: f.data },
      ],
    });

  it('lists the filters of a fluorescence slide, all three stored in one colour image', async () => {
    const loader = await open(files({ filters, slideType: 'SLIDE_TYPE_FLUORESCENCE' }));
    expect(loader.meta.channels).toEqual({ names: ['DAPI 02', 'FITC 38', 'TRITC 43'], shown: [0, 1, 2], colours: filters.map((f) => f.color) });
    expect(slideStackNotes(loader.meta)).toEqual([
      '3 channels (DAPI 02, FITC 38, TRITC 43) shown together in one colour image',
    ]);
  });

  it('says which filter is shown when the others are stored in filter levels of their own', async () => {
    const own = filters.map((f, i) => ({ ...f, storingChannel: 0, dataLevel: `FilterLevel_${i}` }));
    const loader = await open(files({ filters: own, slideType: 'SLIDE_TYPE_FLUORESCENCE' }));
    expect(loader.meta.channels).toEqual({ names: ['DAPI 02', 'FITC 38', 'TRITC 43'], shown: [0], colours: filters.map((f) => f.color) });
    expect(slideStackNotes(loader.meta)).toEqual(['Channel 1 of 3 (DAPI 02) shown']);
  });

  it('says nothing for a brightfield slide', async () => {
    const loader = await open(files({ filters: [{ name: 'Default', color: [255, 255, 255], storingChannel: 0 }] }));
    expect(loader.meta.channels).toBeUndefined();
    expect(slideStackNotes(loader.meta)).toEqual([]);
  });
});

describe('Zeiss CZI channels and focal planes', () => {
  const W = 64;
  const H = 48;
  /** One subblock of the example at (dx, dy), Bgr24 uncompressed. */
  const block = (dims: Record<string, number>, dx: number, dy: number): CziSubblock => ({
    x: 0,
    y: 0,
    w: W,
    h: H,
    pixelType: 3,
    compression: 0,
    dims,
    data: cziSamples(W, H, 3, at(dx, dy)),
  });

  it('reads the channel names and the number of focal planes, and shows C 0, Z 0', async () => {
    const subblocks: CziSubblock[] = [];
    for (let z = 0; z < 5; z++) {
      for (let c = 0; c < 3; c++) subblocks.push(block({ C: c, Z: z }, 1400 + c * 200, 300 + z * 100));
    }
    const loader = await openSlide({ bytes: buildCzi({ mpp: 0.22, subblocks, channels: ['DAPI', 'AF488', 'AF647'] }), filename: 'stack.czi' });
    expect(loader.meta.channels).toEqual({ names: ['DAPI', 'AF488', 'AF647'], shown: [0] });
    expect(loader.meta.focalPlanes).toEqual({ count: 5, shown: 0 });
    expect(slideStackNotes(loader.meta)).toEqual(['Channel 1 of 3 (DAPI) shown', 'Focal plane 1 of 5 shown']);
    // The pixels on screen are those of C 0, Z 0.
    const tile = await loader.readRegion(0, 0, W, H, W, H);
    expect(meanDiff(tile.rgba, W, H, at(1400, 300))).toBe(0);
  });

  it('names unnamed channels by number, and says nothing for one channel and one plane', async () => {
    const two = await openSlide({
      bytes: buildCzi({ subblocks: [block({ C: 0 }, 1400, 300), block({ C: 1 }, 1600, 300)] }),
      filename: 'two.czi',
    });
    expect(two.meta.channels).toEqual({ names: ['Channel 1', 'Channel 2'], shown: [0] });
    expect(two.meta.focalPlanes).toBeUndefined();
    const one = await openSlide({ bytes: buildCzi({ subblocks: [block({ C: 0, Z: 0 }, 1400, 300)] }), filename: 'one.czi' });
    expect(one.meta.channels).toBeUndefined();
    expect(one.meta.focalPlanes).toBeUndefined();
  });
});

describe('OME-TIFF channels and focal planes', () => {
  it('counts the focal planes of a real two-plane OME-TIFF and shows the first', async () => {
    // tifffile wrote it: one IFD per plane, SizeZ="2", one RGB channel.
    const bytes = new Uint8Array(readFileSync('tests/fixtures/pathology/zstack_2planes.ome.tif'));
    const loader = await openSlide({ bytes, filename: 'zstack_2planes.ome.tif' });
    expect([loader.meta.width, loader.meta.height, loader.meta.levels]).toEqual([128, 96, 1]);
    expect(loader.meta.mppX).toBeCloseTo(4.0016, 4);
    expect(loader.meta.focalPlanes).toEqual({ count: 2, shown: 0 });
    // One RGB channel is not a multi-channel slide.
    expect(loader.meta.channels).toBeUndefined();
    expect(slideStackNotes(loader.meta)).toEqual(['Focal plane 1 of 2 shown']);
    // Plane 1 is the example at (1400, 300), plane 2 the one at (1600, 500).
    const tile = await loader.readRegion(0, 0, 128, 96, 128, 96);
    expect(meanDiff(tile.rgba, 128, 96, at(1400, 300))).toBeLessThan(2);
    expect(meanDiff(tile.rgba, 128, 96, at(1600, 500))).toBeGreaterThan(20);
  });

  it('lists named channels stored as separate planes and shows the first', async () => {
    const xml =
      '<?xml version="1.0" encoding="UTF-8"?><OME xmlns="http://www.openmicroscopy.org/Schemas/OME/2016-06">' +
      '<Image ID="Image:0"><Pixels ID="Pixels:0" DimensionOrder="XYCZT" Type="uint16" SizeX="128" SizeY="96" ' +
      'SizeC="3" SizeZ="1" SizeT="1" PhysicalSizeX="0.5" PhysicalSizeY="0.5">' +
      '<Channel ID="Channel:0:0" Name="DAPI" SamplesPerPixel="1"/>' +
      '<Channel ID="Channel:0:1" Name="CD8" SamplesPerPixel="1"/>' +
      '<Channel ID="Channel:0:2" SamplesPerPixel="1"/>' +
      '</Pixels></Image></OME>';
    const bytes = buildPyramidalOmeTiff({
      width: 128,
      height: 96,
      levels: 1,
      tileSize: 64,
      photometric: 'gray16',
      gray16: (x, y) => real.pixel(x + 1400, y + 300)[0] * 100,
      description: xml,
    });
    const loader = await openSlide({ bytes, filename: 'multiplex.ome.tif' });
    expect(loader.meta.channels).toEqual({ names: ['DAPI', 'CD8', 'Channel 3'], shown: [0] });
    expect(loader.meta.focalPlanes).toBeUndefined();
    expect(slideStackNotes(loader.meta)).toEqual(['Channel 1 of 3 (DAPI) shown']);
  });
});

describe('Hamamatsu NDPI focal planes', () => {
  it('counts the planes by their Z offset and shows the one at the scan focus (offset 0)', async () => {
    // A z-stack NDPI keeps one full-size image per focal plane, each with
    // its ZOffsetFromSlideCenter (tag 65424, nm). The first in the file here is -2 µm.
    const plane = (zOffset: number, dx: number, dy: number) => ({
      width: 128,
      height: 96,
      sourceLens: 20,
      zOffset,
      newSubfileType: 0,
      pixel: (x: number, y: number) => real.pixel(x + dx, y + dy),
    });
    const bytes = buildPyramidalOmeTiff({
      width: 128,
      height: 96,
      levels: 1,
      tileSize: 64,
      mpp: null,
      layout: 'ifd-chain',
      zOffset: -2000,
      pixel: at(1400, 300),
      associated: [plane(0, 1600, 500), plane(2000, 1800, 300)],
    });
    const loader = await openSlide({ bytes, filename: 'stack.ndpi' });
    expect(loader.meta.focalPlanes).toEqual({ count: 3, shown: 1 });
    expect(slideStackNotes(loader.meta)).toEqual(['Focal plane 2 of 3 shown']);
    const tile = await loader.readRegion(0, 0, 128, 96, 128, 96);
    expect(meanDiff(tile.rgba, 128, 96, at(1600, 500))).toBe(0);
  });
});

describe('a model on a slide with several channels or planes', () => {
  const meta = (more: Partial<SlideMetadata>): Pick<SlideMetadata, 'channels' | 'focalPlanes'> => more;
  const dapi = meta({ channels: { names: ['DAPI 02', 'FITC 38', 'TRITC 43'], shown: [0] } });
  const packed = meta({ channels: { names: ['DAPI 02', 'FITC 38', 'TRITC 43'], shown: [0, 1, 2] } });
  const stack = meta({ focalPlanes: { count: 5, shown: 0 } });

  it('is refused when the manifest does not name the channel or plane', () => {
    expect(slideStackRefusal(dapi, {})).toMatch(/3 channels \(DAPI 02, FITC 38, TRITC 43\).*does not say which channel.*"inputChannel"/);
    expect(slideStackRefusal(stack, {})).toMatch(/5 focal planes.*does not say which focal plane.*"inputFocalPlane"/);
    expect(slideStackRefusal({}, {})).toBeNull();
  });

  it('runs when the manifest names the channel or plane shown', () => {
    expect(slideStackRefusal(dapi, { inputChannel: 'DAPI' })).toBeNull();
    expect(slideStackRefusal(dapi, { inputChannel: 'dapi 02' })).toBeNull();
    expect(slideStackRefusal(packed, { inputChannel: 'all' })).toBeNull();
    expect(slideStackRefusal(stack, { inputFocalPlane: 1 })).toBeNull();
    expect(slideStackRefusal(stack, { inputFocalPlane: 'any' })).toBeNull();
  });

  it('is refused when the manifest names another channel or plane', () => {
    expect(slideStackRefusal(dapi, { inputChannel: 'FITC' })).toMatch(/takes channel "FITC", but only channel 1 \(DAPI 02\) is shown\. Show that channel alone under Channels/);
    expect(slideStackRefusal(dapi, { inputChannel: 'DA' })).not.toBeNull();
    expect(slideStackRefusal(packed, { inputChannel: 'DAPI' })).toMatch(/shown together/);
    expect(slideStackRefusal(dapi, { inputChannel: 'all' })).toMatch(/all channels together, but only channel 1/);
    expect(slideStackRefusal(stack, { inputFocalPlane: 3 })).toMatch(/takes focal plane 3, but plane 1 is shown\. Choose plane 3 under Focal plane/);
  });

  it('reads the two manifest fields and refuses bad values', () => {
    const base = {
      name: 'm',
      version: '1',
      license: 'MIT',
      mpp: 0.5,
      patch: [256, 256],
      stride: [256, 256],
      channelOrder: 'rgb',
      normalization: { type: 'none' },
      output: { type: 'heatmap', label: 'x' },
    };
    const m = parsePathologyManifest({ ...base, inputChannel: 'DAPI', inputFocalPlane: 'any' });
    expect([m.inputChannel, m.inputFocalPlane]).toEqual(['DAPI', 'any']);
    expect(parsePathologyManifest({ ...base, inputFocalPlane: 2 }).inputFocalPlane).toBe(2);
    const plain = parsePathologyManifest(base);
    expect('inputChannel' in plain || 'inputFocalPlane' in plain).toBe(false);
    expect(() => parsePathologyManifest({ ...base, inputChannel: '' })).toThrow(/inputChannel/);
    expect(() => parsePathologyManifest({ ...base, inputFocalPlane: 0 })).toThrow(/inputFocalPlane/);
    expect(() => parsePathologyManifest({ ...base, inputFocalPlane: 'middle' })).toThrow(/inputFocalPlane/);
  });
});
