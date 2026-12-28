import { describe, expect, it } from 'vitest';
import {
  ORIENTATIONS,
  UPRIGHT,
  applyAffine,
  invertAffine,
  mirror,
  orientationText,
  osdRotation,
  turn,
  viewTransform,
  type Affine,
  type Orientation,
  type ViewGeometry,
} from '../src/lib/pathology/view-transform';

// Pure maths on numbers: hand-computed ground truth on a tiny geometry,
// then properties over many points for all 8 states and 3 zoom levels.

/** A 1000 × 600 viewer, rotated and mirrored about its centre, as OpenSeadragon does. */
const geometry = (scale: number): ViewGeometry => ({
  scale,
  originX: 120,
  originY: -40,
  pivotX: 500,
  pivotY: 300,
  mirrorX: 500,
});

const ZOOMS = [0.05, 1, 8];

/** A small deterministic generator, so a failure reproduces. */
function points(n: number): Array<[number, number]> {
  let s = 12345;
  const next = () => {
    s = (s * 1103515245 + 12345) % 2 ** 31;
    return s / 2 ** 31;
  };
  return Array.from({ length: n }, () => [next() * 100_000 - 2000, next() * 60_000 - 2000]);
}

const linear = (m: Affine, v: [number, number]): [number, number] => [
  m.a * v[0] + m.c * v[1],
  m.b * v[0] + m.d * v[1],
];

