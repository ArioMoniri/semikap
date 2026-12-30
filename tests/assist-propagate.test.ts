/**
 * Propagation you can trust (#130): the walk that carries a kept mask to the
 * neighbouring slices, in each direction on its own, with a stand-in for
 * the model (a box prompt gives back that box, filled) on tiny hand-made
 * masks, so every slice's prompt and outcome is worked out by hand.
 */
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_AREA_FACTOR,
  directionText,
  pendingFrom,
  walkPropagation,
  withoutViewed,
  type Box,
  type ToCheck,
  type WalkDeps,
} from '../src/lib/assist/propagate';

const W = 20;
const H = 16;

/** A W x H mask, 1 inside the box (edges included). */
function boxMask(b: Box): Uint8Array {
  const m = new Uint8Array(W * H);
  for (let y = b.y0; y <= b.y1; y++) for (let x = b.x0; x <= b.x1; x++) m[x + W * y] = 1;
  return m;
}
const START: Box = { x0: 5, y0: 4, x1: 9, y1: 8 };

/**
 * The stand-in model: on each slice it gives back the prompt box, unless
 * `answers` says otherwise for that slice (a box, or 'empty'). Records each
 * slice's prompt box in the order asked.
 */
function model(answers: Record<number, Box | 'empty'> = {}, existing: Record<number, Box> = {}) {
  const asked: Array<{ index: number; box: Box }> = [];
  let stopAfter = Infinity;
  const deps: WalkDeps = {
    existing: (index) => (existing[index] ? boxMask(existing[index]!) : null),
    async segment(index, box) {
      asked.push({ index, box });
      if (asked.length >= stopAfter) cancelled = true;
      const a = answers[index];
      if (a === 'empty') return new Uint8Array(W * H);
      return boxMask(a ?? box);
    },
    cancelled: () => cancelled,
  };
  let cancelled = false;
  return {
    deps,
    asked,
    /** Cancel during the n-th call to the model (it still answers; nothing after it is asked). */
    cancelDuring(n: number) {
      stopAfter = n;
    },
  };
}

const input = (over: Partial<Parameters<typeof walkPropagation>[0]> = {}) => ({
  origin: 10,
  count: 30,
  radius: 5,
  width: W,
  height: H,
  start: boxMask(START),
  ...over,
});
const written = (r: Awaited<ReturnType<typeof walkPropagation>>) => r.planes.map((p) => p.index).sort((a, b) => a - b);

describe('the two directions are independent (#130 item 1)', () => {
  it('an empty mask at slice +3 ends that direction only: slices -1 to -5 are still filled', async () => {
    const m = model({ 13: 'empty' });
    const r = await walkPropagation(input(), m.deps);
    expect(written(r)).toEqual([5, 6, 7, 8, 9, 11, 12]);
    expect(r.directions[0]).toMatchObject({ dir: 1, written: [11, 12], stop: { reason: 'empty', slice: 13 } });
    expect(r.directions[1]).toMatchObject({ dir: -1, written: [9, 8, 7, 6, 5], stop: { reason: 'limit', slice: 5 } });
    // Slices 14 and 15 were never asked for.
    expect(m.asked.map((a) => a.index)).not.toContain(14);
    expect(r.total).toBe(8);
    expect(r.done).toBe(8);
  });

  it('a direction that starts at the edge of the volume has nothing to do; the other goes on', async () => {
    const m = model();
    const r = await walkPropagation(input({ origin: 0, radius: 3 }), m.deps);
    expect(written(r)).toEqual([1, 2, 3]);
    expect(r.directions[1]).toMatchObject({ written: [], stop: { reason: 'end', slice: null } });
    expect(r.directions[0]!.stop).toEqual({ reason: 'limit', slice: 3 });
  });

  it('reaching the last slice of the volume is said so', async () => {
    const r = await walkPropagation(input({ origin: 27, radius: 10 }), model().deps);
    expect(r.directions[0]!.stop).toEqual({ reason: 'end', slice: 29 });
  });
});

describe('each direction is prompted from its own previous slice (#130 item 2)', () => {
  it('the prompt box of each slice is the outline of the mask before it, that way', async () => {
    // Going up, the structure moves right by one pixel a slice; going down it narrows by one pixel a slice.
    const up = (k: number): Box => ({ x0: START.x0 + k, y0: START.y0, x1: START.x1 + k, y1: START.y1 });
    const down = (k: number): Box => ({ ...START, x1: START.x1 - k });
    const m = model({ 11: up(1), 12: up(2), 13: up(3), 9: down(1), 8: down(2) });
    await walkPropagation(input({ radius: 3 }), m.deps);
    const asked = (sign: number) => m.asked.filter((a) => Math.sign(a.index - 10) === sign).map((a) => [a.index, a.box]);
    expect(asked(1)).toEqual([
      [11, START],
      [12, up(1)],
      [13, up(2)],
    ]);
    expect(asked(-1)).toEqual([
      [9, START],
      [8, down(1)],
      [7, down(2)],
    ]);
  });
});

