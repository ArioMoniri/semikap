/**
 * A1: choosing the channels and focal plane of a slide that holds several,
 * per-channel colour, window and name, and extended focus.
 *
 * Pixels are real: the example H&E section (examples/pathology/
 * colon_he_cptac_coad.jpg, CPTAC-COAD, CC BY 4.0) and the OME-TIFF built from
 * it by scripts/build_multichannel_fixture.py (its red, green and blue samples
 * stored as three 16-bit channels, at two places of the section as two focal
 * planes). The composite of the three channels in red, green and blue must
 * give the colour image back, which checks the channel order, the plane
 * order, the windows and the additive mixing against the source pixels (to
 * within the difference of two JPEG decoders, under 2 levels on average: the
 * fixture was written from Pillow's decode, the tests decode with geotiff's).
 * Out-of-focus planes are the same pixels box-blurred here, so the sharp
 * pixels are known exactly.
 */
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { buildCzi, cziSamples, type CziSubblock } from '../e2e/fixtures/czi';
import { buildMrxs } from '../e2e/fixtures/mrxs';
import { buildPyramidalOmeTiff } from '../e2e/fixtures/ome-tiff';
import { realSlide, type RealSlide } from '../e2e/fixtures/real-slide';
import { slideStackNotes, slideStackRefusal } from '../src/lib/pathology/slide-stack';
import {
  checkStackView,
  compositeChannels,
  defaultStackView,
  extendedFocus,
  focusMeasure,
  luminance,
  modelStackView,
  withChannelVisible,
} from '../src/lib/pathology/stack-view';
import { openSlide } from '../src/lib/pathology/tilesources/index';
import type { StackView, TileLoader } from '../src/types';

let real: RealSlide;
beforeAll(async () => {
  real = await realSlide();
});

type Px = (x: number, y: number) => [number, number, number];
const at = (dx: number, dy: number): Px => (x, y) => real.pixel(x + dx, y + dy);

/** Mean absolute RGB difference between a tile and the expected pixels. */
function meanDiff(rgba: Uint8ClampedArray, w: number, h: number, pixel: Px): number {
  let sum = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = pixel(x, y);
      for (let c = 0; c < 3; c++) sum += Math.abs(rgba[(y * w + x) * 4 + c]! - p[c]!);
    }
  }
  return sum / (w * h * 3);
}

/** RGBA of a w × h window of the section. */
function rgbaOf(pixel: Px, w: number, h: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = pixel(x, y);
      out.set([p[0], p[1], p[2], 255], (y * w + x) * 4);
    }
  }
  return out;
}

/** A (2r+1)² box blur of the section: an out-of-focus look at the same place. */
const blurred = (pixel: Px, r = 3): Px => (x, y) => {
  const s = [0, 0, 0];
  for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
    const p = pixel(x + dx, y + dy);
    s[0] += p[0];
    s[1] += p[1];
    s[2] += p[2];
  }
  const n = (2 * r + 1) ** 2;
  return [Math.round(s[0]! / n), Math.round(s[1]! / n), Math.round(s[2]! / n)];
};

/** Mean difference allowed between two JPEG decoders' pixels of the example. */
const JPEG_DECODERS = 2;

const FIXTURE = 'tests/fixtures/pathology/multichannel_zstack.ome.tif';
const openFixture = () => openSlide({ bytes: new Uint8Array(readFileSync(FIXTURE)), filename: 'multichannel_zstack.ome.tif' });

/** Every channel on in its own colour, windowed 0 to 25500 (the samples are the 8-bit values × 100). */
function rgbView(loader: TileLoader, plane: StackView['plane'] = 0): StackView {
  const v = loader.stack!.current();
  return {
    plane,
    channels: v.channels.map((c, i) => ({
      ...c,
      visible: true,
      colour: ([[255, 0, 0], [0, 255, 0], [0, 0, 255]] as const)[i]!.slice() as [number, number, number],
      range: { low: 0, high: 25500 },
    })),
  };
}

