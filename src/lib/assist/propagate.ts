/**
 * Propagation you can trust (#130): carrying a kept mask to the
 * neighbouring slices of its plane, the walk itself, apart from the viewer
 * and the model (the SAM session, lib/sam/annotate-session.ts, gives it
 * both).
 *
 * - The two directions go on alternately, each on its own: each slice is
 *   prompted with the outline (bounding box) of the mask on the slice before
 *   it, that way, and a direction that ends does not end the other.
 * - A direction stops when the mask comes back empty, or when its area
 *   changes by more than a factor (default 3) from the slice before; that
 *   slice is not written. It also stops at the edge of the volume or at the
 *   radius asked for.
 * - A slice that already holds the label (drawn by hand, or kept before) is
 *   not sent to the model nor written: it becomes the prompt, and the area
 *   to measure against, for the slices after it.
 * - Cancel is read between slices: the slice under way is finished and
 *   kept, nothing after it is asked for.
 *
 * Also the list of slices "to check" a run leaves: each slice leaves it once
 * it has been on screen for a moment, and "Remove from this slice on" takes
 * the ones from the slice shown outward.
 */
import type { VoxelAxis } from '../ohif/planes';

export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export type Direction = 1 | -1;

/** A direction stops when the mask's area grows or shrinks by more than this from the slice before. */
export const DEFAULT_AREA_FACTOR = 3;

/**
 * Why a direction stopped: `empty` the mask came back empty, `area` its area
 * jumped, `end` the edge of the volume, `limit` the radius asked for,
 * `cancelled` Cancel, `failed` the model failed.
 */
export type StopReason = 'empty' | 'area' | 'end' | 'limit' | 'cancelled' | 'failed';

export interface DirectionResult {
  dir: Direction;
  /** Slices written that way, in the order they were done. */
  written: number[];
  /** Slices that way that already held the label, left as they were. */
  drawn: number[];
  /** Where it stopped: the slice that ended it (empty, area), the last one looked at (end, limit), or null. */
  stop: { reason: StopReason; slice: number | null };
}

export interface WalkInput {
  /** The slice the mask is on. */
  origin: number;
  /** Slices along the plane's axis. */
  count: number;
  /** How far to go each way, at most. */
  radius: number;
  width: number;
  height: number;
  /** The mask on the origin slice (1 inside). */
  start: Uint8Array;
  areaFactor?: number;
}

export interface WalkDeps {
  /** The label already on a slice (1 where it is), or null when the slice holds none of it. */
  existing(index: number): Uint8Array | null;
  /** The model's mask for a slice from a box prompt; null when the run was stopped meanwhile. */
  segment(index: number, box: Box): Promise<Uint8Array | null>;
  /** Read between slices. */
  cancelled(): boolean;
  /** After each slice looked at: slices done of the total (which drops as a direction ends). */
  progress?(done: number, total: number): void;
}

export interface WalkResult {
  /** The masks to write, in the order they were made. */
  planes: { index: number; mask: Uint8Array }[];
  /** Going to higher slice numbers, then to lower. */
  directions: [DirectionResult, DirectionResult];
  done: number;
  total: number;
  cancelled: boolean;
  failed: string | null;
}

/** The bounding box of a mask's voxels, or null when it has none. */
export function bboxOfMask(mask: ArrayLike<number>, width: number, height: number): Box | null {
  let x0 = width;
  let y0 = height;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      if (mask[row + x] !== 0) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  return x1 < 0 ? null : { x0, y0, x1, y1 };
}

const areaOf = (mask: ArrayLike<number>) => {
  let n = 0;
  for (let i = 0; i < mask.length; i++) if (mask[i] !== 0) n++;
  return n;
};

