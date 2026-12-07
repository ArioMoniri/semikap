// Geometry for SAM in pathology mode. The encoder sees a square level-0 ROI
// resampled to its input size (1024 px for SAM 1/2); prompts placed on the
// slide in level-0 pixels have to be mapped into that frame.

import type { SamPrompt } from '../sam/types';

export interface Roi {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Square ROI of side `size` centred on (cx, cy), kept inside the slide and
 *  never larger than the slide's long edge. */
export function roiAround(
  cx: number,
  cy: number,
  size: number,
  slideW: number,
  slideH: number
): Roi {
  const side = Math.min(size, Math.max(slideW, slideH));
  const place = (c: number, extent: number) =>
    side >= extent ? 0 : Math.round(Math.max(0, Math.min(extent - side, c - side / 2)));
  return { x: place(cx, slideW), y: place(cy, slideH), width: side, height: side };
}

/** Level-0 prompts → encoder-frame prompts for a square `roi` encoded at
 *  `encodedSize` px. Points outside the ROI are dropped; boxes are clipped
 *  to it and dropped when nothing is left. Text prompts pass through. */
export function promptsToEncodedFrame(
  prompts: readonly SamPrompt[],
  roi: Roi,
  encodedSize: number
): SamPrompt[] {
  const sx = encodedSize / roi.width;
  const sy = encodedSize / roi.height;
  const mapX = (x: number) => (x - roi.x) * sx;
  const mapY = (y: number) => (y - roi.y) * sy;
  const out: SamPrompt[] = [];
  for (const p of prompts) {
    if (p.kind === 'point') {
      const x = mapX(p.xy[0]);
      const y = mapY(p.xy[1]);
      if (x < 0 || y < 0 || x > encodedSize || y > encodedSize) continue;
      out.push({ kind: 'point', xy: [x, y], label: p.label });
    } else if (p.kind === 'box') {
      const clip = (v: number) => Math.max(0, Math.min(encodedSize, v));
      const x0 = clip(mapX(Math.min(p.xyxy[0], p.xyxy[2])));
      const y0 = clip(mapY(Math.min(p.xyxy[1], p.xyxy[3])));
      const x1 = clip(mapX(Math.max(p.xyxy[0], p.xyxy[2])));
      const y1 = clip(mapY(Math.max(p.xyxy[1], p.xyxy[3])));
      if (x1 - x0 < 1 || y1 - y0 < 1) continue;
      out.push({ kind: 'box', xyxy: [x0, y0, x1, y1] });
    } else {
      out.push(p);
    }
  }
  return out;
}