describe('a direction stops when the mask is empty or its area jumps (#130 item 3)', () => {
  it('stops where the area grows more than 3 times; that slice is not written', async () => {
    expect(DEFAULT_AREA_FACTOR).toBe(3);
    // 5 x 5 = 25 voxels; 9 x 9 = 81 is 3.24 times as much.
    const m = model({ 12: { x0: 3, y0: 2, x1: 11, y1: 10 } });
    const r = await walkPropagation(input({ radius: 4 }), m.deps);
    expect(r.directions[0]).toMatchObject({ written: [11], stop: { reason: 'area', slice: 12 } });
    expect(written(r)).not.toContain(12);
  });

  it('stops where the area shrinks to less than a third; within the factor it goes on', async () => {
    // 5 x 5 = 25 -> 3 x 3 = 9 (0.36, goes on) -> 1 x 2 = 2 (0.22, stops).
    const m = model({ 9: { x0: 6, y0: 5, x1: 8, y1: 7 }, 8: { x0: 7, y0: 6, x1: 7, y1: 7 } });
    const r = await walkPropagation(input({ radius: 4 }), m.deps);
    expect(r.directions[1]).toMatchObject({ written: [9], stop: { reason: 'area', slice: 8 } });
  });

  it('the factor is an option: with 4, the same jump goes on', async () => {
    const m = model({ 12: { x0: 3, y0: 2, x1: 11, y1: 10 } });
    const r = await walkPropagation(input({ radius: 4, areaFactor: 4 }), m.deps);
    expect(r.directions[0]!.written).toEqual([11, 12, 13, 14]);
  });

  it('says why each direction stopped, with the slice number the viewer shows', () => {
    expect(directionText({ dir: 1, written: [62, 63], drawn: [], stop: { reason: 'empty', slice: 60 } }, { count: 120, radius: 15, areaFactor: 3 })).toBe(
      'Towards slice 120: stopped at slice 61: nothing found.'
    );
    expect(directionText({ dir: -1, written: [], drawn: [], stop: { reason: 'area', slice: 40 } }, { count: 120, radius: 15, areaFactor: 3 })).toBe(
      'Towards slice 1: stopped at slice 41: the outline changed size more than 3 times.'
    );
    expect(directionText({ dir: 1, written: [1], drawn: [], stop: { reason: 'limit', slice: 25 } }, { count: 120, radius: 15, areaFactor: 3 })).toBe(
      'Towards slice 120: stopped at slice 26, 15 slices out.'
    );
    expect(directionText({ dir: 1, written: [1], drawn: [], stop: { reason: 'end', slice: 119 } }, { count: 120, radius: 15, areaFactor: 3 })).toBe(
      'Towards slice 120: reached the last slice.'
    );
    expect(directionText({ dir: -1, written: [], drawn: [], stop: { reason: 'end', slice: null } }, { count: 120, radius: 15, areaFactor: 3 })).toBe(
      'Towards slice 1: no slices that way.'
    );
    expect(directionText({ dir: -1, written: [3], drawn: [], stop: { reason: 'cancelled', slice: null } }, { count: 120, radius: 15, areaFactor: 3 })).toBe(
      'Towards slice 1: cancelled.'
    );
  });
});

describe('Cancel stops within one slice and keeps what is done (#130 item 4)', () => {
  it('the slice under way is the last one asked for; what was done is returned', async () => {
    const m = model();
    m.cancelDuring(3);
    const r = await walkPropagation(input(), m.deps);
    expect(m.asked).toHaveLength(3);
    expect(r.cancelled).toBe(true);
    expect(written(r)).toEqual([9, 11, 12]);
    expect(r.directions.map((d) => d.stop.reason)).toEqual(['cancelled', 'cancelled']);
  });

  it('a failing model ends the walk with its message; what was done is kept', async () => {
    const m = model();
    let n = 0;
    const deps: WalkDeps = {
      ...m.deps,
      async segment(index, box) {
        if (++n === 3) throw new Error('out of memory');
        return m.deps.segment(index, box);
      },
    };
    const r = await walkPropagation(input(), deps);
    expect(r.failed).toBe('out of memory');
    expect(written(r)).toEqual([9, 11]);
  });
});

describe('slices already drawn by hand are not overwritten (#130 item 5)', () => {
  it('a slice that holds the label is left as it is and prompts the slices after it', async () => {
    const drawn: Box = { x0: 2, y0: 2, x1: 7, y1: 6 };
    const m = model({}, { 12: drawn });
    const r = await walkPropagation(input({ radius: 4 }), m.deps);
    // 12 is never sent to the model, nor written.
    expect(m.asked.map((a) => a.index)).not.toContain(12);
    expect(written(r)).not.toContain(12);
    expect(r.directions[0]).toMatchObject({ written: [11, 13, 14], drawn: [12] });
    // 13 is prompted from the hand-drawn outline of 12.
    expect(m.asked.find((a) => a.index === 13)!.box).toEqual(drawn);
  });

  it('the area rule measures against the hand-drawn mask', async () => {
    // Drawn on 11: 2 x 2 = 4 voxels; the model's 5 x 5 = 25 on 12 is more than 3 times that.
    const m = model({ 12: START }, { 11: { x0: 5, y0: 4, x1: 6, y1: 5 } });
    const r = await walkPropagation(input({ radius: 3 }), m.deps);
    expect(r.directions[0]).toMatchObject({ written: [], drawn: [11], stop: { reason: 'area', slice: 12 } });
  });
});

describe('the slices to check (#130 item 7)', () => {
  const list: ToCheck = { segmentationId: 's', segmentIndex: 2, axis: 2, origin: 10, slices: [6, 7, 8, 9, 11, 12, 13] };

  it('a slice viewed leaves the list', () => {
    expect(withoutViewed(list, 12).slices).toEqual([6, 7, 8, 9, 11, 13]);
    expect(withoutViewed(list, 10)).toBe(list);
  });

  it('"from this slice on" is the pending slices from the one shown outward, that way', () => {
    expect(pendingFrom(list, 12)).toEqual([12, 13]);
    expect(pendingFrom(list, 8)).toEqual([6, 7, 8]);
    // From a slice that is no longer pending, the ones further out.
    expect(pendingFrom({ ...list, slices: [6, 7, 11, 13] }, 12)).toEqual([13]);
    // On the slice the mask was kept on, there is no "that way".
    expect(pendingFrom(list, 10)).toBeNull();
  });
});
