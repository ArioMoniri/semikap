/**
 * The images of the Foundation toy demo (examples/foundation/images and clip,
 * issue #143) are real: crops of the chest CT and the colon H&E slide that
 * ship with the app, made by scripts/build_foundation_images.py and listed in
 * examples/foundation/SOURCES.json. Nothing is drawn.
 *
 *  - every image is in SOURCES.json, with its hash and the file it was cut from;
 *  - each CT patch is recomputed here from examples/real/chest_ct.nii.gz with
 *    the stated slice, rows, columns and window, voxel for voxel;
 *  - no PNG carries a text chunk (where a name, id or date could hide).
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { gunzipSync, inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { TOY_DATASET_NAME, TOY_DEMO_NOTE } from '../src/lib/foundation/toy-demo';

interface Note {
  file: string;
  from: string;
  sha256: string;
  slice_z?: number;
  rows: [number, number];
  columns: [number, number];
  block_average?: [number, number];
}

const DIR = 'examples/foundation';
const sources = JSON.parse(readFileSync(`${DIR}/SOURCES.json`, 'utf8')) as {
  sources: Record<string, { path: string; license: string; attribution: string }>;
  derived: { ct_window_hu: [number, number] };
  files: Note[];
};
const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const pngs = ['images', 'clip'].flatMap((d) =>
  readdirSync(`${DIR}/${d}`)
    .filter((f) => f.endsWith('.png'))
    .map((f) => `${d}/${f}`)
);

/** PNG chunks: type and data. */
function chunks(png: Uint8Array): Array<{ type: string; data: Uint8Array }> {
  expect([...png.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const out = [];
  for (let at = 8; at < png.length; ) {
    const len = view.getUint32(at);
    out.push({ type: new TextDecoder().decode(png.subarray(at + 4, at + 8)), data: png.subarray(at + 8, at + 8 + len) });
    at += 12 + len;
  }
  return out;
}

/** Pixels of an 8-bit RGB, non-interlaced PNG, as [y][x][c]. */
function decodeRgb(png: Uint8Array): { w: number; h: number; px: Uint8Array } {
  const cs = chunks(png);
  const ihdr = new DataView(cs[0]!.data.buffer, cs[0]!.data.byteOffset);
  const [w, h] = [ihdr.getUint32(0), ihdr.getUint32(4)];
  expect([cs[0]!.data[8], cs[0]!.data[9], cs[0]!.data[12]]).toEqual([8, 2, 0]); // 8-bit, RGB, not interlaced
  const raw = inflateSync(Buffer.concat(cs.filter((c) => c.type === 'IDAT').map((c) => c.data)));
  const stride = w * 3;
  const px = new Uint8Array(h * stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)]!;
    for (let i = 0; i < stride; i++) {
      const x = raw[y * (stride + 1) + 1 + i]!;
      const a = i >= 3 ? px[y * stride + i - 3]! : 0;
      const b = y > 0 ? px[(y - 1) * stride + i]! : 0;
      const c = i >= 3 && y > 0 ? px[(y - 1) * stride + i - 3]! : 0;
      const p = a + b - c;
      const pr = Math.abs(p - a) <= Math.abs(p - b) && Math.abs(p - a) <= Math.abs(p - c) ? a : Math.abs(p - b) <= Math.abs(p - c) ? b : c;
      const pred = [0, a, b, (a + b) >> 1, pr][f]!;
      px[y * stride + i] = (x + pred) & 255;
    }
  }
  return { w, h, px };
}

const ct = (() => {
  const nii = gunzipSync(readFileSync('examples/real/chest_ct.nii.gz'));
  const [nx, ny] = [nii.readInt16LE(42), nii.readInt16LE(44)];
  const off = nii.readFloatLE(108);
  return { at: (z: number, y: number, x: number) => nii.readInt16LE(off + 2 * (x + nx * (y + ny * z))) };
})();

