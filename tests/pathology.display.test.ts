import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fromArrayBuffer } from 'geotiff';
import { describe, expect, it } from 'vitest';
import { deltaE00, srgbToLab } from '../e2e/fixtures/colour-difference';
import { wideGamutTestProfile, TEST_PROFILE_DESCRIPTION } from '../e2e/fixtures/icc';
import { realJpegTiledSlide } from '../e2e/fixtures/real-jpeg-slide';
import { createSrgbTransform, readIccInfo } from '../src/lib/pathology/colour-profile';
import {
  adjustmentSummary,
  adjustmentTable,
  applyAdjustmentTable,
  DEFAULT_DISPLAY,
  displayCaption,
  displayRecord,
  normaliseDisplay,
} from '../src/lib/pathology/display';
import { createOmeTiffTileLoader } from '../src/lib/pathology/tilesources/ome-tiff';
import { decodeTiffTile } from '../src/lib/pathology/tilesources/tiff-decoders';
import { createTiffDecodePool, type TiffDecodeBackend } from '../src/lib/pathology/tilesources/tiff-decode-pool';

// The slide's colour profile and the brightness, contrast and gamma sliders
// (#286): display only. Pure maths on tiny arrays with hand-computed values;
// the profile itself on the real example section, as JPEG tiles.

describe('brightness, contrast and gamma', () => {
  it('leaves tiles alone at the defaults', () => {
    expect(adjustmentTable(DEFAULT_DISPLAY)).toBeNull();
  });

  it('applies gamma, then contrast about mid-grey, then brightness, per channel', () => {
    // gamma 2: 64 -> (64/255)^(1/2) = 0.501 -> 128
    expect(adjustmentTable({ ...DEFAULT_DISPLAY, gamma: 2 })![64]).toBe(128);
    // contrast 2: 192 -> (0.7529 - 0.5) * 2 + 0.5 = 1.006 -> 255; 64 -> 0
    const c = adjustmentTable({ ...DEFAULT_DISPLAY, contrast: 2 })!;
    expect([c[64], c[128], c[192]]).toEqual([0, 129, 255]);
    // brightness +0.1: 0 -> 25.5 -> 26; 250 -> 255
    const b = adjustmentTable({ ...DEFAULT_DISPLAY, brightness: 0.1 })!;
    expect([b[0], b[250]]).toEqual([26, 255]);
    const px = Uint8ClampedArray.from([0, 128, 250, 77]);
    applyAdjustmentTable(px, b);
    expect([...px]).toEqual([26, 154, 255, 77]); // alpha kept
  });

  it('clamps values to the slider ranges', () => {
    expect(normaliseDisplay({ brightness: 3, contrast: 0, gamma: Number.NaN, colourProfile: true })).toEqual({
      colourProfile: true,
      brightness: 0.5,
      contrast: 0.5,
      gamma: 1,
    });
  });

  it('says which values are off their default, and the caption states every setting', () => {
    const s = { colourProfile: true, brightness: 0.1, contrast: 1, gamma: 0.9 };
    expect(adjustmentSummary(DEFAULT_DISPLAY)).toBe('');
    expect(adjustmentSummary(s)).toBe('Brightness +10 %, gamma 0.90');
    expect(displayCaption(true, s)).toBe(
      "Display: slide's colour profile applied; brightness +10 %, contrast 1.00, gamma 0.90."
    );
    expect(displayCaption(false, DEFAULT_DISPLAY)).toBe(
      'Display: no colour profile in the file; brightness 0 %, contrast 1.00, gamma 1.00.'
    );
    expect(displayRecord(true, { ...DEFAULT_DISPLAY, brightness: -0.05 })).toEqual({
      colourProfile: 'not-applied',
      brightness: -0.05,
      contrast: 1,
      gamma: 1,
    });
  });
});

