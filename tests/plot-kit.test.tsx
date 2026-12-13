/** @jsxRuntime automatic */
/** @jsxImportSource react */
/*
 * The data in this file is made up and tiny on purpose: each test needs
 * values it can check by hand (which ramp step 0.42 falls in, how many cells
 * a row draws). The Playwright spec (e2e/chart-kit.spec.ts) draws the same
 * charts from a real image.
 */
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ChartFrame } from '../src/components/plots/ChartFrame';
import { DotStrip } from '../src/components/plots/DotStrip';
import { HeatGrid } from '../src/components/plots/HeatGrid';
import { SliceStrip } from '../src/components/plots/SliceStrip';
import {
  axisScale,
  axisTicks,
  contrastRatio,
  dotStripTable,
  fitLabel,
  formatCell,
  hatchPath,
  heatGridTable,
  inkFor,
  paddedDomain,
  rampStep,
  relativeLuminance,
  sliceStripTable,
  tipText,
  type DotStripRow,
  type DotStripTitles,
  type HeatGridData,
  type SliceStripRow,
} from '../src/lib/plots/kit';

/**
 * Chart kit (#126): the ramp tokens, the three primitives rendered from plain
 * props (empty, one row, many rows), the table each turns into and the frame
 * around them. Markup is rendered on the server; pointer, keyboard and
 * download behaviour is in e2e/chart-kit.spec.ts.
 */

type Rgb = [number, number, number];
const css = readFileSync('src/index.css', 'utf8');

