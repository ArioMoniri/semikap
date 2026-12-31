/**
 * A real JPEG XR CZI (opt-in: TAMIAS_REAL_SLIDES, scripts/real-slides/fetch-czi.sh):
 * SurGen SR1482_40X_HE_T015_01.czi, H&E colorectal, ZEISS Axioscan, 140 MB,
 * CC BY 4.0 (BioImage Archive S-BIAD1285; Myles et al., SurGen). Its 719
 * subblocks are JPEG XR Bgr24. Compared with ZEISS's own reader (libCZI
 * through pylibCZIrw, run by czi_ref.py): the same image size, and the same
 * pixels at the same coordinates from the top left of its bounding box.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { openSlide } from '../src/lib/pathology/tilesources/index';

const ROOT = process.env.TAMIAS_REAL_SLIDES;
const DIR = ROOT ? join(ROOT, 'bia-surgen') : '';
const real = !!ROOT && existsSync(join(DIR, 'czi_ref.json'));

describe.skipIf(!real)('a real JPEG XR CZI against libCZI', () => {
  it('opens at libCZI’s size and reads libCZI’s pixels', async () => {
    const ref = JSON.parse(readFileSync(join(DIR, 'czi_ref.json'), 'utf8')) as { box: number[]; crops: Array<{ at: [number, number]; file: string }> };
    const l = await openSlide({ bytes: new Uint8Array(readFileSync(join(DIR, 'SR1482_40X_HE_T015_01.czi'))), filename: 'SR1482_40X_HE_T015_01.czi' });
    expect([l.meta.width, l.meta.height]).toEqual([ref.box[2], ref.box[3]]);
    expect(l.meta.mppX).toBeCloseTo(0.1112, 3);
    const diff = (rgba: Uint8ClampedArray, file: string) => {
      const want = new Uint8Array(readFileSync(join(DIR, file)));
      let d = 0;
      for (let i = 0; i < 256 * 256; i++) for (let c = 0; c < 3; c++) d += Math.abs(rgba[i * 4 + c]! - want[i * 3 + c]!);
      return d / (256 * 256 * 3);
    };
    for (const c of ref.crops) {
      const [x, y] = c.at;
      const here = diff((await l.readRegion(x, y, 256, 256, 256, 256)).rgba, c.file);
      // The same jxrlib decode: under 1 level (where subblocks overlap the two readers may blend differently).
      expect(here).toBeLessThan(1);
      expect(diff((await l.readRegion(x + 1, y, 256, 256, 256, 256)).rgba, c.file)).toBeGreaterThan(2);
    }
  }, 300_000);
});