function inProcessBackend(): TiffDecodeBackend {
  const transforms = new Map<string, ReturnType<typeof createSrgbTransform>>();
  return {
    decode: (c, p, b) => decodeTiffTile(c, p, b),
    // Node has no canvas: these tests read stored levels at their own pixels.
    resample: () => Promise.reject(new Error('no canvas in Node')),
    decodeImage: () => Promise.reject(new Error('not used')),
    decodeSamples: () => Promise.reject(new Error('not used')),
    async transformColour(key, profile, rgba) {
      if (profile) transforms.set(key, createSrgbTransform(profile));
      return (await transforms.get(key)!).apply(new Uint8Array(rgba)).buffer as ArrayBuffer;
    },
    terminate() {},
  };
}

describe("the slide's colour profile", () => {
  it('reads the header and the description of an embedded profile', () => {
    expect(readIccInfo(wideGamutTestProfile())).toEqual({
      bytes: wideGamutTestProfile().length,
      version: '2.4',
      profileClass: 'mntr',
      colourSpace: 'RGB',
      intent: 'perceptual',
      description: TEST_PROFILE_DESCRIPTION,
    });
    expect(readIccInfo(new Uint8Array(200))).toBeNull();
  });

  it('converts only reads that ask for it; every other read gets the stored pixels, byte for byte', async () => {
    const plain = await realJpegTiledSlide();
    const withProfile = await realJpegTiledSlide({ iccProfile: wideGamutTestProfile() });
    const pool = createTiffDecodePool({ size: 2, spawn: inProcessBackend });
    const a = await createOmeTiffTileLoader(plain, 'example.svs', { decodePool: null });
    const b = await createOmeTiffTileLoader(withProfile, 'example-icc.svs', { decodePool: pool });
    expect(a.meta.colourProfile).toBeUndefined();
    expect(b.meta.colourProfile?.description).toBe(TEST_PROFILE_DESCRIPTION);
    const region = [480, 240, 512, 512, 512, 512] as const;
    const stored = (await a.readRegion(...region)).rgba;
    const before = (await b.readRegion(...region)).rgba;
    const shown = (await b.readRegion(...region, { colourProfile: true })).rgba;
    const after = (await b.readRegion(...region, { colourProfile: false })).rgba;
    const again = (await b.readRegion(...region)).rgba;
    expect(Buffer.from(before).equals(Buffer.from(stored))).toBe(true);
    expect(Buffer.from(after).equals(Buffer.from(stored))).toBe(true);
    expect(Buffer.from(again).equals(Buffer.from(stored))).toBe(true);
    // Shown through the profile: what LittleCMS gives for the stored pixels, alpha kept.
    const expected = (await createSrgbTransform(wideGamutTestProfile())).apply(stored);
    expect(Buffer.from(shown).equals(Buffer.from(expected))).toBe(true);
    let changed = 0;
    for (let i = 0; i < shown.length; i += 4) if (shown[i] !== stored[i] || shown[i + 1] !== stored[i + 1]) changed++;
    expect(changed / (shown.length / 4)).toBeGreaterThan(0.5);
  }, 60_000);
});

// ---------------------------------------------------------------------------
// Opt-in: the real Aperio AT2 slide of the viewer review (Zenodo 14225659,
// CC BY 4.0), whose 1.69 MB scanner profile is embedded in the file. The
// reference is LittleCMS through Pillow's ImageCms
// (scripts/build_icc_reference.py) applied to the libjpeg-turbo tiles. Put
// 340DD_HE.svs, ref/ref_*.rgb and ref/icc_*.rgb in E2E_WSI_DIR to run.
// ---------------------------------------------------------------------------

