/**
 * Pixels of the real example H&E section (examples/pathology/colon_he_cptac_coad.jpg:
 * CPTAC-COAD, NCI Imaging Data Commons, CC BY 4.0), decoded in Node, for
 * building TIFF variants of it (other resolution tags, a pyramid, a macro
 * image) with buildPyramidalOmeTiff. Nothing here is drawn.
 */
import { readFileSync } from 'node:fs';
import { decodeRasterImage } from '../../src/lib/pathology/tilesources/raster';

export const REAL_SLIDE_PATH = 'examples/pathology/colon_he_cptac_coad.jpg';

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
    const img = await decodeRasterImage(new Uint8Array(readFileSync(REAL_SLIDE_PATH)), 'jpeg', 'example');
    const { width, height, rgba } = img;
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
