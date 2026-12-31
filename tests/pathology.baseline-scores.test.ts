/**
 * Biomarker scores from cells (#C3): each formula on counts worked by hand,
 * the hotspot search on point sets with a known best circle, the scores of
 * the built-in cells on real IHC crops against the annotated cells
 * (LyNSeC, CC BY 4.0), and the saved score file read by a study's score
 * reader on a scored plan's scale.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { NUCLEI_DEFAULTS } from '../src/lib/pathology/baseline/nuclei';
import {
  allred,
  allredProportion,
  cellsFromGeoJson,
  circleOf,
  hotspot,
  hScore,
  ki67Index,
  membraneScore,
  mitosesPerArea,
  pdl1Scores,
  slideScoreCsv,
  type ScoreCell,
} from '../src/lib/pathology/baseline/scores';
import { cellsGeoJson, runCells } from '../src/lib/pathology/baseline/cells-run';
import { cellsOverlay, segmentNuclei } from '../src/lib/pathology/baseline/nuclei';
import { parseSlideScores } from '../src/lib/pathology/eval/slide-scores';
import { readPatch, type LynsecMeta } from './helpers/lynsec';

const cell = (bin: ScoreCell['bin'], more: Partial<ScoreCell> = {}): ScoreCell => ({ x: 0, y: 0, bin, ...more });
const many = (n: number, bin: ScoreCell['bin'], more: Partial<ScoreCell> = {}) => Array.from({ length: n }, () => cell(bin, more));

describe('formulas, by hand', () => {
  it('Ki-67: positive over counted tumour nuclei; excluded and non-tumour cells left out', () => {
    const k = ki67Index([...many(30, 0), ...many(10, 1), ...many(5, 3), ...many(4, null), ...many(7, 2, { kind: 'lymphocyte' })]);
    expect(k.index).toEqual({ numerator: 15, denominator: 45, percent: (100 * 15) / 45 });
    expect(k.excluded).toBe(4);
    expect(ki67Index([]).index.percent).toBeNull();
  });

  it('H-score: 1 × %1+ + 2 × %2+ + 3 × %3+', () => {
    // 40 cells: 10 at 0, 10 at 1+, 10 at 2+, 10 at 3+: 25 + 50 + 75 = 150.
    const h = hScore([...many(10, 0), ...many(10, 1), ...many(10, 2), ...many(10, 3), ...many(3, null)]);
    expect(h.value).toBeCloseTo(150, 10);
    expect(h.bins).toEqual([10, 10, 10, 10]);
    expect(hScore(many(5, 3)).value).toBe(300);
    expect(hScore(many(5, null)).value).toBeNull();
  });

  it('Allred: the proportion boundaries and the intensity of positive cells', () => {
    expect([0, 0.005, 0.01, 0.1, 0.1001, 1 / 3, 0.34, 2 / 3, 0.67, 1].map(allredProportion)).toEqual([0, 1, 2, 2, 3, 3, 4, 4, 5, 5]);
    // 50% positive (PS 4), positives at 1+, 2+, 2+, 3+: mean 2 (IS 2), total 6.
    const a = allred([...many(4, 0), cell(1), cell(2), cell(2), cell(3)]);
    expect([a.proportion, a.intensity, a.total]).toEqual([4, 2, 6]);
    expect(allred(many(9, 0)).total).toBe(0);
  });

  it('membrane: 3+, 2+, 1+, ultralow and null, at the 10% boundary', () => {
    const neg = (n: number) => many(n, 0, { ringComplete: 0 });
    // 11 of 100 complete intense: 3+.
    expect(membraneScore([...many(11, 3, { ringComplete: 0.95 }), ...neg(89)]).category).toBe('3+');
    // Exactly 10 of 100 is not over 10%: the next rule (complete weak/moderate, none) then incomplete.
    const ten = membraneScore([...many(10, 3, { ringComplete: 0.95 }), ...neg(90)]);
    expect(ten.category).toBe('0');
    expect(ten.zero).toBe('ultralow');
    expect(membraneScore([...many(20, 2, { ringComplete: 0.92 }), ...neg(80)]).category).toBe('2+');
    const one = membraneScore([...many(15, 1, { ringComplete: 0.4 }), ...neg(85)]);
    expect([one.category, one.low]).toEqual(['1+', true]);
    const ul = membraneScore([...many(5, 1, { ringComplete: 0.4 }), ...neg(95)]);
    expect([ul.category, ul.zero, ul.low]).toEqual(['0', 'ultralow', false]);
    expect(membraneScore(neg(50)).zero).toBe('null');
  });

  it('TPS and CPS, with the cap at 100', () => {
    const cells = [...many(40, 1), ...many(60, 0), ...many(30, 2, { kind: 'lymphocyte' }), ...many(10, 1, { kind: 'macrophage' }), ...many(5, 1, { kind: 'other' })];
    const s = pdl1Scores(cells);
    expect(s.tps.percent).toBe(40);
    expect(s.cps).toBe(80);
    expect(pdl1Scores([...many(10, 1), ...many(20, 1, { kind: 'lymphocyte' })]).cps).toBe(100);
    expect(pdl1Scores(many(3, 1, { kind: 'lymphocyte' })).cps).toBeNull();
  });

  it('mitoses per mm² in a fixed-area circle and over an area', () => {
    const mpp = { x: 0.25, y: 0.25 };
    const c = circleOf(1000, 1000, 1.96, mpp);
    // Radius sqrt(1.96e6 / π) = 789.9 µm = 3159.5 px.
    expect(c.rx).toBeCloseTo(Math.sqrt(1.96e6 / Math.PI) / 0.25, 6);
    const pts = [{ x: 1000, y: 1000 }, { x: 1000 + 3150, y: 1000 }, { x: 1000 + 3170, y: 1000 }];
    const m = mitosesPerArea(pts, c, 0);
    expect([m.count, m.areaMm2]).toEqual([2, 1.96]);
    expect(m.perMm2).toBeCloseTo(2 / 1.96, 10);
    expect(mitosesPerArea(pts, null, 3).perMm2).toBe(1);
  });
});

describe('hotspot', () => {
  it('finds the densest fixed-area circle of positive points', () => {
    const mpp = { x: 1, y: 1 };
    // 1 mm² circle: radius 564 µm. A cluster of 30 positives about (5000, 2000), 20 scattered elsewhere.
    const pts: { x: number; y: number; pos: boolean }[] = [];
    for (let i = 0; i < 30; i++) pts.push({ x: 5000 + 200 * Math.cos(i), y: 2000 + 200 * Math.sin(i * 1.3), pos: true });
    for (let i = 0; i < 20; i++) pts.push({ x: 500 + 450 * i, y: 6000, pos: true });
    for (let i = 0; i < 40; i++) pts.push({ x: 5000 + 300 * Math.sin(i), y: 2000 + 300 * Math.cos(i), pos: false });
    const h = hotspot(pts, (i) => pts[i]!.pos, 1, mpp, { x: 0, y: 0, width: 10000, height: 8000 })!;
    expect(h.count).toBe(30);
    expect(h.total).toBeGreaterThanOrEqual(30);
    expect(h.total).toBeLessThanOrEqual(70);
    expect(Math.hypot(h.circle.cx - 5000, h.circle.cy - 2000)).toBeLessThan(400);
    expect(hotspot(pts, () => false, 1, mpp, { x: 0, y: 0, width: 10, height: 10 })).toBeNull();
  });

  it('is an ellipse in pixels on a slide whose pixels are not square', () => {
    const c = circleOf(0, 0, 1, { x: 0.5, y: 1 });
    expect(c.rx / c.ry).toBeCloseTo(2, 10);
  });
});

describe('imported cell files', () => {
  it('reads classes, bins, kinds and exclusions, and skips what it cannot place', () => {
    const fc = {
      type: 'FeatureCollection',
      features: [
        { type: 'Feature', geometry: { type: 'Point', coordinates: [10, 20] }, properties: { classification: { name: 'Tumor: Positive' } } },
        { type: 'Feature', geometry: { type: 'Point', coordinates: [11, 21] }, properties: { classification: { name: 'Tumor: Negative' } } },
        { type: 'Feature', geometry: { type: 'Point', coordinates: [12, 22] }, properties: { classification: { name: 'Immune cells: Positive' } } },
        { type: 'Feature', geometry: { type: 'Polygon', coordinates: [[[0, 0], [4, 0], [4, 2], [0, 2], [0, 0]]] }, properties: { classification: { name: 'Positive' }, bin: '3+' } },
        { type: 'Feature', geometry: { type: 'Point', coordinates: [13, 23] }, properties: { classification: { name: 'Excluded' } } },
        { type: 'Feature', geometry: { type: 'Point', coordinates: [14, 24] }, properties: {} },
      ],
    };
    const r = cellsFromGeoJson(JSON.stringify(fc));
    expect(r.skipped).toBe(1);
    expect(r.cells.map((c) => [c.bin, c.kind])).toEqual([
      [1, 'tumour'],
      [0, 'tumour'],
      [1, 'lymphocyte'],
      [3, 'tumour'],
      [null, 'other'],
    ]);
    expect([r.cells[3]!.x, r.cells[3]!.y]).toEqual([2, 1]);
    expect(() => cellsFromGeoJson('{"type":"Feature"}')).toThrow(/FeatureCollection/);
  });
});

describe('on real IHC crops (LyNSeC, CC BY 4.0)', () => {
  const FIX = 'tests/fixtures/pathology-lynsec';
  const meta = JSON.parse(readFileSync(`${FIX}/meta.json`, 'utf8')) as LynsecMeta[];

  it('the built-in cells’ positive index is within 15 points of the annotated cells’, through the cells file', async () => {
    for (const m of meta) {
      const p = readPatch(FIX, m);
      const read = async (x: number, y: number, w: number, h: number) => {
        expect([x, y, w, h]).toEqual([0, 0, p.width, p.height]);
        return { rgba: p.rgba, width: p.width, height: p.height };
      };
      const run = await runCells(read, { x: 0, y: 0, width: p.width, height: p.height }, { x: 0.25, y: 0.25 }, { ...NUCLEI_DEFAULTS }, {
        segment: (pic, s) => {
          const r = segmentNuclei(pic, s);
          return { result: r, overlay: cellsOverlay(r) };
        },
      });
      const fromFile = cellsFromGeoJson(cellsGeoJson(run, 'SL-0001'));
      expect(fromFile.skipped).toBe(0);
      const got = ki67Index(fromFile.cells).index.percent!;
      const refCells = Object.values(p.classes).filter((c) => c > 0).map((c) => cell(c === 2 ? 1 : 0));
      const ref = ki67Index(refCells).index.percent!;
      expect(Math.abs(got - ref), `image ${m.id}: ${got.toFixed(1)} vs ${ref.toFixed(1)}`).toBeLessThan(15);
      // The same cells give an H-score in range and an Allred total.
      const h = hScore(fromFile.cells).value!;
      expect(h).toBeGreaterThanOrEqual(0);
      expect(h).toBeLessThanOrEqual(300);
    }
  }, 60_000);
});

describe('the score file is read as a study’s scores', () => {
  const SALT = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';
  it('on a continuous scale (Ki-67 %) and an ordinal one (HER2)', async () => {
    const ki = { kind: 'continuous' as const, measure: 'percent-positive-cells' as const, min: 0, max: 100, cutoffs: [{ value: 20, equalGoes: 'upper' as const }], differences: { kind: 'absolute' as const, logOffset: null } };
    const f = { name: 'builtin-ki67.csv', bytes: new TextEncoder().encode(slideScoreCsv('SL-0001', 33.33333)) };
    const s = await parseSlideScores(f, SALT, 'B', ki);
    expect([...s.values.values()].map((v) => v.value)).toEqual([33.3333]);
    const her2 = { kind: 'ordinal' as const, levels: ['0', '1+', '2+', '3+'], cutoffs: ['1+', '3+'], weights: 'quadratic' as const };
    const g = { name: 'builtin-her2.csv', bytes: new TextEncoder().encode(slideScoreCsv('SL-0001', '2+')) };
    const s2 = await parseSlideScores(g, SALT, 'R1', her2, 'reader-output');
    expect([...s2.values.values()].map((v) => v.value)).toEqual([2]);
    expect(slideScoreCsv('SL-0001', null)).toBe('slide_id,score\nSL-0001,\n');
  });
});

describe('hotspot on a region smaller than the circle', () => {
  it('still places one circle, in the middle', () => {
    const pts = [{ x: 10, y: 10 }, { x: 100, y: 150 }];
    const h = hotspot(pts, () => true, 1.96, { x: 0.25, y: 0.25 }, { x: 0, y: 0, width: 192, height: 192 })!;
    expect([h.circle.cx, h.circle.cy, h.count]).toEqual([96, 96, 2]);
  });
});