describe('real Aperio AT2 slide: the profile against LittleCMS through Pillow', () => {
  const dir = process.env.E2E_WSI_DIR ?? '';
  const svs = join(dir, '340DD_HE.svs');
  const ref = (name: string) => join(dir, 'ref', name);
  const run = !!dir && existsSync(svs) && existsSync(ref('icc_p0_83760_11520.rgb'));

  it.skipIf(!run)('reads the scanner profile and shows tissue tiles within ΔE00 p95 ≤ 2 of the reference', async () => {
    const bytes = new Uint8Array(readFileSync(svs));
    const pool = createTiffDecodePool({ size: 2, spawn: inProcessBackend });
    const loader = await createOmeTiffTileLoader(bytes, '340DD_HE.svs', { decodePool: pool });
    const info = loader.meta.colourProfile!;
    expect(info).toMatchObject({ bytes: 1_687_824, profileClass: 'scnr', colourSpace: 'RGB', intent: 'relative colorimetric' });
    expect(info.description).toMatch(/^AT2/);
    const tiff = await fromArrayBuffer(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
    const icc = (await (await tiff.getImage(0)).getFileDirectory().loadValue(34675)) as Uint8Array;
    const transform = await createSrgbTransform(icc);
    const level0 = (await loader.readRegion(83760, 11520, 240, 240, 240, 240, { colourProfile: true })).rgba;
    const stored = (await loader.readRegion(83760, 11520, 240, 240, 240, 240)).rgba;
    const tileOf = async (page: number, x: number, y: number) => {
      const raster = await (await tiff.getImage(page)).readRasters({ window: [x, y, x + 240, y + 240], interleave: true });
      const rgba = new Uint8ClampedArray(240 * 240 * 4);
      for (let i = 0, o = 0; o < rgba.length; i += 3, o += 4) rgba.set([raster[i] as number, raster[i + 1] as number, raster[i + 2] as number, 255], o);
      return transform.apply(rgba);
    };
    for (const [file, shown] of [
      ['icc_p0_83760_11520.rgb', level0],
      ['icc_p2_20880_2880.rgb', await tileOf(2, 20880, 2880)],
      ['icc_p3_5280_720.rgb', await tileOf(3, 5280, 720)],
    ] as const) {
      const expected = readFileSync(ref(file));
      const d: number[] = [];
      for (let i = 0, j = 0; i < expected.length; i += 3, j += 4) {
        d.push(deltaE00(srgbToLab(shown[j]!, shown[j + 1]!, shown[j + 2]!), srgbToLab(expected[i]!, expected[i + 1]!, expected[i + 2]!)));
      }
      d.sort((a, b) => a - b);
      const mean = d.reduce((s, v) => s + v, 0) / d.length;
      const p95 = d[Math.floor(0.95 * (d.length - 1))]!;
      process.stderr.write(`${file}: ΔE00 mean ${mean.toFixed(3)}, p95 ${p95.toFixed(3)}, max ${d[d.length - 1]!.toFixed(3)}\n`);
      expect(p95, file).toBeLessThanOrEqual(2);
    }
    // And far from the stored pixels: the profile is not a no-op on this slide.
    let far = 0;
    for (let i = 0; i < stored.length; i += 4) {
      far += deltaE00(srgbToLab(stored[i]!, stored[i + 1]!, stored[i + 2]!), srgbToLab(level0[i]!, level0[i + 1]!, level0[i + 2]!));
    }
    expect(far / (stored.length / 4)).toBeGreaterThan(10);
  }, 120_000);
});

describe('no colour fidelity claims (#286)', () => {
  // The profile converts the stored colours with the profile the file holds;
  // that says nothing about how close the screen is to the glass.
  const CLAIM = /\b(accurate|accuracy|true|faithful|fidelity|correct(ed)?|calibrated|exact|real)\b[^.\n]{0,20}\bcolou?rs?\b|\bcolou?rs?\b[^.\n]{0,20}\b(accurate|faithful|fidelity|correct(ed)?|calibrated|exact)\b/gi;
  for (const file of [
    'src/components/pathology/SlideDisplayControls.tsx',
    'src/lib/pathology/display.ts',
    'src/lib/pathology/colour-profile.ts',
  ]) {
    it(file, () => {
      expect(readFileSync(file, 'utf8').match(CLAIM) ?? []).toEqual([]);
    });
  }
});
