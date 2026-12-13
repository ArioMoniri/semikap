/** @jsxRuntime automatic */
/** @jsxImportSource react */
/*
 * The data in this file is made up and tiny on purpose: each test needs
 * values it can check by hand (which ramp step 0.42 falls in, how many cells
 * a row draws). Two groups are made up and not tiny, because no example
 * image has them: strips of 600 and 2,000 slices with one gap, and rows of
 * tied or crowded dots. The Playwright spec (e2e/chart-kit.spec.ts) draws
 * the same charts from a real image.
 *
 * Components are rendered on the server, where a chart lays out at its
 * `width` prop and text is measured by the estimate in kit.ts.
 */
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ChartFrame } from '../src/components/plots/ChartFrame';
import { DotStrip } from '../src/components/plots/DotStrip';
import { HeatGrid } from '../src/components/plots/HeatGrid';
import { SliceStrip } from '../src/components/plots/SliceStrip';
import { tableToCsv } from '../src/lib/plots/export';
import {
  axisScale,
  axisTicks,
  contrastRatio,
  dotStripTable,
  fitLabel,
  flowItems,
  formatCell,
  formatValue,
  graphemes,
  hatchPath,
  heatGridTable,
  inkFor,
  paddedDomain,
  placeDots,
  quantile,
  rampStep,
  rampThresholds,
  relativeLuminance,
  sliceColumns,
  sliceNumber,
  sliceStripTable,
  tickLabel,
  tipText,
  wrapText,
  type DotStripRow,
  type DotStripTitles,
  type HeatGridData,
  type SliceStripCell,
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
  });

  it('a domain given high end first turns the ramp round: the low value takes the top step', () => {
    // [1, 0]: lower is better. 1 is the ramp's low end and 0 its top.
    expect([1, 0.95, 0.8, 0.5, 0.2, 0.05, 0].map((v) => rampStep(v, [1, 0]))).toEqual([1, 1, 2, 3, 5, 5, 5]);
    // The mirror of the same domain the usual way round.
    for (const v of [0, 0.1, 0.33, 0.61, 0.99, 1]) expect(rampStep(v, [1, 0]), String(v)).toBe(rampStep(1 - v, [0, 1]));
    // Beyond either end it is clamped to that end.
    expect(rampStep(1.4, [1, 0])).toBe(1);
    expect(rampStep(-0.2, [1, 0])).toBe(5);
    expect(rampStep(180, [200, 100])).toBe(2);
  });

  it('a domain with no width has one step to give: the middle one', () => {
    expect([0, 0.5, 1, 7].map((v) => rampStep(v, [0.5, 0.5]))).toEqual([3, 3, 3, 3]);
    expect(rampStep(1, [1, 1])).toBe(3);
  });

  it('puts a value on a bin edge in the higher bin, on a domain that does not start at 0', () => {
    // On [0.5, 1] the edges are 0.6, 0.7, 0.8 and 0.9; (0.6 - 0.5) / 0.5 is 0.19999999999999996 in floating point.
    expect(rampThresholds([0.5, 1])).toEqual([0.6, 0.7, 0.8, 0.9]);
    expect([0.5, 0.59, 0.6, 0.69, 0.7, 0.79, 0.8, 0.89, 0.9, 1].map((v) => rampStep(v, [0.5, 1]))).toEqual([1, 1, 2, 2, 3, 3, 4, 4, 5, 5]);
    // Every step is reached by some two-decimal value.
    const reached = new Set(Array.from({ length: 51 }, (_, i) => rampStep(0.5 + i / 100, [0.5, 1])));
    expect([...reached].sort()).toEqual([1, 2, 3, 4, 5]);
  });

  it('bins a domain that spans zero', () => {
    expect(rampThresholds([-1, 1])).toEqual([-0.6, -0.2, 0.2, 0.6]);
    expect([-1, -0.61, -0.6, -0.21, -0.2, 0, 0.19, 0.2, 0.59, 0.6, 1].map((v) => rampStep(v, [-1, 1]))).toEqual([1, 1, 2, 2, 3, 3, 3, 4, 4, 5, 5]);
  });

  it('bins the value as it is printed, so equal printed values take the same step', () => {
    // 0.7999 prints as 0.80, like 0.8.
    expect(rampStep(0.7999)).toBe(4);
    expect(rampStep(0.7999, [0, 1], 2)).toBe(5);
    expect(rampStep(0.8, [0, 1], 2)).toBe(5);
    expect(rampStep(0.1951, [0, 1], 2)).toBe(rampStep(0.2, [0, 1], 2));
    expect(rampStep(0.5951, [0.5, 1], 2)).toBe(rampStep(0.6, [0.5, 1], 2));
  });
});

