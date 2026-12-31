import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fromArrayBuffer } from 'geotiff';
import { describe, expect, it } from 'vitest';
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

function srgbToLab(r: number, g: number, b: number): [number, number, number] {
  const lin = (v: number) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const [R, G, B] = [lin(r), lin(g), lin(b)];
  const x = (0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047;
  const y = 0.2126 * R + 0.7152 * G + 0.0722 * B;
  const z = (0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883;
  const f = (t: number) => (t > 216 / 24389 ? Math.cbrt(t) : ((24389 / 27) * t + 16) / 116);
  return [116 * f(y) - 16, 500 * (f(x) - f(y)), 200 * (f(y) - f(z))];
}

/** CIEDE2000 colour difference (Sharma, Wu and Dalal 2005). */
function deltaE00([L1, a1, b1]: number[], [L2, a2, b2]: number[]): number {
  const rad = Math.PI / 180;
  const C1 = Math.hypot(a1!, b1!);
  const C2 = Math.hypot(a2!, b2!);
  const Cb = (C1 + C2) / 2;
  const G = 0.5 * (1 - Math.sqrt(Cb ** 7 / (Cb ** 7 + 25 ** 7)));
  const a1p = (1 + G) * a1!;
  const a2p = (1 + G) * a2!;
  const C1p = Math.hypot(a1p, b1!);
  const C2p = Math.hypot(a2p, b2!);
  const h = (b: number, a: number) => ((Math.atan2(b, a) / rad) % 360 + 360) % 360;
  const h1p = h(b1!, a1p);
  const h2p = h(b2!, a2p);
  const dLp = L2! - L1!;
  const dCp = C2p - C1p;
  let dh = h2p - h1p;
  if (C1p * C2p === 0) dh = 0;
  else if (dh > 180) dh -= 360;
  else if (dh < -180) dh += 360;
  const dHp = 2 * Math.sqrt(C1p * C2p) * Math.sin((dh / 2) * rad);
  const Lbp = (L1! + L2!) / 2;
  const Cbp = (C1p + C2p) / 2;
  let hbp = h1p + h2p;
  if (C1p * C2p !== 0) hbp = Math.abs(h1p - h2p) <= 180 ? hbp / 2 : hbp < 360 ? (hbp + 360) / 2 : (hbp - 360) / 2;
  const T =
    1 - 0.17 * Math.cos((hbp - 30) * rad) + 0.24 * Math.cos(2 * hbp * rad) + 0.32 * Math.cos((3 * hbp + 6) * rad) - 0.2 * Math.cos((4 * hbp - 63) * rad);
  const dth = 30 * Math.exp(-(((hbp - 275) / 25) ** 2));
  const Rc = 2 * Math.sqrt(Cbp ** 7 / (Cbp ** 7 + 25 ** 7));
  const Sl = 1 + (0.015 * (Lbp - 50) ** 2) / Math.sqrt(20 + (Lbp - 50) ** 2);
  const Sc = 1 + 0.045 * Cbp;
  const Sh = 1 + 0.015 * Cbp * T;
  const Rt = -Math.sin(2 * dth * rad) * Rc;
  return Math.sqrt((dLp / Sl) ** 2 + (dCp / Sc) ** 2 + (dHp / Sh) ** 2 + Rt * (dCp / Sc) * (dHp / Sh));
}

describe('CIEDE2000', () => {
  it('matches published test pairs (Sharma, Wu and Dalal 2005, table 1)', () => {
    expect(deltaE00([50, 2.6772, -79.7751], [50, 0, -82.7485])).toBeCloseTo(2.0425, 4);
    expect(deltaE00([50, 0, 0], [50, -1, 2])).toBeCloseTo(2.3669, 4);
    expect(deltaE00([50, 2.5, 0], [73, 25, -18])).toBeCloseTo(27.1492, 4);
    expect(deltaE00([50, 2.5, 0], [56, -27, -3])).toBeCloseTo(31.903, 3);
  });
});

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