describe('OME-TIFF with three channels and two focal planes', () => {
  it('lists the channels with their names and colours, and opens with channel 1 at plane 1', async () => {
    const loader = await openFixture();
    expect(loader.meta.channels).toEqual({
      names: ['Red', 'Green', 'Blue'],
      shown: [0],
      colours: [
        [255, 0, 0],
        [0, 255, 0],
        [0, 0, 255],
      ],
    });
    expect(loader.meta.focalPlanes).toEqual({ count: 2, shown: 0 });
    expect(loader.meta.levels).toBe(2);
    expect(loader.stack).toBeDefined();
    expect(loader.stack!.initial).toEqual(defaultStackView(loader.meta));
    // Channel 1 alone is drawn white, as stored; the others keep the file's colours.
    expect(loader.stack!.initial.channels.map((c) => [c.visible, c.colour])).toEqual([
      [true, [255, 255, 255]],
      [false, [0, 255, 0]],
      [false, [0, 0, 255]],
    ]);
    for (let c = 0; c < 3; c++) for (let z = 0; z < 2; z++) expect(loader.stack!.readable(c, z)).toBe(true);
    expect(loader.stack!.readable(3, 0)).toBe(false);
  });

  it('shows one channel in its own window: channel 2 is the green samples of the section', async () => {
    const loader = await openFixture();
    const v = loader.stack!.current();
    v.channels = v.channels.map((c, i) => ({ ...c, visible: i === 1, colour: [255, 255, 255], range: i === 1 ? { low: 0, high: 25500 } : null }));
    await loader.stack!.set(v);
    expect(loader.meta.channels!.shown).toEqual([1]);
    expect(slideStackNotes(loader.meta)).toEqual(['Channel 2 of 3 (Green) shown', 'Focal plane 1 of 2 shown']);
    const tile = await loader.readRegion(0, 0, 128, 96, 128, 96);
    const green = at(1400, 300);
    expect(meanDiff(tile.rgba, 128, 96, (x, y) => {
      const g = green(x, y)[1];
      return [g, g, g];
    })).toBeLessThan(JPEG_DECODERS);
  });

  it('gives the colour image back when red, green and blue are composited, at either plane', async () => {
    const loader = await openFixture();
    await loader.stack!.set(rgbView(loader, 0));
    expect(slideStackNotes(loader.meta)[0]).toBe('3 channels (Red, Green, Blue) shown together in one colour image');
    let tile = await loader.readRegion(0, 0, 128, 96, 128, 96);
    expect(meanDiff(tile.rgba, 128, 96, at(1400, 300))).toBeLessThan(JPEG_DECODERS);
    expect(meanDiff(tile.rgba, 128, 96, at(1600, 500))).toBeGreaterThan(20);

    await loader.stack!.set(rgbView(loader, 1));
    expect(loader.meta.focalPlanes).toEqual({ count: 2, shown: 1 });
    tile = await loader.readRegion(0, 0, 128, 96, 128, 96);
    expect(meanDiff(tile.rgba, 128, 96, at(1600, 500))).toBeLessThan(JPEG_DECODERS);

    // Zoomed out, each plane reads its own reduced level (the 2 × 2 mean).
    tile = await loader.readRegion(0, 0, 128, 96, 64, 48);
    const mean: Px = (x, y) => {
      const s = [0, 0, 0];
      for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const) {
        const p = real.pixel(1600 + 2 * x + dx, 500 + 2 * y + dy);
        for (let c = 0; c < 3; c++) s[c] += p[c]!;
      }
      return [s[0]! / 4, s[1]! / 4, s[2]! / 4];
    };
    expect(meanDiff(tile.rgba, 64, 48, mean)).toBeLessThan(1);
  });

  it('turns a channel off and changes its colour', async () => {
    const loader = await openFixture();
    const v = rgbView(loader);
    v.channels[2]!.visible = false; // no blue
    v.channels[0]!.colour = [255, 0, 255]; // red drawn magenta
    await loader.stack!.set(v);
    const tile = await loader.readRegion(0, 0, 128, 96, 128, 96);
    const src = at(1400, 300);
    expect(meanDiff(tile.rgba, 128, 96, (x, y) => {
      const p = src(x, y);
      return [p[0], p[1], p[0]];
    })).toBeLessThan(JPEG_DECODERS);
  });

  it('runs a model only on the channel it names, shown alone', async () => {
    const loader = await openFixture();
    await loader.stack!.set(rgbView(loader));
    expect(slideStackRefusal(loader.meta, { inputChannel: 'Green', inputFocalPlane: 1 })).toMatch(/shown together.*Show that channel alone/);
    expect(slideStackRefusal(loader.meta, { inputChannel: 'all', inputFocalPlane: 1 })).toBeNull();
    const v = loader.stack!.current();
    v.channels.forEach((c, i) => (c.visible = i === 1));
    await loader.stack!.set(v);
    expect(slideStackRefusal(loader.meta, { inputChannel: 'Green', inputFocalPlane: 1 })).toBeNull();
    expect(slideStackRefusal(loader.meta, { inputChannel: 'Green', inputFocalPlane: 2 })).toMatch(/Choose plane 2 under Focal plane/);
    // A model is given the channel's intensities, whatever colour it is drawn in.
    expect(modelStackView(v).channels[1]!.colour).toEqual([255, 255, 255]);
  });

  it('keeps the old view when the new one is not valid', async () => {
    const loader = await openFixture();
    const v = loader.stack!.current();
    v.channels.forEach((c) => (c.visible = false));
    await expect(loader.stack!.set(v)).rejects.toThrow(/no channel is on/);
    await expect(loader.stack!.set({ ...loader.stack!.current(), plane: 2 })).rejects.toThrow(/2 focal planes/);
    expect(loader.stack!.current()).toEqual(loader.stack!.initial);
    expect(loader.meta.channels!.shown).toEqual([0]);
  });

  it('gives each channel its automatic window from its own samples', async () => {
    const loader = await openFixture();
    const red = await loader.stack!.channelRange(0);
    const blue = await loader.stack!.channelRange(2);
    expect(red.auto.high).toBeGreaterThan(red.auto.low);
    expect(red.auto).not.toEqual(blue.auto);
    expect(red.max).toBeGreaterThanOrEqual(25500);
  });
});