/** Carry `input.start` to the neighbouring slices (see the module comment). */
export async function walkPropagation(input: WalkInput, deps: WalkDeps): Promise<WalkResult> {
  const factor = input.areaFactor ?? DEFAULT_AREA_FACTOR;
  const startBox = bboxOfMask(input.start, input.width, input.height);
  const startArea = areaOf(input.start);
  const ways = ([1, -1] as const).map((dir) => {
    const slices: number[] = [];
    for (let r = 1; r <= input.radius; r++) {
      const z = input.origin + dir * r;
      if (z < 0 || z >= input.count) break;
      slices.push(z);
    }
    const result: DirectionResult = { dir, written: [], drawn: [], stop: { reason: 'end', slice: null } };
    return { dir, slices, next: 0, box: startBox, area: startArea, ended: slices.length === 0 || !startBox, result };
  });
  const planes: WalkResult['planes'] = [];
  let total = ways.reduce((n, w) => n + (w.ended ? 0 : w.slices.length), 0);
  let done = 0;
  let cancelled = false;
  let failed: string | null = null;

  const end = (w: (typeof ways)[number], reason: StopReason, slice: number | null) => {
    w.ended = true;
    w.result.stop = { reason, slice };
    total -= w.slices.length - w.next;
  };

  walk: while (ways.some((w) => !w.ended)) {
    for (const w of ways) {
      if (w.ended) continue;
      if (deps.cancelled()) {
        cancelled = true;
        break walk;
      }
      const z = w.slices[w.next]!;
      w.next++;
      const drawn = deps.existing(z);
      const drawnBox = drawn ? bboxOfMask(drawn, input.width, input.height) : null;
      if (drawn && drawnBox) {
        w.result.drawn.push(z);
        w.box = drawnBox;
        w.area = areaOf(drawn);
      } else {
        let mask: Uint8Array | null;
        try {
          mask = await deps.segment(z, w.box!);
        } catch (e) {
          failed = (e as Error).message;
          done++;
          break walk;
        }
        if (!mask) {
          cancelled = true;
          break walk;
        }
        const area = areaOf(mask);
        const box = area ? bboxOfMask(mask, input.width, input.height) : null;
        if (!box) {
          end(w, 'empty', z);
        } else if (area > w.area * factor || area * factor < w.area) {
          end(w, 'area', z);
        } else {
          planes.push({ index: z, mask });
          w.result.written.push(z);
          w.box = box;
          w.area = area;
        }
      }
      done++;
      if (!w.ended && w.next >= w.slices.length) {
        const atEdge = z === 0 || z === input.count - 1;
        end(w, atEdge ? 'end' : 'limit', z);
      }
      deps.progress?.(done, total);
    }
  }
  for (const w of ways) {
    if (!w.ended) {
      w.ended = true;
      w.result.stop = { reason: failed ? 'failed' : 'cancelled', slice: null };
    }
  }
  return { planes, directions: [ways[0]!.result, ways[1]!.result], done, total, cancelled, failed };
}

/** One direction's outcome in a sentence, with slice numbers as the viewer shows them (from 1). */
export function directionText(d: DirectionResult, o: { count: number; radius: number; areaFactor: number }): string {
  const toward = `Towards slice ${d.dir === 1 ? o.count : 1}`;
  const at = d.stop.slice === null ? '' : `slice ${d.stop.slice + 1}`;
  switch (d.stop.reason) {
    case 'empty':
      return `${toward}: stopped at ${at}: nothing found.`;
    case 'area':
      return `${toward}: stopped at ${at}: the outline changed size more than ${o.areaFactor} times.`;
    case 'limit':
      return `${toward}: stopped at ${at}, ${o.radius} slices out.`;
    case 'end':
      return d.stop.slice === null ? `${toward}: no slices that way.` : `${toward}: reached the last slice.`;
    case 'cancelled':
      return `${toward}: cancelled.`;
    case 'failed':
      return `${toward}: stopped, the model failed.`;
  }
}

/** Slices a run wrote, to look at: marked "to check" on the slice map until each is seen. */
export interface ToCheck {
  segmentationId: string;
  segmentIndex: number;
  axis: VoxelAxis;
  /** The slice the mask was carried from. */
  origin: number;
  /** Pending slices, in increasing order. */
  slices: number[];
}

/** The list without a slice once it has been on screen long enough (the same list when it was not pending). */
export function withoutViewed(list: ToCheck, index: number): ToCheck {
  return list.slices.includes(index) ? { ...list, slices: list.slices.filter((s) => s !== index) } : list;
}

/**
 * "Remove from this slice on": the pending slices from `current` outward, on
 * the side of the origin `current` is on. Null on the origin slice itself.
 */
export function pendingFrom(list: ToCheck, current: number): number[] | null {
  if (current === list.origin) return null;
  const dir = Math.sign(current - list.origin);
  return list.slices.filter((s) => (s - current) * dir >= 0);
}