function tokens(selector: RegExp): Record<string, Rgb> {
  const m = selector.exec(css);
  if (!m) throw new Error(`no block for ${selector}`);
  const body = css.slice(m.index + m[0].length, css.indexOf('\n}', m.index));
  const out: Record<string, Rgb> = {};
  for (const [, name, r, g, b] of body.matchAll(/--([a-z0-9-]+):\s*(\d+)\s+(\d+)\s+(\d+);/g)) {
    out[name!] = [Number(r), Number(g), Number(b)];
  }
  return out;
}
const THEMES = { dark: tokens(/:root,\s*\.dark\s*\{/), light: tokens(/html\.light\s*\{/) };
const STEPS = [1, 2, 3, 4, 5] as const;

/** OKLab lightness and hue angle of an sRGB colour. */
function oklab([r, g, b]: Rgb): { L: number; hue: number; chroma: number } {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  const [R, G, B] = [lin(r), lin(g), lin(b)];
  const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
  const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
  const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const bb = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return {
    L: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    hue: ((Math.atan2(bb, a) * 180) / Math.PI + 360) % 360,
    chroma: Math.hypot(a, bb),
  };
}
const hueGap = (a: number, b: number) => Math.min(Math.abs(a - b), 360 - Math.abs(a - b));

describe('ramp tokens (criterion 3: a one-hue ramp of five steps, light and dark)', () => {
  for (const [name, t] of Object.entries(THEMES)) {
    const ramp = STEPS.map((s) => t[`ramp-${s}`]!);

    it(`${name}: five steps and their text colours are defined`, () => {
      for (const s of STEPS) {
        expect(t[`ramp-${s}`], `ramp-${s}`).toBeDefined();
        expect(t[`ramp-ink-${s}`], `ramp-ink-${s}`).toBeDefined();
      }
    });

    it(`${name}: lightness runs one way, away from the surface, in visible steps`, () => {
      const L = ramp.map((c) => oklab(c).L);
      const surface = oklab(t['bg-panel']!).L;
      for (let i = 1; i < L.length; i++) {
        // Low values sit nearest the surface; each step moves away from it.
        expect(Math.abs(L[i]! - surface)).toBeGreaterThan(Math.abs(L[i - 1]! - surface));
        expect(Math.abs(L[i]! - L[i - 1]!)).toBeGreaterThanOrEqual(0.06);
      }
    });

    it(`${name}: one hue`, () => {
      const hues = ramp.map((c) => oklab(c).hue);
      expect(Math.max(...hues) - Math.min(...hues)).toBeLessThanOrEqual(40);
      // The hue of the first chart series, so the kit and the older charts read as one set.
      expect(hueGap(hues[2]!, oklab(t['data-1']!).hue)).toBeLessThanOrEqual(20);
    });

    it(`${name}: no status colour is reused`, () => {
      for (const status of ['success', 'warning', 'danger']) {
        for (const s of STEPS) {
          expect(t[`ramp-${s}`], `ramp-${s} vs ${status}`).not.toEqual(t[status]);
          expect(hueGap(oklab(t[`ramp-${s}`]!).hue, oklab(t[status]!).hue)).toBeGreaterThan(60);
        }
      }
    });

    it(`${name}: every step can be told from the surface`, () => {
      for (const c of ramp) expect(contrastRatio(c, t['bg-panel']!)).toBeGreaterThanOrEqual(1.4);
    });
  }
});

describe('cell text on the ramp (criterion 2: 4.5:1 or more in both themes)', () => {
  for (const [name, t] of Object.entries(THEMES)) {
    const inks = [...new Map(STEPS.map((s) => [t[`ramp-ink-${s}`]!.join(' '), t[`ramp-ink-${s}`]!])).values()];

    it(`${name}: two inks, one dark and one light`, () => {
      expect(inks).toHaveLength(2);
      const lum = inks.map((c) => relativeLuminance(c)).sort((a, b) => a - b);
      expect(lum[0]).toBeLessThan(0.02);
      expect(lum[1]).toBeGreaterThan(0.9);
    });

    for (const s of STEPS) {
      it(`${name}: step ${s} takes the ink its lightness calls for, at 4.5:1 or more`, () => {
        const cell = t[`ramp-${s}`]!;
        const ink = t[`ramp-ink-${s}`]!;
        expect(ink).toEqual(inkFor(cell, [inks[0]!, inks[1]!]));
        expect(contrastRatio(ink, cell)).toBeGreaterThanOrEqual(4.5);
      });
    }
  }

  it('inkFor picks the dark ink on a light cell and the light ink on a dark one', () => {
    const [dark, light]: [Rgb, Rgb] = [[20, 22, 31], [255, 255, 255]];
    expect(inkFor([240, 240, 240], [dark, light])).toBe(dark);
    expect(inkFor([10, 30, 60], [dark, light])).toBe(light);
  });
});

describe('rampStep', () => {
  it('splits the domain into five equal bins and clamps the ends', () => {
    expect([0, 0.19, 0.2, 0.5, 0.79, 0.8, 1].map((v) => rampStep(v))).toEqual([1, 1, 2, 3, 4, 5, 5]);
    expect(rampStep(-3)).toBe(1);
    expect(rampStep(7)).toBe(5);
    expect(rampStep(150, [100, 200])).toBe(3);
    expect(rampStep(1, [1, 1])).toBe(1);
  });
});

const count = (html: string, re: RegExp) => (html.match(re) ?? []).length;
const decode = (html: string) => html.replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&');

/* ---------------------------------------------------------------- HeatGrid */

const READERS = ['Reader 1', 'Reader 2', 'Reader 3', 'Reader 4'];
const gridOne: HeatGridData = { rows: ['Liver'], columns: ['Liver', 'Spleen', 'Kidney'], values: [[1, 0.42, 0.07]], valueTitle: 'Share of cases' };
const gridMany: HeatGridData = {
  rows: READERS,
  columns: READERS,
  values: [
    [null, 0.91, 0.84, 0.62],
    [0.91, null, 0.88, 0.58],
    [0.84, 0.88, null, 0.66],
    [0.62, 0.58, 0.66, null],
  ],
  rowTitle: 'Reader',
  columnTitle: 'Other reader',
  valueTitle: 'Mean overlap (Dice)',
  plain: [{ row: 0, column: 0, text: '40', note: 'cases read' }],
};

describe('HeatGrid (criteria 1, 2, 7)', () => {
  const summary = 'Mean overlap for each pair of readers; lowest 0.58, Reader 2 with Reader 4.';
  const empty = renderToStaticMarkup(<HeatGrid rows={[]} columns={[]} values={[]} summary={summary} empty="Add masks from two readers." />);
  const one = renderToStaticMarkup(<HeatGrid {...gridOne} summary={summary} />);
  const many = renderToStaticMarkup(<HeatGrid {...gridMany} summary={summary} />);

  it('matches the snapshots: empty, one row, many rows', () => {
    expect(empty).toMatchSnapshot('empty');
    expect(one).toMatchSnapshot('one row');
    expect(many).toMatchSnapshot('many rows');
  });

  it('has the summary as its accessible name in every state', () => {
    for (const html of [empty, one, many]) {
      expect(decode(html)).toMatch(new RegExp(`^<div[^>]*>?.*role="group" aria-label="${summary.replace(/[.;]/g, '\\$&')}"`, 's'));
    }
    expect(empty).toContain('Add masks from two readers.');
    expect(empty).not.toContain('<svg');
  });

  it('prints the value in every cell', () => {
    const texts = [...many.matchAll(/<text data-cell-text=""[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]);
    expect(texts).toHaveLength(16);
    expect(texts.slice(0, 4)).toEqual(['40', '0.91', '0.84', '0.62']);
    // An empty cell says so with a dash, not with a blank.
    expect(texts[5]).toBe('–');
    expect([...one.matchAll(/<text data-cell-text=""[^>]*>([^<]*)<\/text>/g)].map((m) => m[1])).toEqual(['1.00', '0.42', '0.07']);
  });

  it('colours a cell by its ramp step and prints the text in that step\'s ink', () => {
    // 1.00 → step 5, 0.42 → step 3, 0.07 → step 1.
    const cells = [...one.matchAll(/<rect[^>]*class="(fill-\[rgb\(var\(--ramp-(\d)\)\)\][^"]*)"[^>]*><\/rect><text data-cell-text=""[^>]*class="([^"]*)"/g)];
    expect(cells.map((m) => m[2])).toEqual(['5', '3', '1']);
    cells.forEach((m) => expect(m[3]).toContain(`fill-[rgb(var(--ramp-ink-${m[2]}))]`));
  });

  it('drops the ramp for outlined boxes in forced colours', () => {
    expect(one).toContain('forced-colors:fill-[Canvas]');
    expect(one).toContain('forced-colors:stroke-[color:CanvasText]');
    expect(one).toContain('forced-colors:fill-[CanvasText]');
  });

  it('makes every cell a keyboard target with the tooltip as its name, one of them in the Tab order', () => {
    expect(count(many, /data-mark="\d+"/g)).toBe(16);
    expect(count(many, /tabindex="0"/g)).toBe(1);
    expect(count(many, /tabindex="-1"/g)).toBe(15);
    expect(decode(many)).toContain('role="img" aria-label="Reader 1 · Reader 2: 0.91"');
    expect(decode(many)).toContain('aria-label="Reader 1: 40, cases read"');
    expect(decode(many)).toContain('aria-label="Reader 2: No value"');
  });

  it('shows the scale under the grid with its ends and what the number is', () => {
    expect(many).toContain('>0.00</text>');
    expect(many).toContain('>1.00</text>');
    expect(many).toContain('>Mean overlap (Dice)</text>');
  });
});

/* -------------------------------------------------------------- SliceStrip */

const stripOne: SliceStripRow[] = [{ id: 'liver', label: 'Liver', cells: [{ index: 12 }, { index: 13 }, { index: 14 }] }];
const stripMany: SliceStripRow[] = [
  {
    id: 'liver',
    label: 'Liver',
    swatch: 'rgb(220 80 60)',
    note: '1 gap',
    cells: [{ index: 41 }, { index: 42 }, { index: 43, mark: 'outline', note: 'gap' }, { index: 44 }, { index: 45, mark: 'hatch', note: 'to check' }],
  },
  { id: 'spleen', label: 'Spleen', swatch: 'rgb(60 160 90)', cells: [{ index: 50 }, { index: 51 }] },
  { id: 'kidney', label: 'Kidney, left', swatch: 'rgb(70 110 220)', cells: [] },
];
const stripValues: SliceStripRow[] = [
  {
    id: 'all',
    label: 'All labels',
    cells: [
      { index: 50, value: 0.91 },
      { index: 51, value: 0.74 },
      { index: 52, value: 0.4 },
      { index: 53, mark: 'dot', note: 'one reader only' },
    ],
  },
];

describe('SliceStrip (criteria 1, 7)', () => {
  const summary = 'Where each label is drawn: 3 labels, slices 41 to 51.';
  const empty = renderToStaticMarkup(<SliceStrip rows={[]} range={[0, 99]} summary={summary} empty="Draw or run a model to see where each label is." />);
  const one = renderToStaticMarkup(<SliceStrip rows={stripOne} range={[0, 29]} summary={summary} />);
  const many = renderToStaticMarkup(<SliceStrip rows={stripMany} range={[0, 99]} current={52} summary={summary} onSelect={() => undefined} />);
  const values = renderToStaticMarkup(
    <SliceStrip rows={stripValues} range={[40, 60]} summary="Lowest overlap by slice." valueTitle="Lowest overlap (Dice)" reference={{ value: 0.8, label: 'mean 0.80' }} />
  );

  it('matches the snapshots: empty, one row, many rows, value bars', () => {
    expect(empty).toMatchSnapshot('empty');
    expect(one).toMatchSnapshot('one row');
    expect(many).toMatchSnapshot('many rows');
    expect(values).toMatchSnapshot('value bars');
  });

  it('has the summary as its accessible name in every state', () => {
    for (const html of [empty, one, many]) expect(decode(html)).toContain(`role="group" aria-label="${summary}"`);
    expect(empty).toContain('Draw or run a model to see where each label is.');
  });

  it('draws one mark per cell, the shape set by its kind', () => {
    expect(count(many, /data-mark="\d+"/g)).toBe(7);
    expect(count(many, /data-kind="solid"/g)).toBe(5);
    expect(count(many, /data-kind="outline"/g)).toBe(1);
    expect(count(many, /data-kind="hatch"/g)).toBe(1);
    expect(count(values, /data-kind="dot"/g)).toBe(1);
  });

  it('draws hollow cells that touch as one hollow run, and separate ones as boxes', () => {
    const cells: SliceStripRow['cells'] = [
      { index: 10, mark: 'outline', note: 'gap' },
      { index: 11, mark: 'outline', note: 'gap' },
      { index: 12 },
    ];
    const sides = (html: string) => [...html.matchAll(/data-kind="outline"[^>]*><path d="([^"]+)"/g)].map((m) => count(m[1]!, /V/g));
    // Narrow cells touch: the run has one left edge and one right edge, none between its cells.
    const narrow = renderToStaticMarkup(<SliceStrip rows={[{ id: 'a', label: 'A', cells }]} range={[0, 199]} summary="s" />);
    expect(sides(narrow)).toEqual([1, 1]);
    expect(narrow).toMatch(/data-mark="0"[^>]*><path d="M(\d+) [\d.]+H\d+M\d+ [\d.]+H\d+M[\d.]+ [\d.]+V[\d.]+"/);
    // Wide cells have air between them: each is its own box.
    const wide = renderToStaticMarkup(<SliceStrip rows={[{ id: 'a', label: 'A', cells }]} range={[0, 19]} summary="s" />);
    expect(sides(wide)).toEqual([2, 2]);
  });

  it('makes every cell a keyboard target, one in the Tab order, named like its tooltip', () => {
    expect(count(many, /tabindex="0"/g)).toBe(1);
    expect(count(many, /tabindex="-1"/g)).toBe(6);
    // With onSelect a cell can be activated, so it is a button; without, an image.
    expect(decode(many)).toContain('role="button" aria-label="Liver: Slice 43, gap"');
    expect(decode(one)).toContain('role="img" aria-label="Liver: Slice 12"');
    expect(decode(values)).toContain('aria-label="All labels · Slice 51: 0.74"');
    expect(decode(values)).toContain('aria-label="All labels: Slice 53, one reader only"');
  });

  it('marks the current index and writes the row notes', () => {
    expect(many).toContain('data-testid="slice-playhead"');
    expect(many).toMatch(/>52<\/text>/);
    expect(many).toContain('>1 gap</text>');
    expect(one).not.toContain('slice-playhead');
    expect(values).toContain('>mean 0.80</text>');
  });

  it('leaves out cells outside the range', () => {
    const html = renderToStaticMarkup(<SliceStrip rows={stripOne} range={[13, 20]} summary={summary} />);
    expect(count(html, /data-mark="\d+"/g)).toBe(2);
  });
});

/* ---------------------------------------------------------------- DotStrip */

const titles: DotStripTitles = { rowTitle: 'Label', pointTitle: 'Case', valueTitle: 'Volume (mL)', spreadTitle: '10th to 90th percentile' };
const dotsOne: DotStripRow[] = [{ id: 'liver', label: 'Liver', points: [{ id: 'c1', label: 'Case 01', value: 1422 }] }];
const dotsMany: DotStripRow[] = [
  {
    id: 'liver',
    label: 'Liver',
    median: 1480,
    spread: [1210, 1830],
    points: [
      { id: 'c1', label: 'Case 01', value: 1422 },
      { id: 'c2', label: 'Case 02', value: 1510 },
      { id: 'c3', label: 'Case 03', value: 1515 },
      { id: 'c7', label: 'Case 07', value: 2950, outlier: true },
    ],
  },
  { id: 'spleen', label: 'Spleen', median: 190, spread: [140, 260], points: [{ id: 'c1', label: 'Case 01', value: 180 }, { id: 'c2', label: 'Case 02', value: 205 }] },
  { id: 'gall', label: 'Gallbladder', points: [] },
];

describe('DotStrip (criteria 1, 7)', () => {
  const summary = 'Volume of each label across 4 cases; 1 outlier.';
  const empty = renderToStaticMarkup(<DotStrip rows={[]} {...titles} summary={summary} empty="This comparison has no segmentation results." />);
  const one = renderToStaticMarkup(<DotStrip rows={dotsOne} {...titles} summary={summary} />);
  const many = renderToStaticMarkup(<DotStrip rows={dotsMany} {...titles} scale="log" summary={summary} />);

  it('matches the snapshots: empty, one row, many rows', () => {
    expect(empty).toMatchSnapshot('empty');
    expect(one).toMatchSnapshot('one row');
    expect(many).toMatchSnapshot('many rows');
  });

  it('has the summary as its accessible name in every state', () => {
    for (const html of [empty, one, many]) expect(decode(html)).toContain(`role="group" aria-label="${summary}"`);
    expect(empty).toContain('This comparison has no segmentation results.');
  });

  it('draws one dot per point, an outlier as a ring, and a tick at each median', () => {
    expect(count(many, /data-mark="\d+"/g)).toBe(6);
    expect(count(many, /data-kind="ring"/g)).toBe(1);
    expect(count(many, /data-testid="dot-median"/g)).toBe(2);
  });

  it('names each shape in a legend, so nothing rests on colour', () => {
    for (const word of ['Case', 'Outlier', 'Median', '10th to 90th percentile']) expect(many).toContain(`>${word}</text>`);
    // A legend entry appears only for a shape that is drawn.
    expect(one).not.toContain('>Outlier</text>');
    expect(one).not.toContain('>Median</text>');
    expect(many).toContain('>Volume (mL), log scale</text>');
  });

  it('makes every point a keyboard target, one in the Tab order, named like its tooltip', () => {
    expect(count(many, /tabindex="0"/g)).toBe(1);
    expect(count(many, /tabindex="-1"/g)).toBe(5);
    expect(decode(many)).toContain('role="img" aria-label="Liver · Case 07: 2950, Outlier"');
    expect(decode(many)).toContain('aria-label="Spleen · Case 01: 180"');
  });

  it('keeps crowded dots apart by stepping them off the centre line', () => {
    const ys = [...many.matchAll(/data-mark="(\d)"[^>]*>.*?<circle cx="([\d.]+)" cy="([\d.]+)" r="4"/g)].map((m) => Number(m[3]));
    expect(new Set(ys.slice(0, 3)).size).toBeGreaterThan(1);
  });
});

/* ------------------------------------------------------------------ Tables */

describe('tables hold every plotted value (criterion 4)', () => {
  it('heatGridTable: a row per cell', () => {
    const t = heatGridTable(gridMany);
    expect(t.columns.map((c) => c.label)).toEqual(['Reader', 'Other reader', 'Mean overlap (Dice)']);
    expect(t.rows).toHaveLength(16);
    expect(t.rows[0]).toEqual(['Reader 1', 'Reader 1', '40']);
    expect(t.rows[1]).toEqual(['Reader 1', 'Reader 2', 0.91]);
    expect(t.rows[5]).toEqual(['Reader 2', 'Reader 2', null]);
    const plotted = gridMany.values.flat().filter((v): v is number => v !== null);
    for (const v of plotted) expect(t.rows.some((r) => r[2] === v)).toBe(true);
  });

  it('sliceStripTable: a row per cell, with value and note columns only when used', () => {
    const t = sliceStripTable(stripMany, { rowTitle: 'Label' });
    expect(t.columns.map((c) => c.label)).toEqual(['Label', 'Slice', 'Note']);
    expect(t.rows).toHaveLength(7);
    expect(t.rows[2]).toEqual(['Liver', 43, 'gap']);
    expect(sliceStripTable(stripOne).columns.map((c) => c.label)).toEqual(['Row', 'Slice']);
    const v = sliceStripTable(stripValues, { valueTitle: 'Lowest overlap (Dice)', indexLabel: (i) => String(i + 1) });
    expect(v.columns.map((c) => c.label)).toEqual(['Row', 'Slice', 'Lowest overlap (Dice)', 'Note']);
    expect(v.rows[1]).toEqual(['All labels', '52', 0.74, '']);
    expect(v.rows[3]).toEqual(['All labels', '54', null, 'one reader only']);
  });

  it('dotStripTable: a row per point, with the row\'s median and spread', () => {
    const t = dotStripTable(dotsMany, titles);
    expect(t.columns.map((c) => c.label)).toEqual([
      'Label',
      'Case',
      'Volume (mL)',
      'Outlier',
      'Median',
      '10th to 90th percentile, low',
      '10th to 90th percentile, high',
    ]);
    expect(t.rows).toHaveLength(6);
    expect(t.rows[3]).toEqual(['Liver', 'Case 07', 2950, 'yes', 1480, 1210, 1830]);
    expect(dotStripTable(dotsOne, titles).columns.map((c) => c.label)).toEqual(['Label', 'Case', 'Volume (mL)']);
  });
});

/* -------------------------------------------------------------- ChartFrame */

describe('ChartFrame (criterion 4)', () => {
  const table = heatGridTable(gridMany);
  const frame = (view?: 'table') =>
    renderToStaticMarkup(
      <ChartFrame title="Agreement between readers" caption="Mean overlap for each pair of readers." table={table} defaultView={view}>
        <HeatGrid {...gridMany} summary="Mean overlap for each pair of readers." />
      </ChartFrame>
    );

  it('has a heading, the caption and one menu button', () => {
    const html = frame();
    expect(html).toMatch(/<h3 id="[^"]+"[^>]*>Agreement between readers<\/h3>/);
    expect(html).toContain('Mean overlap for each pair of readers.</p>');
    expect(count(html, /<button/g)).toBe(1);
    expect(html).toMatch(/<button[^>]*aria-label="More for Agreement between readers"[^>]*aria-haspopup="menu"/);
    expect(html).not.toContain('<table');
  });

  it('as a table, lists every value and keeps the chart for the image', () => {
    const html = frame('table');
    expect(count(html, /<tbody>.*<\/tbody>/gs)).toBe(1);
    expect(count(html.slice(html.indexOf('<tbody>')), /<tr/g)).toBe(table.rows.length);
    expect(html).toContain('>0.91</td>');
    expect(html).toMatch(/<div hidden=""><div class="relative w-full"/);
    expect(html).toContain('aria-label="Agreement between readers, as a table"');
  });

  it('has no menu when there is nothing to show', () => {
    const html = renderToStaticMarkup(
      <ChartFrame title="Agreement between readers" table={{ columns: [], rows: [] }}>
        <HeatGrid rows={[]} columns={[]} values={[]} summary="No reader masks yet." />
      </ChartFrame>
    );
    expect(html).not.toContain('<button');
    expect(html).toContain('Nothing to show yet.');
  });
});

/* ----------------------------------------------------------------- Helpers */

describe('kit helpers', () => {
  it('formatCell: three decimals at most in the table view', () => {
    expect(formatCell(0.123456)).toBe('0.123');
    expect(formatCell(2)).toBe('2');
    expect(formatCell(1422.5, 0)).toBe('1423');
    expect(formatCell(null)).toBe('');
    expect(formatCell('gap')).toBe('gap');
  });

  it('fitLabel cuts a long label with an ellipsis and leaves a short one', () => {
    expect(fitLabel('Liver', 100, 12)).toBe('Liver');
    const cut = fitLabel('Left kidney, upper pole, anterior segment', 80, 12);
    expect(cut.endsWith('…')).toBe(true);
    expect(cut.length).toBeLessThan(14);
  });

  it('hatchPath keeps one grid of lines, so two rectangles that touch hatch as one', () => {
    const ends = (d: string) => [...d.matchAll(/[ML]([\d.]+) ([\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])] as const);
    const phase = ([x, y]: readonly [number, number]) => (((x - y) % 4) + 4) % 4;
    const both = [...ends(hatchPath(100, 18, 5, 16, 4)), ...ends(hatchPath(105, 18, 4, 16, 4)), ...ends(hatchPath(109, 40, 7, 16, 4))];
    expect(both.length).toBeGreaterThanOrEqual(12);
    expect(new Set(both.map(phase))).toEqual(new Set([0]));
  });

  it('hatchPath stays inside its rectangle', () => {
    const d = hatchPath(10, 20, 6, 16, 4);
    const nums = [...d.matchAll(/[ML]([\d.]+) ([\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])]);
    expect(nums.length).toBeGreaterThanOrEqual(4);
    for (const [x, y] of nums) {
      expect(x).toBeGreaterThanOrEqual(10);
      expect(x).toBeLessThanOrEqual(16);
      expect(y).toBeGreaterThanOrEqual(20);
      expect(y).toBeLessThanOrEqual(36);
    }
  });

  it('axisScale and axisTicks: linear and log', () => {
    expect(axisScale('linear', [0, 10], [0, 100])(2.5)).toBe(25);
    expect(axisScale('log', [1, 100], [0, 100])(10)).toBeCloseTo(50);
    expect(axisScale('log', [1, 100], [0, 100])(0)).toBe(0);
    expect(axisTicks('linear', [0, 1])).toEqual([0, 0.25, 0.5, 0.75, 1]);
    expect(axisTicks('log', [100, 4000])).toEqual([100, 300, 1000, 3000]);
    expect(axisTicks('log', [3, 40])).toEqual([5, 10, 20]);
  });

  it('paddedDomain covers the data and stays positive on a log axis', () => {
    const [lo, hi] = paddedDomain([5, 10, 0], 'log');
    expect(lo).toBeGreaterThan(0);
    expect(lo).toBeLessThan(5);
    expect(hi).toBeGreaterThan(10);
    expect(paddedDomain([], 'linear')).toEqual([0, 1]);
    expect(paddedDomain([2, 8], 'linear')).toEqual([1.7, 8.3]);
    // Values that are never negative do not get an axis that is.
    expect(paddedDomain([0.1, 8], 'linear')[0]).toBe(0);
  });

  it('tipText is the tooltip on one line', () => {
    expect(tipText({ value: '0.91', label: 'Reader 1 · Reader 2' })).toBe('Reader 1 · Reader 2: 0.91');
    expect(tipText({ value: 'Slice 43', label: 'Liver', note: 'gap' })).toBe('Liver: Slice 43, gap');
  });
});
