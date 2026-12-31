/**
 * Heatmaps on the slide (#287, PV5). A heatmap model's scores (0..1, stored
 * as 0..255) are drawn through a perceptual colour map, viridis: its
 * lightness rises steadily from 0 to 1, so a higher score always looks
 * lighter, in colour, in grey and under colour-vision deficiency. A colour
 * bar beside the slide says what the colours mean; the cursor readout gives
 * the score under it; a threshold hides lower scores on screen only.
 *
 * Display only: the stored score map, the exports and every number computed
 * from the run are the scores as the model gave them.
 */

/** Viridis at 0, 1/8, …, 1 (matplotlib's map, CC0). */
const VIRIDIS: readonly (readonly [number, number, number])[] = [
  [0x44, 0x01, 0x54],
  [0x47, 0x2d, 0x7b],
  [0x3b, 0x52, 0x8b],
  [0x2c, 0x72, 0x8e],
  [0x21, 0x91, 0x8c],
  [0x28, 0xae, 0x80],
  [0x5e, 0xc9, 0x62],
  [0xad, 0xdc, 0x30],
  [0xfd, 0xe7, 0x25],
];

/** The colour of a score in 0..1 (clamped), linear between the map's stops. */
export function heatColour(t: number): [number, number, number] {
  const v = Math.min(1, Math.max(0, Number.isFinite(t) ? t : 0)) * (VIRIDIS.length - 1);
  const i = Math.min(VIRIDIS.length - 2, Math.floor(v));
  const f = v - i;
  const a = VIRIDIS[i]!;
  const b = VIRIDIS[i + 1]!;
  return [0, 1, 2].map((k) => Math.round(a[k]! + (b[k]! - a[k]!) * f)) as [number, number, number];
}

/** The colour of each stored score 0..255, as r, g, b. */
const LUT: Uint8Array = (() => {
  const t = new Uint8Array(256 * 3);
  for (let s = 0; s < 256; s++) t.set(heatColour(s / 255), s * 3);
  return t;
})();

/** CSS gradient stops for the colour bar, low to high. */
export function colourBarGradient(): string {
  return `linear-gradient(to right, ${VIRIDIS.map((c, i) => `rgb(${c.join(' ')}) ${((i / (VIRIDIS.length - 1)) * 100).toFixed(1)}%`).join(', ')})`;
}

/** The stored byte a threshold starts at: scores of at least `threshold` are shown. */
export const thresholdByte = (threshold: number): number => Math.ceil(Math.min(1, Math.max(0, threshold)) * 255 - 1e-9);

/**
 * A heatmap's pixels for the overlay: each score in its viridis colour at
 * `alpha`, scores under `threshold` (0..1) clear. A score of 0 is clear too:
 * the model saw nothing there (or the pixel is outside what it read).
 */
export function heatmapToRgba(buffer: Uint8Array, threshold = 0, alpha = 200): Uint8ClampedArray {
  const out = new Uint8ClampedArray(buffer.length * 4);
  const from = Math.max(1, thresholdByte(threshold));
  for (let i = 0; i < buffer.length; i++) {
    const s = buffer[i]!;
    if (s < from) continue;
    out[i * 4] = LUT[s * 3]!;
    out[i * 4 + 1] = LUT[s * 3 + 1]!;
    out[i * 4 + 2] = LUT[s * 3 + 2]!;
    out[i * 4 + 3] = alpha;
  }
  return out;
}

/** A run's score map: its buffer, its size and the level-0 region it covers. */
export interface ScoreMap {
  buffer: Uint8Array;
  resultWidth: number;
  resultHeight: number;
  roi: { x: number; y: number; width: number; height: number };
}

/** The score (0..1) at a level-0 pixel, or null outside the region the run covered. */
export function scoreAt(map: ScoreMap, x: number, y: number): number | null {
  const { roi } = map;
  if (!(roi.width > 0 && roi.height > 0)) return null;
  const rx = Math.floor(((x - roi.x) * map.resultWidth) / roi.width);
  const ry = Math.floor(((y - roi.y) * map.resultHeight) / roi.height);
  if (rx < 0 || ry < 0 || rx >= map.resultWidth || ry >= map.resultHeight) return null;
  return map.buffer[ry * map.resultWidth + rx]! / 255;
}

/** "0.73": a score as the readout and the colour bar give it. */
export const scoreText = (s: number): string => s.toFixed(2);