describe('extended focus', () => {
  const W = 96;
  const H = 64;
  /** Left half sharp and right half blurred, or the other way round. */
  const half = (sharp: Px, soft: Px, leftSharp: boolean): Px => (x, y) => ((x < W / 2) === leftSharp ? sharp(x, y) : soft(x, y));

  it('measures more focus where the section is sharp', () => {
    const sharp = luminance(rgbaOf(at(1400, 300), W, H));
    const soft = luminance(rgbaOf(blurred(at(1400, 300)), W, H));
    const sum = (f: Float64Array) => f.reduce((a, b) => a + b, 0);
    expect(sum(focusMeasure(sharp, W, H))).toBeGreaterThan(3 * sum(focusMeasure(soft, W, H)));
  });

  it('takes each pixel from the sharper plane', () => {
    const src = at(1400, 300);
    const soft = blurred(src);
    const a = rgbaOf(half(src, soft, true), W, H);
    const b = rgbaOf(half(src, soft, false), W, H);
    const { rgba, choice } = extendedFocus([a, b], W, H);
    const fused = meanDiff(rgba, W, H, src);
    expect(fused).toBeLessThan(0.25 * meanDiff(a, W, H, src));
    expect(fused).toBeLessThan(0.25 * meanDiff(b, W, H, src));
    // Away from the seam, the plane chosen is the sharp one nearly everywhere.
    let right = 0;
    let n = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      if (Math.abs(x - W / 2) < 6) continue;
      n++;
      if (choice[y * W + x] === (x < W / 2 ? 0 : 1)) right++;
    }
    expect(right / n).toBeGreaterThan(0.9);
  });

  it('fuses the focal planes of a CZI z-stack in the slide view, tile by tile', async () => {
    const src = at(1400, 300);
    const soft = blurred(src);
    const block = (z: number, pixel: Px): CziSubblock => ({
      x: 0, y: 0, w: W, h: H, pixelType: 3, compression: 0, dims: { C: 0, Z: z }, data: cziSamples(W, H, 3, pixel),
    });
    const bytes = buildCzi({ mpp: 0.25, subblocks: [block(0, half(src, soft, true)), block(1, half(src, soft, false))] });
    const loader = await openSlide({ bytes, filename: 'focus.czi' });
    expect(loader.meta.focalPlanes).toEqual({ count: 2, shown: 0 });
    const plane1 = await loader.readRegion(0, 0, W, H, W, H);
    await loader.stack!.set({ ...loader.stack!.current(), plane: 'extended-focus' });
    expect(slideStackNotes(loader.meta)).toEqual(['Extended focus of 2 focal planes shown']);
    expect(slideStackRefusal(loader.meta, { inputFocalPlane: 'any' })).toBeNull();
    expect(slideStackRefusal(loader.meta, { inputFocalPlane: 1 })).toMatch(/extended focus of every plane is shown/);
    // Read as the viewer does, in four tiles: the margin read around each keeps the seams right.
    const out = new Uint8ClampedArray(W * H * 4);
    for (const [tx, ty] of [[0, 0], [48, 0], [0, 32], [48, 32]] as const) {
      const t = await loader.readRegion(tx, ty, 48, 32, 48, 32);
      for (let y = 0; y < 32; y++) out.set(t.rgba.subarray(y * 48 * 4, (y + 1) * 48 * 4), ((ty + y) * W + tx) * 4);
    }
    expect(meanDiff(out, W, H, src)).toBeLessThan(0.25 * meanDiff(plane1.rgba, W, H, src));
  });
});