/** HU to grey with the stated window, rounded as NumPy does (half to even). */
function grey(hu: number): number {
  const [lo, hi] = sources.derived.ct_window_hu;
  const v = Math.min(1, Math.max(0, (hu - lo) / (hi - lo))) * 255;
  const r = Math.round(v);
  return Math.abs(v - Math.trunc(v) - 0.5) < 1e-9 ? 2 * Math.round(v / 2) : r;
}

describe('Foundation toy demo images are real', () => {
  it('every image is listed in SOURCES.json with its hash, cut from the chest CT or the H&E slide', () => {
    expect(pngs).toHaveLength(28);
    expect(sources.files.map((f) => f.file).sort()).toEqual([...pngs].sort());
    expect(Object.keys(sources.sources).sort()).toEqual(['chest_ct.nii.gz', 'colon_he_cptac_coad.jpg']);
    for (const s of Object.values(sources.sources)) {
      expect(s.license).toBe('CC BY 4.0');
      expect(s.attribution).toMatch(/Licensed under CC BY 4.0/);
      expect(() => readFileSync(s.path)).not.toThrow();
    }
    for (const n of sources.files) {
      expect(sha256(readFileSync(`${DIR}/${n.file}`)), n.file).toBe(n.sha256);
      expect(Object.keys(sources.sources)).toContain(n.from);
    }
    // The H&E patches are cut from the slide, the rest from the CT.
    expect(sources.files.filter((n) => n.from === 'colon_he_cptac_coad.jpg').map((n) => n.file)).toEqual(
      Array.from({ length: 8 }, (_, i) => `images/colon_0${i}.png`)
    );
  });

  it('each CT patch is the stated crop of the chest CT, voxel for voxel', () => {
    const patches = sources.files.filter((n) => n.from === 'chest_ct.nii.gz' && !n.block_average);
    expect(patches).toHaveLength(16);
    for (const n of patches) {
      const { w, h, px } = decodeRgb(new Uint8Array(readFileSync(`${DIR}/${n.file}`)));
      expect([w, h]).toEqual([32, 32]);
      expect(n.rows[1] - n.rows[0]).toBe(32);
      for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++) {
          const g = grey(ct.at(n.slice_z!, n.rows[0] + y, n.columns[0] + x));
          const i = 3 * (y * w + x);
          if (px[i] !== g || px[i + 1] !== g || px[i + 2] !== g) throw new Error(`${n.file} differs at ${x},${y}`);
        }
    }
  });

  it('the clip is four consecutive CT slices, block-averaged to 16 x 16', () => {
    const frames = sources.files.filter((n) => n.block_average);
    expect(frames.map((n) => n.slice_z)).toEqual([18, 19, 20, 21]);
    for (const n of frames) {
      const { w, h, px } = decodeRgb(new Uint8Array(readFileSync(`${DIR}/${n.file}`)));
      expect([w, h]).toEqual([16, 16]);
      const [by, bx] = n.block_average!;
      for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++) {
          let sum = 0;
          for (let j = 0; j < by; j++) for (let k = 0; k < bx; k++) sum += ct.at(n.slice_z!, n.rows[0] + y * by + j, n.columns[0] + x * bx + k);
          // Within one grey level: the mean is rarely exactly half-way between two.
          expect(Math.abs(px[3 * (y * w + x)]! - grey(sum / (by * bx)))).toBeLessThanOrEqual(1);
        }
    }
  });

  it('no image carries a text chunk or anything but its pixels', () => {
    for (const f of pngs) {
      const types = chunks(new Uint8Array(readFileSync(`${DIR}/${f}`))).map((c) => c.type);
      expect(types.filter((t) => t !== 'IDAT'), f).toEqual(['IHDR', 'IEND']);
    }
  });

  it('the demo says the images are real and the encoders made up', () => {
    expect(TOY_DEMO_NOTE).toBe('Toy demo: tiny made-up encoders on 24 real image patches (chest CT and colon H&E). Not real foundation models.');
    expect(TOY_DATASET_NAME).toBe('Toy demo (real image patches, not real models)');
    expect(`${TOY_DEMO_NOTE} ${TOY_DATASET_NAME}`).not.toMatch(/synthetic/i);
  });
});