describe('the view transform', () => {
  it('has 8 states: 4 quarter turns, each also mirrored', () => {
    expect(ORIENTATIONS).toHaveLength(8);
    const keys = new Set(ORIENTATIONS.map((o) => `${o.rotation}/${o.mirrored}`));
    expect(keys.size).toBe(8);
  });

  it('upright is scale then shift', () => {
    const m = viewTransform(geometry(2), UPRIGHT);
    expect(applyAffine(m, 0, 0)).toEqual([120, -40]);
    expect(applyAffine(m, 10, 5)).toEqual([140, -30]);
  });

  it('turns clockwise on screen: slide right points down after 90°', () => {
    const g = geometry(2);
    const cases: Array<[Orientation, [number, number], [number, number]]> = [
      // [state, screen direction of slide +x, of slide +y]
      [{ rotation: 0, mirrored: false }, [2, 0], [0, 2]],
      [{ rotation: 90, mirrored: false }, [0, 2], [-2, 0]],
      [{ rotation: 180, mirrored: false }, [-2, 0], [0, -2]],
      [{ rotation: 270, mirrored: false }, [0, -2], [2, 0]],
      // Mirrored: left and right swap first, then the turn.
      [{ rotation: 0, mirrored: true }, [-2, 0], [0, 2]],
      [{ rotation: 90, mirrored: true }, [0, -2], [-2, 0]],
      [{ rotation: 180, mirrored: true }, [2, 0], [0, -2]],
      [{ rotation: 270, mirrored: true }, [0, 2], [2, 0]],
    ];
    for (const [o, ex, ey] of cases) {
      const m = viewTransform(g, o);
      const label = orientationText(o);
      expect(linear(m, [1, 0]).map((v) => v + 0), label).toEqual(ex);
      expect(linear(m, [0, 1]).map((v) => v + 0), label).toEqual(ey);
    }
  });

  it('keeps the slide point under the centre at the centre in every state', () => {
    for (const scale of ZOOMS) {
      const g = geometry(scale);
      const cx = (g.pivotX - g.originX) / scale;
      const cy = (g.pivotY - g.originY) / scale;
      for (const o of ORIENTATIONS) {
        const [x, y] = applyAffine(viewTransform(g, o), cx, cy);
        expect(x).toBeCloseTo(g.pivotX, 9);
        expect(y).toBeCloseTo(g.pivotY, 9);
      }
    }
  });

  it('maps back exactly: inverse(transform(p)) = p for all 8 states at 3 zooms', () => {
    const pts = points(500);
    for (const scale of ZOOMS) {
      for (const o of ORIENTATIONS) {
        const m = viewTransform(geometry(scale), o);
        const inv = invertAffine(m);
        for (const [x, y] of pts) {
          const [sx, sy] = applyAffine(m, x, y);
          const [bx, by] = applyAffine(inv, sx, sy);
          expect(Math.abs(bx - x), `${orientationText(o)} @${scale}`).toBeLessThan(1e-7);
          expect(Math.abs(by - y), `${orientationText(o)} @${scale}`).toBeLessThan(1e-7);
          // And the other way round, from a screen point.
          const [lx, ly] = applyAffine(inv, x * 0.01, y * 0.01);
          const [rx, ry] = applyAffine(m, lx, ly);
          expect(Math.abs(rx - x * 0.01)).toBeLessThan(1e-7);
          expect(Math.abs(ry - y * 0.01)).toBeLessThan(1e-7);
        }
      }
    }
  });

  it('keeps lengths: a ruler reads the same in every state', () => {
    const pts = points(200);
    for (const scale of ZOOMS) {
      for (const o of ORIENTATIONS) {
        const m = viewTransform(geometry(scale), o);
        for (let i = 1; i < pts.length; i++) {
          const [a, b] = [pts[i - 1]!, pts[i]!];
          const sa = applyAffine(m, ...a);
          const sb = applyAffine(m, ...b);
          const screen = Math.hypot(sb[0] - sa[0], sb[1] - sa[1]);
          expect(screen / scale).toBeCloseTo(Math.hypot(b[0] - a[0], b[1] - a[1]), 6);
        }
      }
    }
  });

  it('keeps lengths with non-square pixels (4 × 8 µm): the same screen line, turned with the view, reads the same', () => {
    // A ruler is measured in level-0 pixels, then scaled by mpp x and y per
    // axis (#282). Turn the view and move the screen line with it: the
    // inverse gives the same slide pixels, so the same µm.
    const mpp = { x: 4, y: 8 };
    const um = (p: [number, number], q: [number, number]) =>
      Math.hypot((q[0] - p[0]) * mpp.x, (q[1] - p[1]) * mpp.y);
    const c: [number, number] = [500, 300];
    const move = (p: [number, number], o: Orientation): [number, number] => {
      let v: [number, number] = [p[0] - c[0], p[1] - c[1]];
      if (o.mirrored) v = [-v[0], v[1]];
      for (let i = 0; i < o.rotation / 90; i++) v = [-v[1], v[0]];
      return [c[0] + v[0], c[1] + v[1]];
    };
    const a: [number, number] = [620, 210];
    const b: [number, number] = [380, 455];
    for (const scale of ZOOMS) {
      const up = invertAffine(viewTransform(geometry(scale), UPRIGHT));
      const want = um(applyAffine(up, ...a), applyAffine(up, ...b));
      for (const o of ORIENTATIONS) {
        const inv = invertAffine(viewTransform(geometry(scale), o));
        const got = um(applyAffine(inv, ...move(a, o)), applyAffine(inv, ...move(b, o)));
        expect(got / want, `${orientationText(o)} @${scale}`).toBeCloseTo(1, 9);
      }
    }
  });

  it('mirrors only when mirrored (determinant sign)', () => {
    for (const o of ORIENTATIONS) {
      const m = viewTransform(geometry(1), o);
      expect(Math.sign(m.a * m.d - m.b * m.c), orientationText(o)).toBe(o.mirrored ? -1 : 1);
    }
  });

  it('turn always turns clockwise on screen, mirrored or not', () => {
    const cw = (v: [number, number]): [number, number] => [-v[1], v[0]];
    for (const o of ORIENTATIONS) {
      const before = viewTransform(geometry(1), o);
      const after = viewTransform(geometry(1), turn(o, 1));
      for (const v of [[1, 0], [0, 1]] as Array<[number, number]>) {
        const want = cw(linear(before, v));
        const got = linear(after, v);
        expect(got[0] + 0, orientationText(o)).toBe(want[0] + 0);
        expect(got[1] + 0, orientationText(o)).toBe(want[1] + 0);
      }
      // The view state (the label's wording hint aside).
      const state = (x: Orientation) => ({ rotation: x.rotation, mirrored: x.mirrored });
      expect(state(turn(turn(o, 1), -1))).toEqual(state(o));
      expect(state(turn(turn(turn(turn(o, 1), 1), 1), 1))).toEqual(state(o));
      expect(state(mirror(mirror(o)))).toEqual(state(o));
    }
  });

  it('mirror swaps left and right on screen, whatever the turn', () => {
    for (const o of ORIENTATIONS) {
      const before = viewTransform(geometry(1), o);
      const after = viewTransform(geometry(1), mirror(o));
      for (const v of [[1, 0], [0, 1]] as Array<[number, number]>) {
        const b = linear(before, v);
        const a = linear(after, v);
        expect(a[0] + 0).toBe(-b[0] + 0);
        expect(a[1] + 0).toBe(b[1] + 0);
      }
    }
  });

  it('gives OpenSeadragon the turn before its mirror', () => {
    // OpenSeadragon turns the view, then mirrors the drawn canvas: on a
    // mirrored view its angle runs the other way.
    expect(osdRotation({ rotation: 90, mirrored: false })).toBe(90);
    expect(osdRotation({ rotation: 90, mirrored: true })).toBe(270);
    expect(osdRotation({ rotation: 0, mirrored: true })).toBe(0);
  });

  it('says the state in plain words', () => {
    expect(orientationText(UPRIGHT)).toBe('Upright');
    expect(orientationText({ rotation: 90, mirrored: false })).toBe('Turned 90° clockwise');
    expect(orientationText({ rotation: 270, mirrored: true })).toBe('Mirrored, then turned 90° anticlockwise');
    expect(orientationText({ rotation: 270, mirrored: true, mirroredLast: true })).toBe('Turned 90° clockwise, then mirrored');
    expect(orientationText({ rotation: 0, mirrored: true })).toBe('Mirrored');
  });
});