describe('channels and planes of other readers', () => {
  it('opens another CZI channel and plane', async () => {
    const block = (c: number, z: number): CziSubblock => ({
      x: 0, y: 0, w: 64, h: 48, pixelType: 3, compression: 0, dims: { C: c, Z: z }, data: cziSamples(64, 48, 3, at(1400 + c * 200, 300 + z * 100)),
    });
    const subblocks = [0, 1, 2].flatMap((z) => [0, 1].map((c) => block(c, z)));
    const loader = await openSlide({ bytes: buildCzi({ subblocks, channels: ['DAPI', 'AF488'] }), filename: 'stack.czi' });
    const v = loader.stack!.current();
    v.channels.forEach((c, i) => (c.visible = i === 1));
    v.channels[1]!.colour = [255, 255, 255];
    await loader.stack!.set({ ...v, plane: 2 });
    const tile = await loader.readRegion(0, 0, 64, 48, 64, 48);
    expect(meanDiff(tile.rgba, 64, 48, at(1600, 500))).toBe(0);
    expect(slideStackNotes(loader.meta)).toEqual(['Channel 2 of 2 (AF488) shown', 'Focal plane 3 of 3 shown']);
  });

  it('opens another NDPI focal plane', async () => {
    const plane = (zOffset: number, dx: number, dy: number) => ({
      width: 128, height: 96, sourceLens: 20, zOffset, newSubfileType: 0, pixel: at(dx, dy),
    });
    const bytes = buildPyramidalOmeTiff({
      width: 128, height: 96, levels: 1, tileSize: 64, mpp: null, layout: 'ifd-chain', zOffset: -2000,
      pixel: at(1400, 300), associated: [plane(0, 1600, 500), plane(2000, 1800, 300)],
    });
    const loader = await openSlide({ bytes, filename: 'stack.ndpi' });
    expect(loader.meta.focalPlanes).toEqual({ count: 3, shown: 1 });
    await loader.stack!.set({ channels: [], plane: 0 });
    expect(meanDiff((await loader.readRegion(0, 0, 128, 96, 128, 96)).rgba, 128, 96, at(1400, 300))).toBe(0);
    await loader.stack!.set({ channels: [], plane: 2 });
    expect(meanDiff((await loader.readRegion(0, 0, 128, 96, 128, 96)).rgba, 128, 96, at(1800, 300))).toBe(0);
  });

  it('splits MRXS filters stored in the colour channels of one image', async () => {
    const filters = [
      { name: 'DAPI 02', color: [0, 0, 255] as [number, number, number], storingChannel: 0 },
      { name: 'FITC 38', color: [0, 255, 0] as [number, number, number], storingChannel: 1 },
      { name: 'TRITC 43', color: [255, 0, 0] as [number, number, number], storingChannel: 2 },
    ];
    const f = buildMrxs({ imagesX: 2, imagesY: 1, imageW: 32, imageH: 32, pixel: at(1400, 300), filters, slideType: 'SLIDE_TYPE_FLUORESCENCE' });
    const loader = await openSlide({
      bytes: f.slidedat,
      filename: 'fluo.mrxs',
      files: [
        { path: 'fluo/Index.dat', bytes: f.index },
        { path: 'fluo/Data0000.dat', bytes: f.data },
      ],
    });
    const before = await loader.readRegion(0, 0, 64, 32, 64, 32);
    // DAPI alone, in grey: storing channel 0 is the blue sample of each pixel.
    const v = loader.stack!.current();
    v.channels.forEach((c, i) => {
      c.visible = i === 0;
      c.colour = [255, 255, 255];
    });
    await loader.stack!.set(v);
    const dapi = await loader.readRegion(0, 0, 64, 32, 64, 32);
    for (let i = 0; i < 64 * 32; i++) {
      expect(dapi.rgba[i * 4]).toBe(before.rgba[i * 4 + 2]);
      expect(dapi.rgba[i * 4 + 1]).toBe(before.rgba[i * 4 + 2]);
    }
    // All three back in the file's colours: the stored colour image again.
    await loader.stack!.set(loader.stack!.initial);
    expect(meanDiff((await loader.readRegion(0, 0, 64, 32, 64, 32)).rgba, 64, 32, (x, y) => {
      const o = (y * 64 + x) * 4;
      return [before.rgba[o]!, before.rgba[o + 1]!, before.rgba[o + 2]!];
    })).toBe(0);
  });

  it('leaves slides with one image as they are', async () => {
    const bytes = buildPyramidalOmeTiff({ width: 64, height: 48, levels: 1, tileSize: 64, pixel: at(1400, 300) });
    const loader = await openSlide({ bytes, filename: 'plain.ome.tif' });
    expect(loader.stack).toBeUndefined();
  });
});

