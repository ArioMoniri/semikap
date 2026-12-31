/**
 * The patch grid an encoder reads a slide region on (issue #373): square
 * patches of the encoder's input size at the encoder's µm/px, laid edge to
 * edge over the region, each with its level-0 footprint. Patches that are
 * almost all bare glass can be dropped before they are embedded.
 */

import type { MppPair, PathologyROI } from '../../../types';

export interface PatchCell {
  /** Column and row in the grid. */
  col: number;
  row: number;
  /** Level-0 footprint. */
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PatchGrid {
  cols: number;
  rows: number;
  /** Level-0 size of one patch on each axis. */
  stepX: number;
  stepY: number;
  roi: PathologyROI;
  cells: PatchCell[];
}

/**
 * Patches of `size` px at `encoderMpp` over `roi`. The last row and column
 * may run past the region; the reader pads them. Refuses grids larger than
 * `maxPatches` (the caller says to zoom in).
 */
export function patchGrid(roi: PathologyROI, slideMpp: MppPair, encoderMpp: number, size: number, maxPatches = 20000): PatchGrid {
  if (!(encoderMpp > 0) || !(slideMpp.x > 0) || !(slideMpp.y > 0)) throw new Error('The slide and the encoder need a scan resolution (µm/px).');
  const stepX = (size * encoderMpp) / slideMpp.x;
  const stepY = (size * encoderMpp) / slideMpp.y;
  const cols = Math.max(1, Math.ceil(roi.width / stepX - 1e-9));
  const rows = Math.max(1, Math.ceil(roi.height / stepY - 1e-9));
  if (cols * rows > maxPatches) {
    throw new Error(`The region holds ${cols * rows} patches at the encoder's ${encoderMpp} µm/px, over the ${maxPatches} limit. Zoom in and use the region on screen.`);
  }
  const cells: PatchCell[] = [];
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) cells.push({ col, row, x: roi.x + col * stepX, y: roi.y + row * stepY, width: stepX, height: stepY });
  }
  return { cols, rows, stepX, stepY, roi, cells };
}

/**
 * Share of a patch's pixels that look like tissue: not near-white and not
 * near-grey (saturation above 0.07 or brightness below 0.8, the usual HSV
 * thresholds for H&E). Transparent pixels (outside the slide) count as glass.
 */
export function tissueShare(rgba: Uint8ClampedArray | Uint8Array): number {
  let tissue = 0;
  const n = rgba.length / 4;
  for (let i = 0; i < rgba.length; i += 4) {
    if (rgba[i + 3]! < 128) continue;
    const r = rgba[i]!;
    const g = rgba[i + 1]!;
    const b = rgba[i + 2]!;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const sat = max === 0 ? 0 : (max - min) / max;
    if (sat > 0.07 || max < 204) tissue++;
  }
  return n ? tissue / n : 0;
}

/** Indices of the cells whose footprint centre lies in `rect` (level 0). */
export function cellsIn(cells: readonly PatchCell[], rect: PathologyROI): number[] {
  const out: number[] = [];
  cells.forEach((c, i) => {
    const cx = c.x + c.width / 2;
    const cy = c.y + c.height / 2;
    if (cx >= rect.x && cy >= rect.y && cx < rect.x + rect.width && cy < rect.y + rect.height) out.push(i);
  });
  return out;
}
