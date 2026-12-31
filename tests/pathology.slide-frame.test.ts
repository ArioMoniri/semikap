/**
 * Is TAMIAS's level-0 frame the one annotation programs use? Checked against
 * OpenSlide, the reader most of them use, on real slides (opt-in: set
 * TAMIAS_REAL_SLIDES to the folder scripts/real-slides/fetch.sh fills; the
 * OpenSlide reads are made there by frame_ref.py; nothing is committed):
 *   - 3DHISTECH MRXS CMU-1 (CC0 1.0): the same size and the same pixels at
 *     the same coordinates, so annotation files are accepted for MRXS;
 *   - Leica SCN Leica-1 ("freely distributable", used locally only): the same
 *     pixels only after the image's offset in OpenSlide's whole-slide frame,
 *     so annotation files stay refused for SCN (validate.ts).
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { openSlide } from '../src/lib/pathology/tilesources/index';

const ROOT = process.env.TAMIAS_REAL_SLIDES;
const DIR = ROOT ? join(ROOT, 'hf-erikgabr') : '';
const real = !!ROOT && existsSync(join(DIR, 'frame_ref.json'));
type Ref = { size: [number, number]; region0: [number, number]; crops: Array<{ at: [number, number]; file: string }> };
const refs = () => JSON.parse(readFileSync(join(DIR, 'frame_ref.json'), 'utf8')) as Record<'mrxs' | 'scn', Ref>;

/** Mean absolute RGB difference of a 256 x 256 read and an OpenSlide crop. */
const diff = (rgba: Uint8ClampedArray, file: string) => {
  const ref = new Uint8Array(readFileSync(join(DIR, file)));
  let d = 0;
  for (let i = 0; i < 256 * 256; i++) for (let c = 0; c < 3; c++) d += Math.abs(rgba[i * 4 + c]! - ref[i * 3 + c]!);
  return d / (256 * 256 * 3);
};

describe.skipIf(!real)('the level-0 frame against OpenSlide, on real slides', () => {
  it('MRXS CMU-1: the same size and the same pixels at the same coordinates', async () => {
    const r = refs().mrxs;
    const dir = join(DIR, 'mirax/CMU-1');
    const files = readdirSync(dir).filter((f) => f !== 'Slidedat.ini').map((f) => ({ path: `CMU-1/${f}`, bytes: new Uint8Array(readFileSync(join(dir, f))) }));
    const l = await openSlide({ bytes: new Uint8Array(readFileSync(join(dir, 'Slidedat.ini'))), filename: 'CMU-1.mrxs', files });
    expect([l.meta.width, l.meta.height]).toEqual(r.size);
    for (const c of r.crops) {
      const [x, y] = c.at;
      const here = diff((await l.readRegion(x, y, 256, 256, 256, 256)).rgba, c.file);
      // Two JPEG decoders: under 2 levels; one pixel off in either direction is at least twice as far.
      expect(here).toBeLessThan(2);
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        expect(diff((await l.readRegion(x + dx, y + dy, 256, 256, 256, 256)).rgba, c.file)).toBeGreaterThan(2 * here);
      }
    }
  }, 300_000);

  it('SCN Leica-1: the pixels agree only after the image offset, so the frames differ', async () => {
    const r = refs().scn;
    expect(r.region0).toEqual([10778, 35096]);
    const l = await openSlide({ bytes: new Uint8Array(readFileSync(join(DIR, 'scn/Leica-1.scn'))), filename: 'Leica-1.scn' });
    // TAMIAS's level 0 is the image; OpenSlide's is the whole slide around it.
    expect([l.meta.width, l.meta.height]).not.toEqual(r.size);
    for (const c of r.crops) {
      const [x, y] = c.at; // the crop was taken at (x, y) + region0 in OpenSlide's frame
      expect(diff((await l.readRegion(x, y, 256, 256, 256, 256)).rgba, c.file)).toBeLessThan(2);
    }
  }, 300_000);
});