describe('view helpers', () => {
  const meta = {
    channels: { names: ['DAPI', 'CD8', 'CD20'], shown: [0], colours: [null, [0, 200, 0] as [number, number, number], null] },
    focalPlanes: { count: 3, shown: 1 },
  };

  it('starts from what the reader shows, with the file colours or the palette', () => {
    const v = defaultStackView(meta);
    expect(v.plane).toBe(1);
    expect(v.channels.map((c) => c.colour)).toEqual([[255, 255, 255], [0, 200, 0], [255, 0, 0]]);
  });

  it('gives a white channel its own colour once a second channel comes on', () => {
    const v = withChannelVisible(defaultStackView(meta), meta, 1, true);
    expect(v.channels.map((c) => [c.visible, c.colour])).toEqual([
      [true, [0, 0, 255]],
      [true, [0, 200, 0]],
      [false, [255, 0, 0]],
    ]);
  });

  it('adds coloured channels and clamps', () => {
    const grey = (v: number) => new Uint8ClampedArray([v, v, v, 255]);
    const out = compositeChannels(
      [
        { rgba: grey(200), colour: [255, 0, 0], range: null },
        { rgba: grey(100), colour: [255, 255, 0], range: { low: 50, high: 150 } },
      ],
      1
    );
    expect(Array.from(out)).toEqual([255, 128, 0, 255]);
  });

  it('refuses a malformed view', () => {
    expect(() => checkStackView(null, meta)).toThrow(/empty/);
    expect(() => checkStackView({ channels: [], plane: 0 }, meta)).toThrow(/3 channels/);
    const ok = defaultStackView(meta);
    expect(checkStackView(ok, meta)).toEqual(ok);
    expect(() => checkStackView({ ...ok, channels: ok.channels.map((c) => ({ ...c, colour: [300, 0, 0] })) }, meta)).toThrow(/colour/);
    expect(() => checkStackView({ ...ok, channels: ok.channels.map((c) => ({ ...c, range: { low: 5, high: 5 } })) }, meta)).toThrow(/window/);
  });
});
