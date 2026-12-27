/**
 * Pixels of the real example H&E section (examples/pathology/colon_he_cptac_coad.jpg:
 * CPTAC-COAD, NCI Imaging Data Commons, CC BY 4.0), decoded in Node, for
 * building TIFF variants of it (other resolution tags, a pyramid, a macro
 * image) with buildPyramidalOmeTiff. Nothing here is drawn.
 */
import { readFileSync } from 'node:fs';
import { getDecoder } from 'geotiff';

const REAL_SLIDE_PATH = 'examples/pathology/colon_he_cptac_coad.jpg';

export interface RealSlide {
  width: number;
  height: number;
  /** RGB at a level-0 pixel of the section (clamped to its edges). */
  pixel(x: number, y: number): [number, number, number];
  /** RGB of the whole section shrunk to `w` x `h` (nearest pixel), at (x, y) of that image. */
  shrunk(w: number, h: number): (x: number, y: number) => [number, number, number];
}

let cached: Promise<RealSlide> | null = null;

export function realSlide(): Promise<RealSlide> {
  cached ??= (async () => {
    const { width, height, rgba } = await decodeJpeg(new Uint8Array(readFileSync(REAL_SLIDE_PATH)));
    const at = (x: number, y: number): [number, number, number] => {
      const cx = Math.max(0, Math.min(width - 1, Math.floor(x)));
      const cy = Math.max(0, Math.min(height - 1, Math.floor(y)));
      const o = (cy * width + cx) * 4;
      return [rgba[o]!, rgba[o + 1]!, rgba[o + 2]!];
    };
    return {
      width,
      height,
      pixel: at,
      shrunk: (w, h) => (x, y) => at((x * width) / w, (y * height) / h),
    };
  })();
  return cached;
}

/** Baseline or progressive JFIF JPEG (YCbCr, 3 components) to RGBA with geotiff's decoder. */
async function decodeJpeg(b: Uint8Array): Promise<{ width: number; height: number; rgba: Uint8Array }> {
  let p = 2;
  let width = 0;
  let height = 0;
  let components = 0;
  while (p + 4 <= b.length && !width) {
    const marker = b[p + 1]!;
    const len = (b[p + 2]! << 8) | b[p + 3]!;
    if (marker >= 0xc0 && marker <= 0xc2) {
      height = (b[p + 5]! << 8) | b[p + 6]!;
      width = (b[p + 7]! << 8) | b[p + 8]!;
      components = b[p + 9]!;
    }
    p += 2 + len;
  }
  if (components !== 3) throw new Error('the example is a 3-component JPEG');
  const decoder = await getDecoder(7, { tileWidth: width, tileHeight: height, predictor: 1, bitsPerSample: 8, planarConfiguration: 1 });
  const raw = new Uint8Array(await decoder.decode(b.slice().buffer));
  const rgba = new Uint8Array(width * height * 4);
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  for (let i = 0; i < width * height; i++) {
    const y = raw[i * 3]!;
    const cb = raw[i * 3 + 1]! - 128;
    const cr = raw[i * 3 + 2]! - 128;
    rgba[i * 4] = clamp(y + 1.402 * cr);
    rgba[i * 4 + 1] = clamp(y - 0.344136 * cb - 0.714136 * cr);
    rgba[i * 4 + 2] = clamp(y + 1.772 * cb);
    rgba[i * 4 + 3] = 255;
  }
  return { width, height, rgba };
}
