/**
 * Messages between the viewer and the cell worker (#369). The viewer sends
 * the canvas once, layers as they come, and a view per frame; the worker
 * draws the latest view it has and answers with what it drew.
 */
import type { CellFrame, CellStyle } from './cell-gl';
import type { CellPart } from './cell-markers';
import type { Affine } from './view-transform';

export type CellRequest =
  | { type: 'init'; canvas: OffscreenCanvas }
  | { type: 'layer'; key: string; cells: CellPart | null; style?: CellStyle }
  | { type: 'visible'; key: string; visible: boolean }
  | { type: 'draw'; seq: number; m: Affine; w: number; h: number; bw: number; bh: number };

export type CellReply =
  /** The context is made (or not: `ok` false) and how long that took, ms. */
  | { type: 'ready'; ok: boolean; contextMs: number }
  | { type: 'uploaded' }
  | { type: 'failed' }
  | ({ type: 'drawn'; seq: number } & CellFrame);

/** The buffers of a cell part, handed to the worker without a copy. */
export function cellPartBuffers(c: CellPart): ArrayBuffer[] {
  const all = [c.points.xy, c.points.start, c.points.classes, ...c.counts.levels.map((l) => l.counts)]
    .filter((a): a is NonNullable<typeof a> => a !== null)
    .map((a) => a.buffer as ArrayBuffer);
  return [...new Set(all)];
}