const count = (html: string, re: RegExp) => (html.match(re) ?? []).length;
const decode = (html: string) => html.replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
/** One tag per line, so a snapshot can be read and a change shows as a few lines. */
const pretty = (html: string) => html.replace(/></g, '>\n<');
const attr = (tag: string, name: string) => Number(new RegExp(` ${name}="([-\\d.]+)"`).exec(tag)?.[1]);
/** Every font size in a drawing: all are set as attributes, and the drawing is never scaled. */
const fontSizes = (html: string) => [...html.matchAll(/font-size="([\d.]+)"/g)].map((m) => Number(m[1]));
/** The drawing's width in CSS px, and whether its viewBox is the same size (one unit is one pixel). */
function drawn(html: string) {
  const svg = /<svg[^>]*>/.exec(html)![0];
  const box = /viewBox="0 0 ([\d.]+) ([\d.]+)"/.exec(svg)!;
  return { width: attr(svg, 'width'), height: attr(svg, 'height'), unscaled: attr(svg, 'width') === Number(box[1]) && attr(svg, 'height') === Number(box[2]) };
}
const cellTexts = (html: string) => [...html.matchAll(/<text data-cell-text=""[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]);
const notes = (html: string) => [...html.matchAll(/<text data-chart-note=""[^>]*>([^<]*)<\/text>/g)].map((m) => decode(m[1]!));
const keyWords = (html: string) => {
  const key = /<g[^>]*data-chart-key="">(.*)$/s.exec(html);
  return [...(key?.[1] ?? '').matchAll(/<text(?! data-chart-note)[^>]*>([^<]*)<\/text>/g)].map((m) => decode(m[1]!));
};

/* ---------------------------------------------------------------- HeatGrid */

const READERS = ['Reader 1', 'Reader 2', 'Reader 3', 'Reader 4'];
const gridOne: HeatGridData = { rows: ['Liver'], columns: ['Liver', 'Spleen', 'Kidney'], values: [[1, 0.42, 0.07]], valueTitle: 'Share of cases' };
// Three rows by four columns, and no value the same as the one across the diagonal: a table or a drawing with rows and columns swapped cannot pass.
const gridMany: HeatGridData = {
  rows: READERS.slice(0, 3),
  columns: READERS,
  values: [
    [null, 0.91, 0.84, 0.62],
    [0.47, null, 0.88, 0.58],
    [0.33, 0.21, null, 0.66],
  ],
  rowTitle: 'Reader',
  columnTitle: 'Other reader',
  valueTitle: 'Mean overlap (Dice)',
  plain: [{ row: 0, column: 0, text: '40', note: 'cases read' }],
};

describe('HeatGrid row labels (#132 review)', () => {
  // Row labels sit right-aligned in their column, as <text> after the column labels.
  const rowTexts = (html: string, rows: string[]) =>
    [...html.matchAll(/<text[^>]*text-anchor="end"[^>]*>(.*?)<\/text>/g)].map((m) => m[1]!).slice(0, rows.length);

  it('gives a row label the room it measures, so a short name is never cut', () => {
    // "Reader1" is 7 × 12 × 0.56 = 47.04 px by the kit's estimate: a column cut to whole pixels used to drop it to "Reader…".
    const rows = ['Reader1', 'Reader2', 'Reader3'];
    const html = renderToStaticMarkup(<HeatGrid rows={rows} columns={rows} values={rows.map(() => [0.5, 0.6, 0.7])} summary="s" width={640} />);
    expect(rowTexts(html, rows)).toEqual(rows);
    expect(html).not.toContain('<title>');
  });

  it('cuts a label only past a share of the width, and keeps the full name in a title', () => {
    const name = 'Senior reader, neuroradiology department';
    const rows = [name, 'Reader 2'];
    const html = renderToStaticMarkup(<HeatGrid rows={rows} columns={['A', 'B']} values={[[0.5, 0.6], [0.7, 0.8]]} summary="s" width={320} />);
    const [first, second] = rowTexts(html, rows);
    expect(first).toMatch(/…<title>Senior reader, neuroradiology department<\/title>$/);
    expect(second).toBe('Reader 2');
    // A name that fits in a wider grid is shown whole, up to more than the old 148 px cap.
    const wide = renderToStaticMarkup(<HeatGrid rows={['Senior reader, neuroradiology']} columns={['A']} values={[[0.5]]} summary="s" width={720} />);
    expect(rowTexts(wide, ['x'])[0]).toBe('Senior reader, neuroradiology');
  });
});

describe('HeatGrid (criteria 1, 2, 7)', () => {
  const summary = 'Mean overlap for each pair of readers; lowest 0.21, Reader 3 with Reader 2.';
  const empty = renderToStaticMarkup(<HeatGrid rows={[]} columns={[]} values={[]} summary={summary} empty="Add masks from two readers." />);
  const one = renderToStaticMarkup(<HeatGrid {...gridOne} summary={summary} />);
  const many = renderToStaticMarkup(<HeatGrid {...gridMany} summary={summary} />);

  it('matches the snapshots: empty, one row, many rows', () => {
    expect(pretty(empty)).toMatchSnapshot('empty');
    expect(pretty(one)).toMatchSnapshot('one row');
    expect(pretty(many)).toMatchSnapshot('many rows');
  });

  it('has the summary as its accessible name in every state', () => {
    expect(decode(empty)).toMatch(new RegExp(`^<div role="group" aria-label="${summary.replace(/[.;]/g, '\\$&')}"`));
    for (const html of [one, many]) expect(decode(html)).toContain(`role="group" aria-label="${summary}"`);
    expect(empty).toContain('Add masks from two readers.');
    expect(empty).not.toContain('<svg');
  });

  it('prints the value in every cell', () => {
    const texts = cellTexts(many);
    expect(texts).toHaveLength(12);
    expect(texts.slice(0, 4)).toEqual(['40', '0.91', '0.84', '0.62']);
    // An empty cell says so with a dash, not with a blank.
    expect(texts[5]).toBe('–');
    expect(cellTexts(one)).toEqual(['1.00', '0.42', '0.07']);
  });

  it('draws values[row][column]: a row runs left to right, rows run top to bottom', () => {
    const cells = [...many.matchAll(/<g data-mark="(\d+)"[^>]*aria-label="([^"]*)"[^>]*>(<rect[^>]*>)/g)].map((m) => ({
      name: decode(m[2]!),
      x: attr(m[3]!, 'x'),
      y: attr(m[3]!, 'y'),
    }));
    expect(cells).toHaveLength(12);
    const at = (name: string) => cells.find((c) => c.name === name)!;
    // 0.47 is row "Reader 2", column "Reader 1": lower than, and left of, 0.91 (row "Reader 1", column "Reader 2").
    expect(at('Reader 2 · Reader 1: 0.47').y).toBeGreaterThan(at('Reader 1 · Reader 2: 0.91').y);
    expect(at('Reader 2 · Reader 1: 0.47').x).toBeLessThan(at('Reader 1 · Reader 2: 0.91').x);
    expect(at('Reader 3 · Reader 4: 0.66').x).toBeGreaterThan(at('Reader 3 · Reader 2: 0.21').x);
    expect(new Set(cells.map((c) => c.y)).size).toBe(3);
    expect(new Set(cells.map((c) => c.x)).size).toBe(4);
  });

  it('colours a cell by its ramp step and prints the text in that step\'s ink', () => {
    // 1.00 → step 5, 0.42 → step 3, 0.07 → step 1.
    const cells = [...one.matchAll(/<rect[^>]*class="(fill-\[rgb\(var\(--ramp-(\d)\)\)\][^"]*)"[^>]*><\/rect><text data-cell-text=""[^>]*class="([^"]*)"/g)];
    expect(cells.map((m) => m[2])).toEqual(['5', '3', '1']);
    cells.forEach((m) => expect(m[3]).toContain(`fill-[rgb(var(--ramp-ink-${m[2]}))]`));
  });

  it('gives cells that print the same number the same colour, on any domain', () => {
    const steps = (html: string) => [...html.matchAll(/<rect[^>]*class="fill-\[rgb\(var\(--ramp-(\d)\)\)\]/g)].map((m) => Number(m[1]));
    const html = renderToStaticMarkup(<HeatGrid rows={['a']} columns={['1', '2', '3', '4']} values={[[0.7999, 0.8, 0.5951, 0.6]]} domain={[0.5, 1]} summary="s" />);
    expect(cellTexts(html)).toEqual(['0.80', '0.80', '0.60', '0.60']);
    // The four cells, then the five steps of the scale.
    expect(steps(html).slice(0, 4)).toEqual([4, 4, 2, 2]);
  });

  it('treats a value that is not a finite number as missing: a dash in the cell, "No value" in its name, nothing in the table', () => {
    const data: HeatGridData = { rows: ['a'], columns: ['1', '2', '3', '4'], values: [[Number.NaN, Number.POSITIVE_INFINITY, null, -0.001]] };
    const html = renderToStaticMarkup(<HeatGrid {...data} summary="s" />);
    expect(cellTexts(html)).toEqual(['–', '–', '–', '0.00']);
    expect(count(html, /aria-label="a · \d: No value"/g)).toBe(3);
    expect(html).not.toContain('NaN');
    expect(html).not.toContain('Infinity');
    expect(heatGridTable(data).rows.map((r) => r[2])).toEqual([null, null, null, -0.001]);
    expect(tableToCsv(heatGridTable(data))).toBe('Row,Column,Value\r\na,1,\r\na,2,\r\na,3,\r\na,4,-0.001\r\n');
  });

  it('says so at the end of the scale when a value lies outside the domain', () => {
    const scale = (values: number[]) => keyWords(renderToStaticMarkup(<HeatGrid rows={['a']} columns={['1', '2']} values={[values]} valueTitle="Share" summary="s" />));
    expect(scale([0.2, 0.9])).toEqual(['0.00', '1.00', 'Share']);
    expect(scale([0.2, 1.7])).toEqual(['0.00', '≥ 1.00', 'Share']);
    expect(scale([-0.3, 0.9])).toEqual(['≤ 0.00', '1.00', 'Share']);
    // A value that only rounds to the end of the domain is not outside it.
    expect(scale([-0.001, 1.004])).toEqual(['0.00', '1.00', 'Share']);
  });

  it('a domain given high end first (lower is better) turns the ramp round, and the scale reads the way it was given', () => {
    const html = renderToStaticMarkup(<HeatGrid rows={['a']} columns={['1', '2', '3', '4']} values={[[0.05, 0.5, 0.95, 1.3]]} domain={[1, 0]} valueTitle="Distance" summary="s" />);
    // 0.05 is near the best end: the top step. 0.95 and 1.3 take the low step.
    expect([...html.matchAll(/class="fill-\[rgb\(var\(--ramp-(\d)\)\)\] forced-colors:fill/g)].map((m) => Number(m[1]))).toEqual([5, 3, 1, 1]);
    // The scale starts at the end given first; 1.3 lies beyond that end.
    expect(keyWords(html)).toEqual(['≥ 1.00', '0.00', 'Distance']);
    const under = renderToStaticMarkup(<HeatGrid rows={['a']} columns={['1', '2']} values={[[-0.2, 0.5]]} domain={[1, 0]} summary="s" />);
    expect(keyWords(under)).toEqual(['1.00', '≤ 0.00']);
  });

  it('a domain with no width draws every value in the one middle step, with no "≤" or "≥"', () => {
    const html = renderToStaticMarkup(<HeatGrid rows={['a']} columns={['1', '2', '3']} values={[[0.2, 0.5, 0.9]]} domain={[0.5, 0.5]} valueTitle="Share" summary="s" />);
    expect([...html.matchAll(/class="fill-\[rgb\(var\(--ramp-(\d)\)\)\] forced-colors:fill/g)].map((m) => Number(m[1]))).toEqual([3, 3, 3]);
    expect(keyWords(html)).toEqual(['0.50', 'Share']);
    expect(html).not.toMatch(/[≤≥]/);
  });

  it('drops the ramp for outlined boxes in forced colours, and the scale keeps only its numbers', () => {
    expect(one).toContain('forced-colors:fill-[Canvas]');
    expect(one).toContain('forced-colors:stroke-[color:CanvasText]');
    expect(one).toContain('forced-colors:fill-[CanvasText]');
    const swatches = [...one.matchAll(/<rect[^>]*height="12"[^>]*class="([^"]*)"/g)].map((m) => m[1]!);
    expect(swatches).toHaveLength(5);
    for (const cls of swatches) expect(cls).toContain('forced-colors:hidden');
  });

  it('makes every cell a keyboard target with the tooltip as its name, one of them in the Tab order', () => {
    expect(count(many, /data-mark="\d+"/g)).toBe(12);
    expect(count(many, /tabindex="0"/g)).toBe(1);
    expect(count(many, /tabindex="-1"/g)).toBe(11);
    expect(decode(many)).toContain('role="img" aria-label="Reader 1 · Reader 2: 0.91"');
    expect(decode(many)).toContain('aria-label="Reader 1: 40, cases read"');
    expect(decode(many)).toContain('aria-label="Reader 2: No value"');
  });

  it('says how the keyboard moves, as the description of the group', () => {
    const id = /<svg[^>]*aria-describedby="([^"]+)"/.exec(many)![1]!;
    expect(many).toContain(`<span id="${id}" class="sr-only">Arrow keys move between cells.</span>`);
  });

  it('shows the scale under the grid with its ends and what the number is', () => {
    expect(keyWords(many)).toEqual(['0.00', '1.00', 'Mean overlap (Dice)']);
  });

  it('is never scaled: text is 12 px and 11 px at any width, and one unit is one pixel', () => {
    for (const width of [320, 360, 760]) {
      const html = renderToStaticMarkup(<HeatGrid {...gridMany} width={width} summary={summary} />);
      expect(drawn(html).unscaled, `${width}`).toBe(true);
      expect(Math.min(...fontSizes(html)), `${width}`).toBeGreaterThanOrEqual(11);
      expect(drawn(html).width, `${width}`).toBeLessThanOrEqual(width);
      expect(cellTexts(html)).toHaveLength(12);
    }
  });

  it('keeps a least cell width and scrolls sideways when 20 columns do not fit', () => {
    const columns = Array.from({ length: 20 }, (_, i) => `Label ${i + 1}`);
    const html = renderToStaticMarkup(<HeatGrid rows={['a', 'b']} columns={columns} values={[columns.map(() => 0.5), columns.map(() => 0.25)]} width={360} summary="s" />);
    // The drawing is wider than its box, which is the part that scrolls; the page around it is not widened.
    expect(drawn(html).width).toBeGreaterThan(360);
    expect(html).toMatch(/<div class="relative w-full" style="max-width:360px"><div data-chart-scroll="" class="w-0 min-w-full overflow-x-auto/);
    const widths = [...html.matchAll(/<g data-mark[^>]*>(<rect[^>]*>)/g)].map((m) => attr(m[1]!, 'width'));
    // Wide enough for "0.50" at 12 px (about 27 px), with air.
    expect(Math.min(...widths)).toBeGreaterThanOrEqual(30);
    expect(cellTexts(html)).toHaveLength(40);
    expect(Math.min(...fontSizes(html))).toBeGreaterThanOrEqual(11);
  });

  it('breaks a column label that does not fit onto a second line', () => {
    const html = renderToStaticMarkup(<HeatGrid rows={['a']} columns={['100 to 199', '200 to 299', '300 to 399', '400 to 499', '500 or more']} values={[[0.1, 0.2, 0.3, 0.4, 0.5]]} width={320} summary="s" />);
    expect(html).toContain('>100 to</text>');
    expect(html).toContain('>199</text>');
    expect(html).not.toContain('100 t…');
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

/** The marks of a strip, with the box of each one's first shape. */
function stripMarks(html: string) {
  return [...html.matchAll(/<g data-mark="(\d+)"[^>]*aria-label="([^"]*)"[^>]*data-kind="(\w+)"[^>]*>(<(?:rect|path)[^>]*>)/g)].map((m) => {
    const tag = m[4]!;
    if (tag.startsWith('<rect')) return { kind: m[3]!, name: decode(m[2]!), x: attr(tag, 'x'), y: attr(tag, 'y'), width: attr(tag, 'width'), height: attr(tag, 'height') };
    // A hollow cell is a path: its top edge runs from its left to its right side.
    const top = /d="M([\d.]+) ([\d.]+)H([\d.]+)/.exec(tag)!;
    return { kind: m[3]!, name: decode(m[2]!), x: Number(top[1]), y: Number(top[2]), width: Number(top[3]) - Number(top[1]), height: Number.NaN };
  });
}
/** The track of the first row: where the strip starts and how wide it is. */
function track(html: string) {
  const tag = /<rect[^>]*class="fill-raised[^"]*"[^>]*>/.exec(html)![0];
  return { x: attr(tag, 'x'), y: attr(tag, 'y'), width: attr(tag, 'width'), height: attr(tag, 'height') };
}

describe('SliceStrip (criteria 1, 7)', () => {
  const summary = 'Where each label is drawn: 3 labels, slices 42 to 52.';
  const empty = renderToStaticMarkup(<SliceStrip rows={[]} range={[0, 99]} summary={summary} empty="Draw or run a model to see where each label is." />);
  const one = renderToStaticMarkup(<SliceStrip rows={stripOne} range={[0, 29]} summary={summary} />);
  const many = renderToStaticMarkup(<SliceStrip rows={stripMany} range={[0, 99]} current={52} summary={summary} onSelect={() => undefined} />);
  const values = renderToStaticMarkup(
    <SliceStrip rows={stripValues} range={[40, 60]} summary="Lowest overlap by slice." valueTitle="Lowest overlap (Dice)" reference={{ value: 0.8, label: 'mean 0.80' }} />
  );

  it('matches the snapshots: empty, one row, many rows, value bars', () => {
    expect(pretty(empty)).toMatchSnapshot('empty');
    expect(pretty(one)).toMatchSnapshot('one row');
    expect(pretty(many)).toMatchSnapshot('many rows');
    expect(pretty(values)).toMatchSnapshot('value bars');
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

  it('places slice k at its share of the strip, and a bar at its share of the row height', () => {
    // 100 slices on the strip: slice k starts k hundredths of the way along, on a whole pixel.
    const t = track(many);
    const marks = stripMarks(many);
    for (const [name, k] of [['Liver: Slice 42', 41], ['Liver: Slice 45', 44], ['Spleen: Slice 52', 51]] as const) {
      expect(marks.find((m) => m.name === name)!.x, name).toBe(Math.round(t.x + (k / 100) * t.width));
    }
    // 4.94 px a slice, with edges on whole pixels: a cell is 4 or 5 px wide.
    expect(t.width / 100).toBeCloseTo(4.94, 2);
    expect([4, 5]).toContain(marks[1]!.x - marks[0]!.x);
    // A cell without a value fills the row.
    expect(marks[0]!.height).toBe(t.height);

    // Value rows are 48 px high over 0 to 1: 0.91 is 44 px, 0.74 is 36 px, 0.4 is 19 px, each standing on the row's base line.
    const v = track(values);
    const bars = stripMarks(values);
    expect(v.height).toBe(48);
    expect(bars.slice(0, 3).map((b) => b.height)).toEqual([44, 36, 19]);
    for (const b of bars.slice(0, 3)) expect(b.y + b.height).toBe(v.y + v.height);
    // The reference line at 0.80 is 38 px up from the base line.
    const line = /<line[^>]*stroke-dasharray="6 4"[^>]*>/.exec(values)![0];
    expect(attr(line, 'y1')).toBe(v.y + v.height - 38);
    expect(attr(line, 'x1')).toBe(v.x);
    expect(attr(line, 'x2')).toBe(v.x + v.width);
  });

  it('draws hollow cells that touch as one hollow run, closed by whatever cell comes next', () => {
    const cells: SliceStripRow['cells'] = [
      { index: 10, mark: 'outline', note: 'gap' },
      { index: 11, mark: 'outline', note: 'gap' },
      { index: 12 },
    ];
    const sides = (html: string) => [...html.matchAll(/data-kind="outline"[^>]*><path d="([^"]+)"/g)].map((m) => count(m[1]!, /V/g));
    // Narrow cells touch. The run has a left edge where nothing comes before it and none between its
    // cells; on the right the solid cell closes it, so the hollow keeps its full width there.
    const narrow = renderToStaticMarkup(<SliceStrip rows={[{ id: 'a', label: 'A', cells }]} range={[0, 149]} summary="s" />);
    expect(sides(narrow)).toEqual([1, 0]);
    expect(narrow).toMatch(/data-mark="0"[^>]*><path d="M(\d+) [\d.]+H\d+M\d+ [\d.]+H\d+M[\d.]+ [\d.]+V[\d.]+"/);
    // A hollow run that ends in the open has its own right edge.
    const open = renderToStaticMarkup(<SliceStrip rows={[{ id: 'a', label: 'A', cells: cells.slice(0, 2) }]} range={[0, 149]} summary="s" />);
    expect(sides(open)).toEqual([1, 1]);
    // Wide cells have air between them: each is its own box.
    const wide = renderToStaticMarkup(<SliceStrip rows={[{ id: 'a', label: 'A', cells }]} range={[0, 19]} summary="s" />);
    expect(sides(wide)).toEqual([2, 2]);
  });

  it('makes every cell a keyboard target, one in the Tab order, named like its tooltip', () => {
    expect(count(many, /tabindex="0"/g)).toBe(1);
    expect(count(many, /tabindex="-1"/g)).toBe(6);
    // With onSelect a cell can be activated, so it is a button; without, an image.
    expect(decode(many)).toContain('role="button" aria-label="Liver: Slice 44, gap"');
    expect(decode(one)).toContain('role="img" aria-label="Liver: Slice 13"');
    expect(decode(values)).toContain('aria-label="All labels · Slice 52: 0.74"');
    expect(decode(values)).toContain('aria-label="All labels: Slice 54, one reader only"');
    expect(many).toContain('class="sr-only">Arrow keys move between cells. Enter goes to the slice.</span>');
  });

  it('counts slices from 1 wherever a person reads them: names, playhead, ticks and table', () => {
    expect(sliceNumber(0)).toBe(1);
    expect(sliceNumber(77)).toBe(78);
    // Index 52 is on screen: the playhead reads 53, as the viewer's "53/100" would.
    expect(/data-testid="slice-playhead">.*?<text[^>]*>(\d+)<\/text>/.exec(many)![1]).toBe('53');
    // 154 slices: ticks at the round numbers a person reads (25, 50, …), each over the slice with that number.
    const rows = [{ id: 'a', label: 'A', cells: [{ index: 0 }, { index: 153 }] }];
    const html = renderToStaticMarkup(<SliceStrip rows={rows} range={[0, 153]} current={77} summary="s" />);
    const t = track(html);
    const ticks = [...html.matchAll(/data-testid="slice-tick"><line x1="([\d.]+)"[^>]*><\/line><text[^>]*>(\d+)<\/text>/g)].map((m) => ({ x: Number(m[1]), n: Number(m[2]) }));
    expect(ticks.map((k) => k.n)).toEqual([25, 50, 75, 100, 125, 150]);
    for (const k of ticks) expect(k.x).toBeCloseTo(t.x + ((k.n - 1 + 0.5) / 154) * t.width, 6);
    expect(/data-testid="slice-playhead">.*?<text[^>]*>(\d+)<\/text>/.exec(html)![1]).toBe('78');
    expect(decode(html)).toContain('aria-label="A: Slice 1"');
    expect(decode(html)).toContain('aria-label="A: Slice 154"');
    expect(sliceStripTable(rows).rows).toEqual([['A', 1], ['A', 154]]);
    // An axis that is not slices can say its own numbers.
    const own = renderToStaticMarkup(<SliceStrip rows={rows} range={[0, 153]} indexTitle="Frame" indexLabel={String} summary="s" />);
    expect(decode(own)).toContain('aria-label="A: Frame 0"');
    expect(own).toContain('>50</text>');
  });

  it('marks the current index and writes the row notes', () => {
    expect(many).toContain('data-testid="slice-playhead"');
    expect(many).toContain('>1 gap</text>');
    expect(one).not.toContain('slice-playhead');
    expect(values).toContain('>mean 0.80</text>');
  });

  it('draws the reference line in the text colour over a band of the surface colour', () => {
    const lines = [...values.matchAll(/data-testid="slice-reference">(<line[^>]*>)<\/line>(<line[^>]*>)/g)][0]!;
    expect(lines[1]).toContain('stroke-panel');
    expect(attr(lines[1]!, 'stroke-width')).toBe(3.5);
    expect(lines[2]).toContain('stroke-fg');
    expect(lines[2]).toContain('stroke-dasharray="6 4"');
  });

  it('leaves out cells outside the range, in the chart and in its table; a range may be given either way round', () => {
    const html = renderToStaticMarkup(<SliceStrip rows={stripOne} range={[13, 20]} summary={summary} />);
    expect(count(html, /data-mark="\d+"/g)).toBe(2);
    expect(sliceStripTable(stripOne, {}, [13, 20]).rows).toEqual([['Liver', 14], ['Liver', 15]]);
    // Without a range the table has every cell.
    expect(sliceStripTable(stripOne).rows).toHaveLength(3);
    const turned = renderToStaticMarkup(<SliceStrip rows={stripOne} range={[20, 13]} summary={summary} />);
    expect(stripMarks(turned)).toEqual(stripMarks(html));
    expect(sliceStripTable(stripOne, {}, [20, 13]).rows).toEqual(sliceStripTable(stripOne, {}, [13, 20]).rows);
  });

  it('says where the current slice is when it lies outside the range', () => {
    const after = renderToStaticMarkup(<SliceStrip rows={stripOne} range={[0, 29]} current={180} summary="s" />);
    expect(after).not.toContain('slice-playhead');
    expect(notes(after)).toEqual(['Slice 181 is after the slices shown here.']);
    const before = renderToStaticMarkup(<SliceStrip rows={stripOne} range={[10, 29]} current={3} summary="s" />);
    expect(notes(before)).toEqual(['Slice 4 is before the slices shown here.']);
    expect(notes(many)).toEqual([]);
  });

  it('has a key in the drawing that names each shape, in the caller\'s words or the first note', () => {
    // Without words: the shapes that have a note are named by it; solid has no entry.
    expect(keyWords(many)).toEqual(['gap', 'to check']);
    expect(keyWords(values)).toEqual(['one reader only']);
    expect(keyWords(one)).toEqual([]);
    const titled = renderToStaticMarkup(
      <SliceStrip rows={stripMany} range={[0, 99]} markTitles={{ solid: 'Drawn', outline: 'Gap', hatch: 'To check', dot: 'Not used' }} summary="s" />
    );
    // Only shapes that are drawn get an entry.
    expect(keyWords(titled)).toEqual(['Drawn', 'Gap', 'To check']);
    // The key is inside the SVG, after the marks, so the image and forced colours carry it.
    expect(titled.indexOf('data-chart-key')).toBeGreaterThan(titled.lastIndexOf('data-mark'));
    expect(titled.indexOf('data-chart-key')).toBeLessThan(titled.indexOf('</svg>'));
  });

  it('judges off scale by the value as it is printed: a value that reads 0.00 on an axis from 0 is on it', () => {
    const cells: SliceStripCell[] = [-0.0001, 1.004, -0.006, 1.006].map((value, index) => ({ index, value }));
    const html = renderToStaticMarkup(<SliceStrip rows={[{ id: 'a', label: 'All', cells }]} range={[0, 3]} summary="s" />);
    expect(stripMarks(html).map((m) => m.name)).toEqual([
      'All · Slice 1: 0.00',
      'All · Slice 2: 1.00',
      'All · Slice 3: -0.01, off scale',
      'All · Slice 4: 1.01, off scale',
    ]);
    // A format that is not a plain number is judged by the value itself.
    const percent = renderToStaticMarkup(
      <SliceStrip rows={[{ id: 'a', label: 'All', cells }]} range={[0, 3]} format={(v) => `${Math.round(v * 100)} %`} summary="s" />
    );
    expect(stripMarks(percent).map((m) => m.name)).toEqual([
      'All · Slice 1: 0 %, off scale',
      'All · Slice 2: 100 %, off scale',
      'All · Slice 3: -1 %, off scale',
      'All · Slice 4: 101 %, off scale',
    ]);
  });

  it('draws a value outside the axis to the edge with a mark, and leaves out a value that is not a number', () => {
    const cells: SliceStripCell[] = [0.5, 1.7, -0.3, Number.NaN, Number.POSITIVE_INFINITY, 1].map((value, index) => ({ index, value }));
    const rows = [{ id: 'a', label: 'All', cells }];
    const html = renderToStaticMarkup(<SliceStrip rows={rows} range={[0, 5]} reference={{ value: 2, label: 'ref 2' }} summary="s" />);
    const marks = stripMarks(html);
    // NaN and Infinity are not drawn.
    expect(marks.map((m) => m.name)).toEqual(['All · Slice 1: 0.50', 'All · Slice 2: 1.70, off scale', 'All · Slice 3: -0.30, off scale', 'All · Slice 6: 1.00']);
    // 1.7 is as tall as the row, like 1.0, but carries the off-scale mark; -0.3 is the least bar with one.
    expect(marks.map((m) => m.height)).toEqual([24, 48, 2, 48]);
    expect(count(html, /data-off-scale=""/g)).toBe(2);
    expect(html).toMatch(/data-mark="1"[^>]*>.*?<path data-off-scale=""/);
    expect(html).not.toMatch(/data-mark="3"[^>]*><rect[^>]*><\/rect><path data-off-scale/);
    expect(keyWords(html)).toEqual(['Off scale']);
    expect(notes(html)).toEqual(['2 values cannot be drawn (not a number or infinite).']);
    expect(html).not.toContain('NaN');
    // A reference outside the axis is named, not drawn where it is not.
    expect(html).not.toContain('stroke-dasharray');
    expect(html).toContain('>ref 2, off scale</text>');
    // The table lists them as missing; the CSV leaves the field empty.
    expect(sliceStripTable(rows).rows.map((r) => r[2])).toEqual([0.5, 1.7, -0.3, null, null, 1]);
    expect(tableToCsv(sliceStripTable(rows)).split('\r\n')[4]).toBe('All,4,');
  });

  it('is never scaled: text is 11 px or more at any width, and one unit is one pixel', () => {
    for (const width of [320, 360, 760]) {
      for (const rows of [stripMany, stripValues]) {
        const html = renderToStaticMarkup(<SliceStrip rows={rows} range={[0, 99]} current={52} width={width} summary="s" />);
        expect(drawn(html).unscaled, `${width}`).toBe(true);
        expect(drawn(html).width, `${width}`).toBeLessThanOrEqual(width);
        expect(Math.min(...fontSizes(html)), `${width}`).toBeGreaterThanOrEqual(11);
      }
    }
    // Under the least width it keeps that width; its box scrolls.
    expect(drawn(renderToStaticMarkup(<SliceStrip rows={stripMany} range={[0, 99]} width={180} summary="s" />)).width).toBe(240);
  });

  it('caps the note at the end of a row and cuts what is longer', () => {
    const rows = [{ ...stripMany[0]!, note: '12 gaps, 3 slices to check, reviewed by two readers on the second pass' }];
    const html = renderToStaticMarkup(<SliceStrip rows={rows} range={[0, 99]} width={480} summary="s" />);
    const note = /<text[^>]*>(12 gaps[^<]*)<\/text>/.exec(html)![1]!;
    expect(note.endsWith('…')).toBe(true);
    // About 0.56 em a character at 11 px: the note stays within its 106 px column (22% of the width).
    expect(note.length * 11 * 0.56).toBeLessThanOrEqual(106);
    const t = track(html);
    expect(t.x + t.width + 8 + 106).toBeLessThanOrEqual(drawn(html).width);
  });
});

/*
 * Many slices. Made-up strips of 600 and 2,000 slices: no example image is
 * that long. Each has one gap and one hatched slice among solid ones.
 */
describe('SliceStrip with more slices than pixels', () => {
  const strip = (n: number, gapAt: number, hatchAt: number): SliceStripRow[] => [
    {
      id: 'a',
      label: 'A',
      cells: Array.from({ length: n }, (_, index): SliceStripCell =>
        index === gapAt ? { index, mark: 'outline', note: 'gap' } : index === hatchAt ? { index, mark: 'hatch', note: 'to check' } : { index }
      ),
    },
  ];

  for (const [n, gapAt, hatchAt, width] of [
    [600, 301, 450, 640],
    [2000, 1234, 77, 640],
    [600, 301, 450, 360],
    [2000, 1234, 77, 360],
  ] as const) {
    it(`${n} slices at ${width} px: the one gap and the one hatched slice each show as a column of 4 px or more`, () => {
      const html = renderToStaticMarkup(<SliceStrip rows={strip(n, gapAt, hatchAt)} range={[0, n - 1]} width={width} summary="s" />);
      const t = track(html);
      const cellW = t.width / n;
      expect(cellW).toBeLessThan(3);
      // The rule: under 3 px a slice, slices share columns of 4 px or more.
      const per = Math.ceil(4 / cellW);
      const marks = stripMarks(html);
      // The slices left over at the end join the last column, so no column is narrower than the rest.
      expect(marks).toHaveLength(Math.floor(n / per));
      expect(Math.min(...marks.map((m) => m.width))).toBeGreaterThanOrEqual(4);

      const gaps = marks.filter((m) => m.kind === 'outline');
      const hatched = marks.filter((m) => m.kind === 'hatch');
      expect(gaps).toHaveLength(1);
      expect(hatched).toHaveLength(1);
      expect(gaps[0]!.width).toBeGreaterThanOrEqual(4);
      expect(hatched[0]!.width).toBeGreaterThanOrEqual(4);
      // Each is drawn over the slice it stands for.
      const over = (m: { x: number; width: number }, index: number) => {
        const x = t.x + (index + 0.5) * cellW;
        // Column edges are on whole pixels, so allow half a pixel.
        return m.x - 0.5 <= x && x <= m.x + m.width + 0.5;
      };
      expect(over(gaps[0]!, gapAt)).toBe(true);
      expect(over(hatched[0]!, hatchAt)).toBe(true);
      // The hollow column is open across its width (no side edges against its solid neighbours), and the hatching has lines.
      expect(html).toMatch(/data-kind="outline"[^>]*><path d="M[\d.]+ [\d.]+H[\d.]+M[\d.]+ [\d.]+H[\d.]+"/);
      expect(count(/data-kind="hatch"[^>]*><rect[^>]*><\/rect><path d="([^"]+)"/.exec(html)![1]!, /M/g)).toBeGreaterThanOrEqual(3);

      // The chart says what a column is, and a column says what is in it.
      const lastHolds = n - (Math.floor(n / per) - 1) * per;
      expect(notes(html).join(' ')).toBe(
        `1 column = ${per} slices${lastHolds === per ? '' : ` (the last one ${lastHolds})`}; the table lists each slice.`
      );
      // The column names the slice that is not solid, so a reader knows which of its slices to open.
      const from = Math.floor(gapAt / per) * per;
      expect(gaps[0]!.name).toBe(`A: Slice ${from + 1} to ${Math.min(n, from + per)}, gap on slice ${gapAt + 1}`);
      expect(hatched[0]!.name).toMatch(new RegExp(`^A: Slice \\d+ to \\d+, to check on slice ${hatchAt + 1}$`));
      // The table still lists every slice.
      expect(sliceStripTable(strip(n, gapAt, hatchAt), {}, [0, n - 1]).rows).toHaveLength(n);
    });
  }

  it('a gap on the very last slice is not squeezed into a leftover column: the last column takes the slices left over', () => {
    // 155 slices do not divide into whole columns at this width.
    const n = 155;
    const html = renderToStaticMarkup(<SliceStrip rows={strip(n, n - 1, 20)} range={[0, n - 1]} width={360} summary="s" />);
    const per = Math.ceil(4 / (track(html).width / n));
    expect(per).toBeGreaterThan(1);
    expect(n % per).not.toBe(0);
    const marks = stripMarks(html);
    const slots = Math.floor(n / per);
    expect(marks).toHaveLength(slots);
    expect(Math.min(...marks.map((m) => m.width))).toBeGreaterThanOrEqual(4);
    const gap = marks.filter((m) => m.kind === 'outline');
    expect(gap).toHaveLength(1);
    expect(gap[0]).toBe(marks.at(-1));
    const from = (slots - 1) * per;
    expect(gap[0]!.name).toBe(`A: Slice ${from + 1} to ${n}, gap on slice ${n}`);
    expect(notes(html).join(' ')).toBe(`1 column = ${per} slices (the last one ${n - from}); the table lists each slice.`);
    // It ends where the strip ends.
    expect(gap[0]!.x + gap[0]!.width).toBeCloseTo(track(html).x + track(html).width, 0);
  });

  it('a column with several gaps names the first and says how many more', () => {
    const rows: SliceStripRow[] = [
      {
        id: 'a',
        label: 'A',
        cells: Array.from({ length: 2000 }, (_, index): SliceStripCell => ([1001, 1003, 1004].includes(index) ? { index, mark: 'outline', note: 'gap' } : { index })),
      },
    ];
    const html = renderToStaticMarkup(<SliceStrip rows={rows} range={[0, 1999]} width={640} summary="s" />);
    const gaps = stripMarks(html).filter((m) => m.kind === 'outline');
    expect(gaps).toHaveLength(1);
    expect(gaps[0]!.name).toMatch(/^A: Slice \d+ to \d+, gap on slice 1002 and 2 more$/);
  });

  it('a column names the slice it is drawn as first: the gap before a slice to check, whichever comes first in the data', () => {
    const marked: Record<number, SliceStripCell> = {
      1000: { index: 1000, mark: 'hatch', note: 'to check' },
      1001: { index: 1001, mark: 'outline', note: 'gap' },
      1002: { index: 1002, mark: 'hatch', note: 'to check' },
    };
    const rows: SliceStripRow[] = [{ id: 'a', label: 'A', cells: Array.from({ length: 2000 }, (_, index): SliceStripCell => marked[index] ?? { index }) }];
    const html = renderToStaticMarkup(<SliceStrip rows={rows} range={[0, 1999]} width={640} summary="s" />);
    const gaps = stripMarks(html).filter((m) => m.kind === 'outline');
    expect(gaps).toHaveLength(1);
    // The column is hollow and Enter goes to slice 1002, so that is said first.
    expect(gaps[0]!.name).toMatch(/^A: Slice \d+ to \d+, gap on slice 1002, to check on slice 1001 and 1 more$/);
  });

  // A caller with sparse data passes only the slices a label is on. Made-up rows: one slice left out inside the run.
  const sparse = (n: number, absent: number[]): SliceStripRow[] => [
    { id: 'a', label: 'A', cells: Array.from({ length: n }, (_, index) => ({ index })).filter((c) => !absent.includes(c.index)) },
  ];

  it('a slice with no cell inside a run is a hole at one slice a column', () => {
    const html = renderToStaticMarkup(<SliceStrip rows={sparse(154, [78])} range={[0, 153]} width={640} summary="s" />);
    const marks = stripMarks(html);
    expect(marks).toHaveLength(153);
    expect(marks.map((m) => m.name)).not.toContain('A: Slice 79');
    // The cells either side stop at the hole: 3 px and more of the track show between them.
    const [before, after] = [marks.find((m) => m.name === 'A: Slice 78')!, marks.find((m) => m.name === 'A: Slice 80')!];
    expect(after.x - (before.x + before.width)).toBeGreaterThanOrEqual(3);
  });

  for (const [n, width] of [
    [154, 360],
    [2000, 640],
    [2000, 360],
  ] as const) {
    it(`a slice with no cell inside a run still shows when ${n} slices share columns at ${width} px: its column is hollow`, () => {
      const at = Math.floor(n / 2) + 1;
      const html = renderToStaticMarkup(<SliceStrip rows={sparse(n, [at])} range={[0, n - 1]} width={width} summary="s" />);
      const marks = stripMarks(html);
      expect(marks.length).toBeLessThanOrEqual(n / 2);
      const hollow = marks.filter((m) => m.kind === 'outline');
      expect(hollow).toHaveLength(1);
      expect(hollow[0]!.width).toBeGreaterThanOrEqual(4);
      expect(hollow[0]!.name).toMatch(new RegExp(`^A: Slice (\\d+) to (\\d+), nothing on slice ${at + 1}$`));
      const [, from, to] = /Slice (\d+) to (\d+)/.exec(hollow[0]!.name)!;
      expect(Number(from)).toBeLessThanOrEqual(at + 1);
      expect(Number(to)).toBeGreaterThanOrEqual(at + 1);
      // The key says what a hollow column is, with or without words from the caller.
      expect(keyWords(html)).toEqual(['Nothing there']);
      const titled = renderToStaticMarkup(
        <SliceStrip rows={sparse(n, [at])} range={[0, n - 1]} width={width} markTitles={{ solid: 'Drawn', outline: 'Not drawn' }} summary="s" />
      );
      expect(keyWords(titled)).toEqual(['Drawn', 'Not drawn']);
    });
  }

  it('slices before a row starts and after it ends are not holes', () => {
    const rows: SliceStripRow[] = [{ id: 'a', label: 'A', cells: Array.from({ length: 400 }, (_, i) => ({ index: 700 + i })) }];
    const html = renderToStaticMarkup(<SliceStrip rows={rows} range={[0, 1999]} width={640} summary="s" />);
    expect(stripMarks(html).filter((m) => m.kind !== 'solid')).toEqual([]);
    expect(keyWords(html)).toEqual([]);
  });

  it('sliceColumns: an index with no cell between the first and the last cell makes its column hollow, and Enter goes to it', () => {
    const cells: SliceStripCell[] = [2, 3, 4, 6, 7, 8, 9, 10, 13].map((index) => ({ index }));
    expect(sliceColumns(cells, 0, 4, 'lowest', 15).map((c) => [c.from, c.to, c.mark, c.pick, c.absent])).toEqual([
      // 0 and 1 are before the row starts: not holes.
      [0, 3, 'solid', 2, []],
      [4, 7, 'outline', 5, [5]],
      [8, 11, 'outline', 11, [11]],
      // 12 is a hole; 14 and 15 are after the row ends.
      [12, 15, 'outline', 12, [12]],
    ]);
    // A column with nothing in it at all, inside the run, is drawn too.
    const far: SliceStripCell[] = [0, 1, 2, 3, 12, 13].map((index) => ({ index }));
    expect(sliceColumns(far, 0, 4, 'lowest', 15).map((c) => [c.from, c.to, c.mark, c.pick, c.absent.length])).toEqual([
      [0, 3, 'solid', 0, 0],
      [4, 7, 'outline', 4, 4],
      [8, 11, 'outline', 8, 4],
      [12, 15, 'solid', 12, 0],
    ]);
    // One index a column: every cell on its own, and no column for a hole.
    expect(sliceColumns(cells, 0, 1, 'lowest', 15).map((c) => c.absent.length)).toEqual(cells.map(() => 0));
  });

  it('keeps the last tick label inside the drawing when rows have no note', () => {
    const html = renderToStaticMarkup(<SliceStrip rows={sparse(2000, [])} range={[0, 1999]} width={640} summary="s" />);
    const width = Number(/viewBox="0 0 ([\d.]+) /.exec(html)![1]);
    const ticks = [...html.matchAll(/<g data-testid="slice-tick"><line x1="([\d.]+)"[^>]*><\/line><text x="([\d.]+)"[^>]*>([^<]+)<\/text>/g)].map((m) => ({
      line: Number(m[1]),
      x: Number(m[2]),
      text: m[3]!,
    }));
    expect(ticks.at(-1)!.text).toBe('2000');
    // Text is centred on x: half its width must fit before the right edge (11 px text, about 0.56 em a character).
    for (const t of ticks) expect(t.x + (t.text.length * 11 * 0.56) / 2, t.text).toBeLessThanOrEqual(width);
    // The tick line stays over its slice; only the label moves in.
    const t = track(html);
    expect(ticks.at(-1)!.line).toBeCloseTo(t.x + (1999.5 / 2000) * t.width, 1);
    expect(ticks.at(-1)!.x).toBeLessThan(ticks.at(-1)!.line);
  });

  it('draws the playhead over the middle of the current slice, with its number', () => {
    const html = renderToStaticMarkup(<SliceStrip rows={sparse(120, [])} range={[0, 119]} current={77} width={640} summary="s" />);
    const t = track(html);
    const head = /<g aria-hidden="true" data-testid="slice-playhead"><line x1="([\d.]+)" x2="([\d.]+)"[^>]*><\/line><text[^>]*>([^<]+)<\/text>/.exec(html)!;
    expect(Number(head[1])).toBeCloseTo(t.x + (77.5 / 120) * t.width, 6);
    expect(head[2]).toBe(head[1]);
    expect(head[3]).toBe('78');
    // With slices sharing columns it is still over the slice, not over the column's middle.
    const many = renderToStaticMarkup(<SliceStrip rows={sparse(2000, [])} range={[0, 1999]} current={1500} width={640} summary="s" />);
    const tm = track(many);
    const x = Number(/data-testid="slice-playhead"><line x1="([\d.]+)"/.exec(many)![1]);
    expect(x).toBeCloseTo(tm.x + (1500.5 / 2000) * tm.width, 6);
  });

  it('154 slices at 640 px have 3 px or more each and are not grouped', () => {
    const html = renderToStaticMarkup(<SliceStrip rows={strip(154, 60, 100)} range={[0, 153]} width={640} summary="s" />);
    expect(stripMarks(html)).toHaveLength(154);
    expect(notes(html)).toEqual([]);
  });

  it('a column of value bars is drawn at its lowest value, or its highest when asked', () => {
    const rows = [{ id: 'a', label: 'A', cells: Array.from({ length: 1000 }, (_, index) => ({ index, value: index === 500 ? 0.25 : 0.75 })) }];
    const low = renderToStaticMarkup(<SliceStrip rows={rows} range={[0, 999]} width={640} summary="s" />);
    const heights = stripMarks(low).map((m) => m.height);
    // Rows of value bars are 48 px: 0.75 is 36 px and the one column that holds 0.25 is 12 px.
    expect(heights.filter((h) => h === 12)).toHaveLength(1);
    expect(heights.filter((h) => h === 36)).toHaveLength(heights.length - 1);
    expect(notes(low).join(' ')).toMatch(/^1 column = \d+ slices(?: \(the last one \d+\))?, drawn at its lowest value; the table lists each slice\.$/);
    expect(decode(low)).toMatch(/aria-label="A · Slice \d+ to \d+: lowest 0\.25"/);
    const high = renderToStaticMarkup(<SliceStrip rows={rows} range={[0, 999]} width={640} combine="highest" summary="s" />);
    expect(new Set(stripMarks(high).map((m) => m.height))).toEqual(new Set([36]));
  });

  it('sliceColumns: the mark that most needs a look wins, and Enter goes to the slice that has it', () => {
    const cells: SliceStripCell[] = [
      { index: 0 },
      { index: 1, mark: 'hatch', note: 'to check' },
      { index: 2, mark: 'outline', note: 'gap' },
      { index: 3 },
      { index: 4, value: 0.4 },
      { index: 5, mark: 'dot' },
      { index: 6, value: 0.2 },
      // 7 and 8 have plain cells: an index without a cell inside the run would count as a hole (see the test for that above).
      { index: 7 },
      { index: 8 },
      { index: 9, mark: 'hatch' },
    ];
    const columns = sliceColumns(cells, 0, 4);
    expect(columns.map((c) => [c.slot, c.from, c.to, c.mark, c.pick, c.cells.length])).toEqual([
      [0, 0, 3, 'outline', 2, 4],
      [1, 4, 7, 'dot', 5, 4],
      [2, 8, 11, 'hatch', 9, 2],
    ]);
    expect(columns[1]!.value).toBe(0.2);
    expect(sliceColumns(cells, 0, 4, 'highest')[1]!.value).toBe(0.4);
    // Given the last index, the slices left over join the last column: 10 slices in columns of 4 are 0 to 3 and 4 to 9.
    expect(sliceColumns(cells, 0, 4, 'lowest', 9).map((c) => [c.slot, c.from, c.to, c.mark, c.cells.length])).toEqual([
      [0, 0, 3, 'outline', 4],
      [1, 4, 9, 'hatch', 6],
    ]);
    // One slice a column: every cell on its own.
    expect(sliceColumns(cells, 0, 1).map((c) => c.pick)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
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

/** The dots of a strip: name, kind and centre. */
function dots(html: string) {
  return [...html.matchAll(/<(circle|path) data-mark="(\d+)"[^>]*>/g)].map((m) => {
    const tag = m[0];
    const d = /M([-\d.]+) ([-\d.]+)/.exec(/ d="([^"]+)"/.exec(tag)?.[1] ?? '');
    return {
      name: decode(/aria-label="([^"]*)"/.exec(tag)![1]!),
      kind: /data-kind="(\w+)"/.exec(tag)![1]!,
      // A triangle starts at its tip: 4 px out from its centre.
      x: m[1] === 'circle' ? attr(tag, 'cx') : Number(d![1]),
      y: m[1] === 'circle' ? attr(tag, 'cy') : Number(d![2]),
    };
  });
}
/** The ends of the axis line. */
function axis(html: string) {
  const tag = /<line[^>]*class="stroke-line-strong[^"]*"[^>]*>/.exec(html)![0];
  return { x0: attr(tag, 'x1'), x1: attr(tag, 'x2') };
}

describe('DotStrip (criteria 1, 7)', () => {
  const summary = 'Volume of each label across 4 cases; 1 outlier.';
  const empty = renderToStaticMarkup(<DotStrip rows={[]} {...titles} summary={summary} empty="This comparison has no segmentation results." />);
  const one = renderToStaticMarkup(<DotStrip rows={dotsOne} {...titles} summary={summary} />);
  const many = renderToStaticMarkup(<DotStrip rows={dotsMany} {...titles} scale="log" summary={summary} />);

  it('matches the snapshots: empty, one row, many rows', () => {
    expect(pretty(empty)).toMatchSnapshot('empty');
    expect(pretty(one)).toMatchSnapshot('one row');
    expect(pretty(many)).toMatchSnapshot('many rows');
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

  it('places the median tick and the dots by value on the axis', () => {
    // A linear axis from 0 to 100: the plot runs between the axis ends less 6 px (a dot's radius and 2 px of air).
    const rows: DotStripRow[] = [{ id: 'a', label: 'A', median: 50, spread: [25, 75], points: [{ id: 'p', label: 'P', value: 0 }, { id: 'q', label: 'Q', value: 100 }, { id: 'r', label: 'R', value: 20 }] }];
    const html = renderToStaticMarkup(<DotStrip rows={rows} valueTitle="V" domain={[0, 100]} summary="s" />);
    const { x0, x1 } = axis(html);
    const [lo, hi] = [x0 + 6, x1 - 6];
    const median = /<line[^>]*data-testid="dot-median"[^>]*>/.exec(html)![0];
    expect(attr(median, 'x1')).toBeCloseTo((lo + hi) / 2, 6);
    expect(attr(median, 'x2')).toBeCloseTo((lo + hi) / 2, 6);
    expect(dots(html).map((d) => d.x)).toEqual([lo, lo + 0.2 * (hi - lo), hi]);
    const spread = /<line[^>]*stroke-linecap="round"[^>]*>/.exec(html)![0];
    expect(attr(spread, 'x1')).toBeCloseTo(lo + 0.25 * (hi - lo), 6);
    expect(attr(spread, 'x2')).toBeCloseTo(lo + 0.75 * (hi - lo), 6);
  });

  it('names each shape in a key, so nothing rests on colour', () => {
    expect(keyWords(many)).toEqual(['Case', 'Outlier', 'Median', '10th to 90th percentile']);
    // An entry appears only for a shape that is drawn.
    expect(keyWords(one)).toEqual(['Case']);
    expect(many).toContain('>Volume (mL), log scale</text>');
  });

  it('says how many points each row has', () => {
    const counts = (html: string) => [...html.matchAll(/<text data-testid="dot-count"[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]);
    expect(counts(many)).toEqual(['4 cases', '2 cases', '0 cases']);
    expect(counts(one)).toEqual(['1 case']);
    const own = renderToStaticMarkup(<DotStrip rows={dotsOne} valueTitle="V" pointTitle="Study" pointPlural="studies" summary="s" />);
    expect(counts(own)).toEqual(['1 study']);
    // Words too long for the end of a row are left to the key; the number stays.
    const wordy = renderToStaticMarkup(<DotStrip rows={dotsMany} valueTitle="V" pointTitle="One case from the test set" summary="s" />);
    expect(counts(wordy)).toEqual(['4', '2', '0']);
  });

  it('makes every point a keyboard target, one in the Tab order, named like its tooltip', () => {
    expect(count(many, /tabindex="0"/g)).toBe(1);
    expect(count(many, /tabindex="-1"/g)).toBe(5);
    expect(decode(many)).toContain('role="img" aria-label="Liver · Case 07: 2950, Outlier"');
    expect(decode(many)).toContain('aria-label="Spleen · Case 01: 180"');
    expect(many).toContain('class="sr-only">Arrow keys move between dots.</span>');
  });

  it('keeps crowded dots apart by stepping them off the centre line', () => {
    const ys = dots(many).map((d) => d.y);
    expect(new Set(ys.slice(0, 3)).size).toBeGreaterThan(1);
  });

  it('has one pointer target per row and none on the dots, so a dot cannot take the pointer from its neighbour', () => {
    expect(count(many, /data-testid="dot-row-target"/g)).toBe(3);
    // The marks are single shapes: no larger invisible circle sits over a neighbour.
    expect(count(many, /<circle[^>]*data-export="skip"/g)).toBe(0);
    expect(many).not.toMatch(/<circle[^>]*r="9"/);
  });

  it('is never scaled: text is 11 px or more at any width, and the key wraps inside the drawing', () => {
    const long = {
      valueTitle: 'Volume of the label in millilitres',
      pointTitle: 'One case from the test set',
      spreadTitle: '10th to 90th percentile of the cases in this comparison',
      outlierTitle: 'Further than 1.5 times the interquartile range',
    };
    const rows: DotStripRow[] = [{ ...dotsMany[0]!, label: 'Left kidney, upper pole, anterior segment (reader 2)' }];
    for (const width of [320, 360, 760]) {
      const html = renderToStaticMarkup(<DotStrip rows={rows} {...long} width={width} summary="s" />);
      const size = drawn(html);
      expect(size.unscaled, `${width}`).toBe(true);
      expect(size.width, `${width}`).toBeLessThanOrEqual(width);
      expect(Math.min(...fontSizes(html)), `${width}`).toBeGreaterThanOrEqual(11);
      // Every key entry ends inside the drawing (18 px for its shape, about 0.56 em a character at 11 px).
      const key = /<g[^>]*data-chart-key="">(.*)$/s.exec(html)![1]!;
      const entries = [...key.matchAll(/<text x="([\d.]+)" y="([\d.]+)"[^>]*>([^<]*)<\/text>/g)].map((m) => ({ x: Number(m[1]), y: Number(m[2]), text: decode(m[3]!) }));
      expect(entries).toHaveLength(4);
      for (const e of entries) expect(e.x + e.text.length * 11 * 0.56, `${width}: ${e.text}`).toBeLessThanOrEqual(size.width + 0.5);
      // These words do not fit on one line at any of these widths: the key takes more.
      expect(new Set(entries.map((e) => e.y)).size, `${width}`).toBeGreaterThan(1);
      // The long row label is cut, not run into the plot.
      expect(html).toMatch(/>Left kidney[^<]*…<\/text>/);
    }
  });
});

/*
 * Tied and crowded dots. Made up: rows of equal and of close values, to
 * check that no two dots that could be told apart are put in one place.
 */
describe('DotStrip with tied and crowded values', () => {
  it('draws an outlier ring last among dots of the same value, so no dot covers it', () => {
    // Seven cases at one value fill the five lanes: two land on others. The outlier is first in the data.
    const points = Array.from({ length: 7 }, (_, i) => ({ id: `p${i}`, label: `Case ${i}`, value: 50, ...(i === 0 ? { outlier: true } : {}) }));
    const rows: DotStripRow[] = [{ id: 'a', label: 'Liver', points: [...points, { id: 'low', label: 'Low', value: 10 }, { id: 'high', label: 'High', value: 90 }] }];
    const marks = dots(renderToStaticMarkup(<DotStrip rows={rows} valueTitle="V" summary="s" />));
    expect(marks.map((m) => m.kind)).toEqual(['dot', 'dot', 'dot', 'dot', 'dot', 'dot', 'dot', 'ring', 'dot']);
    expect(marks[7]!.name).toMatch(/^Liver · Case 0: 50, Outlier/);
    // Whatever shares the ring's place was drawn before it.
    const ring = marks[7]!;
    const under = marks.filter((m, i) => i !== 7 && m.x === ring.x && m.y === ring.y);
    expect(under.length).toBeGreaterThan(0);
    for (const m of under) expect(marks.indexOf(m)).toBeLessThan(7);
  });

  const row = (values: number[]): DotStripRow[] => [{ id: 'a', label: 'Liver', points: values.map((value, i) => ({ id: `p${i + 1}`, label: `Case ${String(i + 1).padStart(2, '0')}`, value })) }];
  const centres = (html: string) => dots(html).map((d) => `${d.x},${d.y}`);

  it('placeDots: tied dots take one lane each; with more dots than lanes, a dot lands on another and is flagged', () => {
    expect(placeDots([10, 10, 10], 9).map((d) => d.lane)).toEqual([0, -8.5, 8.5]);
    expect(placeDots([10, 10, 10], 9).some((d) => d.covered)).toBe(false);
    expect(new Set(placeDots([10, 10, 10, 10, 10], 9).map((d) => d.lane)).size).toBe(5);
    const six = placeDots([10, 10, 10, 10, 10, 10], 9);
    expect(six.filter((d) => d.covered)).toHaveLength(1);
    // Far apart: all on the centre line.
    expect(placeDots([0, 9, 18, 40], 9).map((d) => d.lane)).toEqual([0, 0, 0, 0]);
    // When every lane is crowded, the dot goes where the last one is furthest away.
    expect(placeDots([0, 1, 2, 3, 4, 5], 9).map((d) => d.lane)).toEqual([0, -8.5, 8.5, -4.25, 4.25, 0]);
  });

  it('three tied values are three dots with three centres', () => {
    const html = renderToStaticMarkup(<DotStrip rows={row([1500, 1500, 1500])} valueTitle="V" pointTitle="Case" summary="s" />);
    expect(new Set(centres(html)).size).toBe(3);
    expect(notes(html)).toEqual([]);
    expect(dots(html).map((d) => d.name)).toEqual(['Liver · Case 01: 1500', 'Liver · Case 02: 1500', 'Liver · Case 03: 1500']);
  });

  it('thirty close values are thirty dots, no two with the same centre', () => {
    // On an axis from 1,000 to 2,000 these thirty values lie within 26 px of each other: far more dots than fit side by side.
    const html = renderToStaticMarkup(<DotStrip rows={row(Array.from({ length: 30 }, (_, i) => 1400 + i * 2))} domain={[1000, 2000]} valueTitle="V" pointTitle="Case" summary="s" />);
    const all = dots(html);
    expect(all).toHaveLength(30);
    expect(Math.max(...all.map((d) => d.x)) - Math.min(...all.map((d) => d.x))).toBeLessThan(26);
    expect(new Set(centres(html)).size).toBe(30);
    // The nearest centre to a dot's own centre is its own: every other dot is at least half a pixel away.
    for (const [i, a] of all.entries()) {
      for (const b of all.slice(i + 1)) expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(0.5);
    }
  });

  it('says so when dots land on each other, in a note and in the tooltip of each', () => {
    // Eight equal values on five lanes: three land on a dot that is already there.
    const html = renderToStaticMarkup(<DotStrip rows={row([7, 7, 7, 7, 7, 7, 7, 7, 30])} valueTitle="V" pointTitle="Case" summary="s" />);
    expect(notes(html).join(' ')).toBe('3 cases are drawn on top of another. The table lists every one.');
    const names = dots(html).map((d) => d.name);
    // Lanes are filled in turn: the first three lanes hold two dots each, the last two one each.
    expect(names.filter((n) => n.endsWith(', 1 more at this place'))).toHaveLength(6);
    expect(names).toContain('Liver · Case 09: 30');
    expect(dotStripTable(row([7, 7, 7, 7, 7, 7, 7, 7, 30]), { valueTitle: 'V' }).rows).toHaveLength(9);
    const single = renderToStaticMarkup(<DotStrip rows={row([7, 7, 7, 7, 7, 7])} valueTitle="V" pointTitle="Case" summary="s" />);
    expect(notes(single).join(' ')).toBe('1 case is drawn on top of another. The table lists every one.');
  });

  it('lays out 2,000 dots in one pass', () => {
    // Deterministic made-up values. The old layout compared every dot with every dot before it.
    let seed = 11;
    const next = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const xs = Array.from({ length: 200_000 }, () => next() * 500).sort((a, b) => a - b);
    const start = performance.now();
    expect(placeDots(xs, 9)).toHaveLength(200_000);
    // Linear: 200,000 dots take a few milliseconds. Quadratic would take minutes.
    expect(performance.now() - start).toBeLessThan(2000);
  });
});

describe('DotStrip with values that have no place on the axis', () => {
  it('log axis: zero and negative values are triangles at the low end, and a value that is not a number is left out', () => {
    const values = [0, -5, 1, 10, 100, 1000, Number.NaN];
    const rows: DotStripRow[] = [{ id: 'a', label: 'Liver', points: values.map((value, i) => ({ id: `p${i}`, label: `Case ${i}`, value })) }];
    const html = renderToStaticMarkup(<DotStrip rows={rows} valueTitle="Volume (mL)" pointTitle="Case" scale="log" summary="s" />);
    const { x0, x1 } = axis(html);
    const marks = dots(html);
    expect(marks.map((m) => [m.name, m.kind])).toEqual([
      ['Liver · Case 1: -5, off scale', 'off'],
      ['Liver · Case 0: 0, off scale', 'off'],
      ['Liver · Case 2: 1', 'dot'],
      ['Liver · Case 3: 10', 'dot'],
      ['Liver · Case 4: 100', 'dot'],
      ['Liver · Case 5: 1000', 'dot'],
    ]);
    // Everything that is drawn is inside the plot; nothing is at x = 0 or left of the axis.
    for (const m of marks) {
      expect(m.x, m.name).toBeGreaterThanOrEqual(x0);
      expect(m.x, m.name).toBeLessThanOrEqual(x1);
    }
    // The two off-scale values are at the low end, apart from each other, and left of the dot for 1.
    expect(marks[0]!.y).not.toBe(marks[1]!.y);
    expect(marks[0]!.x).toBeLessThan(marks[2]!.x);
    expect(keyWords(html)).toEqual(['Case', 'Off scale']);
    expect(notes(html)).toEqual(['1 value cannot be drawn (not a number or infinite).']);
    expect(html).not.toContain('NaN');
    // The count at the end of the row is of all the points, as the table is.
    expect(html).toContain('>7 cases</text>');
    expect(dotStripTable(rows, { valueTitle: 'V' }).rows.map((r) => r[2])).toEqual([0, -5, 1, 10, 100, 1000, null]);
  });

  it('a domain narrower than the data: values beyond it are triangles at its ends, inside the drawing', () => {
    const rows: DotStripRow[] = [
      { id: 'a', label: 'Liver', median: 5000, spread: [-50, 9000], points: [{ id: 'p0', label: 'c0', value: 10 }, { id: 'p1', label: 'c1', value: 500 }, { id: 'p2', label: 'c2', value: -200 }, { id: 'p3', label: 'c3', value: Number.NaN }] },
    ];
    const html = renderToStaticMarkup(<DotStrip rows={rows} valueTitle="V" domain={[0, 100]} summary="s" />);
    const { x0, x1 } = axis(html);
    const marks = dots(html);
    expect(marks.map((m) => [m.name, m.kind])).toEqual([
      ['Liver · c2: -200, off scale', 'off'],
      ['Liver · c0: 10', 'dot'],
      ['Liver · c1: 500, off scale', 'off'],
    ]);
    for (const m of marks) {
      expect(m.x).toBeGreaterThanOrEqual(x0);
      expect(m.x).toBeLessThanOrEqual(x1);
    }
    // A median outside the axis is not drawn at a place it is not; the spread bar is cut at the axis ends.
    expect(html).not.toContain('dot-median');
    const spread = /<line[^>]*stroke-linecap="round"[^>]*>/.exec(/^(.*?)<g[^>]*data-chart-key/s.exec(html)![1]!)![0];
    expect(attr(spread, 'x1')).toBe(x0 + 6);
    expect(attr(spread, 'x2')).toBe(x1 - 6);
    // Each cut end carries the off-scale triangle, pointing the way the bar goes on.
    const cuts = [...html.matchAll(/<path data-testid="dot-spread-off" data-side="(low|high)" d="M([\d.]+) ([\d.]+)/g)].map((m) => [m[1], Number(m[2])]);
    expect(cuts.map((c) => c[0])).toEqual(['low', 'high']);
    expect(cuts[0]![1]).toBeLessThan(x0 + 6);
    expect(cuts[0]![1]).toBeGreaterThanOrEqual(x0);
    expect(cuts[1]![1]).toBeGreaterThan(x1 - 6);
    expect(cuts[1]![1]).toBeLessThanOrEqual(x1);
    // No coordinate anywhere in the drawing is negative or not a number.
    expect(html).not.toMatch(/ (?:x|y|x1|x2|y1|y2|cx|cy|width|height)="-/);
    expect(html).not.toMatch(/ d="[^"]*-/);
    expect(html).not.toContain('NaN');
  });

  it('a spread that starts below a log axis is cut at the axis and marked there, and the key says what the mark is', () => {
    const rows: DotStripRow[] = [
      { id: 'a', label: 'Liver', median: 40, spread: [-50, 900], points: [10, 40, 900].map((value, i) => ({ id: `p${i}`, label: `c${i}`, value })) },
    ];
    const html = renderToStaticMarkup(<DotStrip rows={rows} valueTitle="V" scale="log" summary="s" />);
    const cuts = [...html.matchAll(/<path data-testid="dot-spread-off" data-side="(low|high)"/g)].map((m) => m[1]);
    expect(cuts).toEqual(['low']);
    // No dot is off the axis here: the key entry is there for the bar's cut end.
    expect(dots(html).map((m) => m.kind)).toEqual(['dot', 'dot', 'dot']);
    expect(keyWords(html)).toEqual(['Point', 'Off scale', 'Median', 'Spread']);
    // A spread that fits has no mark and no key entry.
    const whole = renderToStaticMarkup(<DotStrip rows={[{ ...rows[0]!, spread: [10, 900] }]} valueTitle="V" scale="log" summary="s" />);
    expect(whole).not.toContain('dot-spread-off');
    expect(keyWords(whole)).toEqual(['Point', 'Median', 'Spread']);
  });
});

/* ------------------------------------------------------------------ Tables */

describe('tables hold every plotted value (criterion 4)', () => {
  it('heatGridTable: a row per cell, row label first, then column label', () => {
    const t = heatGridTable(gridMany);
    expect(t.columns.map((c) => c.label)).toEqual(['Reader', 'Other reader', 'Mean overlap (Dice)']);
    expect(t.rows).toHaveLength(12);
    expect(t.rows[0]).toEqual(['Reader 1', 'Reader 1', '40']);
    expect(t.rows[1]).toEqual(['Reader 1', 'Reader 2', 0.91]);
    // Row "Reader 2", column "Reader 1" is 0.47; with rows and columns swapped it would be 0.91.
    expect(t.rows[4]).toEqual(['Reader 2', 'Reader 1', 0.47]);
    expect(t.rows[5]).toEqual(['Reader 2', 'Reader 2', null]);
    expect(t.rows[9]).toEqual(['Reader 3', 'Reader 2', 0.21]);
    expect(t.rows[11]).toEqual(['Reader 3', 'Reader 4', 0.66]);
    const csv = tableToCsv(t).split('\r\n');
    expect(csv[5]).toBe('Reader 2,Reader 1,0.47');
    expect(csv[10]).toBe('Reader 3,Reader 2,0.21');
    const plotted = gridMany.values.flat().filter((v): v is number => v !== null);
    for (const v of plotted) expect(t.rows.some((r) => r[2] === v)).toBe(true);
  });

  it('sliceStripTable: a row per cell with its slice number, and value and note columns only when used', () => {
    const t = sliceStripTable(stripMany, { rowTitle: 'Label' });
    expect(t.columns.map((c) => c.label)).toEqual(['Label', 'Slice', 'Note']);
    expect(t.rows).toHaveLength(7);
    // Index 43 is slice 44.
    expect(t.rows[2]).toEqual(['Liver', 44, 'gap']);
    expect(sliceStripTable(stripOne).columns.map((c) => c.label)).toEqual(['Row', 'Slice']);
    const v = sliceStripTable(stripValues, { valueTitle: 'Lowest overlap (Dice)' });
    expect(v.columns.map((c) => c.label)).toEqual(['Row', 'Slice', 'Lowest overlap (Dice)', 'Note']);
    expect(v.rows[1]).toEqual(['All labels', 52, 0.74, '']);
    expect(v.rows[3]).toEqual(['All labels', 54, null, 'one reader only']);
    // An axis with its own numbering is written as its label says.
    expect(sliceStripTable(stripValues, { indexLabel: (i) => `f${i}` }).rows[1]![1]).toBe('f51');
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
    // A missing value reads as a dash, as it does in the chart.
    const cells = [...html.matchAll(/<td[^>]*>([^<]*)<\/td>/g)].map((m) => m[1]);
    expect(cells.slice(15, 18)).toEqual(['Reader 2', 'Reader 2', '–']);
    expect(html).not.toContain('chart-table-pages');
  });

  it('tells the chart inside it to mention the table view in its keyboard hint', () => {
    expect(frame()).toContain('class="sr-only">Arrow keys move between cells. Table view in the menu.</span>');
  });

  it('shows a long table 500 rows at a time', () => {
    const long = { columns: [{ label: 'Row' }, { label: 'Slice', numeric: true }], rows: Array.from({ length: 1200 }, (_, i) => ['Liver', i + 1]) };
    const html = renderToStaticMarkup(
      <ChartFrame title="Slice map" table={long} defaultView="table">
        <svg />
      </ChartFrame>
    );
    expect(count(html.slice(html.indexOf('<tbody>')), /<tr/g)).toBe(500);
    expect(html).toContain('>500</td>');
    expect(html).not.toContain('>501</td>');
    expect(html.replace(/<!-- -->/g, '')).toContain('Rows 1 to 500 of 1200');
    const buttons = [...html.matchAll(/<button[^>]*>(First|Earlier rows|Later rows|Last)<\/button>/g)];
    expect(buttons.map((b) => b[1])).toEqual(['First', 'Earlier rows', 'Later rows', 'Last']);
    // On the first page there are no earlier rows. The buttons say so and stay focusable: a button that
    // is switched off while it has focus would drop the keyboard out of the table.
    expect(buttons.map((b) => / aria-disabled="true"/.test(b[0]))).toEqual([true, true, false, false]);
    for (const b of buttons) expect(b[0]).not.toContain(' disabled=""');
    // 500 rows fit on one page: no pager.
    const short = renderToStaticMarkup(
      <ChartFrame title="Slice map" table={{ ...long, rows: long.rows.slice(0, 500) }} defaultView="table">
        <svg />
      </ChartFrame>
    );
    expect(short).not.toContain('chart-table-pages');
    expect(count(short.slice(short.indexOf('<tbody>')), /<tr/g)).toBe(500);
  });

  it('takes the caption for the image from captionText when the caption is not plain text', () => {
    const html = renderToStaticMarkup(
      <ChartFrame title="T" captionText="Mean overlap." table={table}>
        <svg />
      </ChartFrame>
    );
    expect(html).toContain('>Mean overlap.</p>');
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
  it('formatCell: three decimals at most in the table view, a dash for a missing value', () => {
    expect(formatCell(0.123456)).toBe('0.123');
    expect(formatCell(2)).toBe('2');
    expect(formatCell(1422.5, 0)).toBe('1423');
    expect(formatCell('gap')).toBe('gap');
    expect(formatCell(null)).toBe('–');
    expect(formatCell(Number.NaN)).toBe('–');
    expect(formatCell(Number.NEGATIVE_INFINITY)).toBe('–');
    expect(formatCell(-0.0001)).toBe('0');
  });

  it('tickLabel writes thousands as k and millions as M', () => {
    expect([0, 0.25, 12, 9999, 10_000, 12_500, 999_000].map(tickLabel)).toEqual(['0', '0.25', '12', '9999', '10k', '12.5k', '999k']);
    expect([1_000_000, 2_500_000, 30_000_000, -1_000_000].map(tickLabel)).toEqual(['1M', '2.5M', '30M', '-1M']);
  });

  it('formatValue never prints a negative zero', () => {
    expect(formatValue(-0.001)).toBe('0.00');
    expect(formatValue(-0.004)).toBe('0.00');
    expect(formatValue(-0.006)).toBe('-0.01');
    expect(formatValue(-0)).toBe('0.00');
    expect(formatValue(0.8)).toBe('0.80');
    expect(formatValue(-0.04, 1)).toBe('0.0');
  });

  it('quantile interpolates between ranks, as numpy does by default', () => {
    // Expected values are numpy's: np.quantile(x, p) with the default "linear" method.
    expect(quantile([5], 0.5)).toBe(5);
    expect(quantile([5], 0.1)).toBe(5);
    expect(quantile([1, 3], 0.5)).toBe(2);
    expect(quantile([1, 3], 0.1)).toBeCloseTo(1.2, 12);
    expect(quantile([1, 3], 0.9)).toBeCloseTo(2.8, 12);
    // Even count: the median is between the two middle values.
    expect(quantile([1, 2, 3, 4], 0.5)).toBe(2.5);
    expect(quantile([1, 2, 3, 4], 0.1)).toBeCloseTo(1.3, 12);
    expect(quantile([1, 2, 3, 4], 0.9)).toBeCloseTo(3.7, 12);
    expect(quantile([1, 2, 3, 4, 5, 6], 0.25)).toBe(2.25);
    // Odd count: the median is the middle value.
    expect(quantile([1, 2, 3, 4, 5], 0.5)).toBe(3);
    expect(quantile([1, 2, 3, 4, 5], 0.1)).toBeCloseTo(1.4, 12);
    expect(quantile([1, 2, 3, 4, 5], 0.25)).toBe(2);
    expect(quantile([1, 2, 3, 4, 5], 0)).toBe(1);
    expect(quantile([1, 2, 3, 4, 5], 1)).toBe(5);
    // Order does not matter, the input is not changed, and values that are not numbers are left out.
    const mixed = [40, 10, Number.NaN, 30, 20];
    expect(quantile(mixed, 0.5)).toBe(25);
    expect(mixed[0]).toBe(40);
    expect(quantile([], 0.5)).toBeNaN();
  });

  it('fitLabel cuts a long label with an ellipsis and leaves a short one', () => {
    expect(fitLabel('Liver', 100, 12)).toBe('Liver');
    const cut = fitLabel('Left kidney, upper pole, anterior segment', 80, 12);
    expect(cut.endsWith('…')).toBe(true);
    expect(cut.length).toBeLessThan(14);
  });

  it('fitLabel cuts between characters as a reader sees them, with the width it is given', () => {
    // A family emoji is seven code points and one character; an accent can be a letter and a combining mark.
    const family = '👨‍👩‍👧';
    expect(graphemes(`a${family}é`)).toEqual(['a', family, 'é']);
    const each = (text: string) => graphemes(text).length * 10;
    expect(fitLabel(`${family}${family}${family}${family}`, 30, 12, each)).toBe(`${family}${family}…`);
    expect(fitLabel('éééééé', 40, 12, each)).toBe('ééé…');
    // The measure decides, not the length: wide letters are cut sooner than narrow ones.
    const wide = (text: string) => [...text].reduce((w, ch) => w + (ch === 'W' ? 20 : 5), 0);
    expect(fitLabel('WWWWWW', 50, 12, wide)).toBe('WW…');
    expect(fitLabel('iiiiii', 50, 12, wide)).toBe('iiiiii');
  });

  it('wrapText breaks at spaces, and flowItems starts a new line when an item does not fit', () => {
    const each = (text: string) => text.length * 10;
    expect(wrapText('one two three four', 90, 12, each)).toEqual(['one two', 'three', 'four']);
    expect(wrapText('short', 90, 12, each)).toEqual(['short']);
    expect(wrapText('', 90, 12, each)).toEqual([]);
    expect(flowItems([40, 40, 40], 100, 10)).toEqual([{ x: 0, line: 0 }, { x: 50, line: 0 }, { x: 0, line: 1 }]);
    // An item wider than the line still gets a line of its own.
    expect(flowItems([140, 40], 100, 10)).toEqual([{ x: 0, line: 0 }, { x: 0, line: 1 }]);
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

  it('axisTicks gives a short axis two ticks or more, so it still says its scale', () => {
    // Asked for two ticks over 1 to 154, a step of 200 would leave none.
    expect(axisTicks('linear', [1, 154], 2)).toEqual([50, 100, 150]);
    expect(axisTicks('linear', [0, 127], 2).length).toBeGreaterThanOrEqual(2);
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