// UI test round 2, finding 7: turning right once and then mirroring was
// labelled "Turned 270°, mirrored". The state is right (mirror-then-turn
// 270° is the same view); the label must say what was done, in that order,
// with a direction, and must describe exactly the view on screen.
describe('the orientation label', () => {
  type Step = ']' | '[' | 'm';
  const apply = (o: Orientation, s: Step): Orientation => (s === 'm' ? mirror(o) : turn(o, s === ']' ? 1 : -1));
  const run = (steps: Step[]) => steps.reduce(apply, UPRIGHT);
  /** The steps a label says were taken, in its order. */
  const stepsOf = (label: string): Step[] => {
    if (label === 'Upright') return [];
    const out: Step[] = [];
    for (const part of label.split(', then ')) {
      const p = part.replace(/^Mirrored$/, 'mirrored').replace(/^then /, '');
      if (/^mirrored$/i.test(p)) out.push('m');
      else if (/^(Turned|turned) 90° clockwise$/.test(p)) out.push(']');
      else if (/^(Turned|turned) 90° anticlockwise$/.test(p)) out.push('[');
      else if (/^(Turned|turned) 180°$/.test(p)) out.push(']', ']');
      else throw new Error(`label part not understood: "${part}" in "${label}"`);
    }
    return out;
  };
  const same = (a: Orientation, b: Orientation) => a.rotation === b.rotation && a.mirrored === b.mirrored;

  it('says what was done, in order: turn right then mirror; mirror then turn right', () => {
    expect(orientationText(run([']', 'm']))).toBe('Turned 90° clockwise, then mirrored');
    expect(orientationText(run(['m', ']']))).toBe('Mirrored, then turned 90° clockwise');
    expect(orientationText(run([']']))).toBe('Turned 90° clockwise');
    expect(orientationText(run(['[']))).toBe('Turned 90° anticlockwise');
    expect(orientationText(run([']', ']']))).toBe('Turned 180°');
    expect(orientationText(run(['m']))).toBe('Mirrored');
    expect(orientationText(UPRIGHT)).toBe('Upright');
  });

  it('describes exactly the view on screen, for all 8 turn and mirror states reached either way', () => {
    // Every state, reached with the mirror last and with a turn last.
    const seen = new Map<string, Set<string>>();
    const steps: Step[] = [']', '[', 'm'];
    const sequences: Step[][] = [[]];
    for (let len = 1; len <= 5; len++) for (const s of sequences.filter((q) => q.length === len - 1)) for (const x of steps) sequences.push([...s, x]);
    for (const seq of sequences) {
      const o = run(seq);
      const label = orientationText(o);
      expect(label).not.toMatch(/270/);
      // Replaying the label gives the same state, so the same transform and readout.
      const replay = run(stepsOf(label));
      expect(same(replay, o), `${seq.join('')} → "${label}"`).toBe(true);
      for (const scale of ZOOMS) expect(viewTransform(geometry(scale), replay)).toEqual(viewTransform(geometry(scale), o));
      const key = `${o.rotation}/${o.mirrored}`;
      if (!seen.has(key)) seen.set(key, new Set());
      seen.get(key)!.add(label);
    }
    expect([...seen.keys()].sort()).toEqual(ORIENTATIONS.map((o) => `${o.rotation}/${o.mirrored}`).sort());
    // A mirrored, turned view is worded both ways, depending on which step came last.
    expect([...seen.get('270/true')!].sort()).toEqual(['Mirrored, then turned 90° anticlockwise', 'Turned 90° clockwise, then mirrored']);
    expect([...seen.get('90/true')!].sort()).toEqual(['Mirrored, then turned 90° clockwise', 'Turned 90° anticlockwise, then mirrored']);
    expect([...seen.get('180/true')!].sort()).toEqual(['Mirrored, then turned 180°', 'Turned 180°, then mirrored']);
  });
});
