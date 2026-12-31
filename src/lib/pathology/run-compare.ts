/**
 * Two runs on the same slide, compared on a common grid (issue #374): two
 * models, or two versions of one.
 *
 * The grid covers the part of the slide both runs cover, in cells of the
 * coarser run's result pixel; each run is read at every cell centre:
 *   heatmap         positive where the probability is 0.5 or more
 *   segmentation    its label (the background label counts as negative)
 *   classification  its patch label; cells between patches are not compared
 *
 * Positive or not: when either run is a heatmap, or both have two labels.
 * Otherwise the labels are compared by name. Agreement is the share of
 * cells where they agree; Cohen's kappa uses the same table (rows: the first
 * run, columns: the second), with its asymptotic 95 % interval (stats/kappa.ts).
 */

import { cohenKappa, type KappaResult } from '../stats/kappa';
import type { PathologyManifest, PathologyRunOutput } from '../../types';

export interface ComparedRun {
  output: Pick<PathologyRunOutput, 'kind' | 'roi' | 'resultWidth' | 'resultHeight' | 'buffer' | 'transparentLabel'>;
  /** Class names by buffer value (a heatmap: its one label). */
  labels: Record<number, string>;
}

/** Agreement map colours: only the first run positive (or they differ), only the second. */
export const AGREEMENT_COLORS: Record<number, string> = { 1: '#ef4444', 2: '#3b82f6' };

export function runLabels(m: Pick<PathologyManifest, 'output'>): Record<number, string> {
  const o = m.output;
  if (o.type === 'heatmap') return { 0: `not ${o.label}`, 1: o.label };
  return Object.fromEntries(Object.entries(o.labels).map(([k, v]) => [Number(k), v]));
}

/** The run's label at a level-0 point, or null where it says nothing. */
export function labelAt(run: ComparedRun['output'], x: number, y: number): number | null {
  const { roi } = run;
  if (x < roi.x || y < roi.y || x >= roi.x + roi.width || y >= roi.y + roi.height) return null;
  const px = Math.min(run.resultWidth - 1, Math.floor(((x - roi.x) / roi.width) * run.resultWidth));
  const py = Math.min(run.resultHeight - 1, Math.floor(((y - roi.y) / roi.height) * run.resultHeight));
  const v = run.buffer[py * run.resultWidth + px]!;
  if (run.kind === 'heatmap') {
    if (v === 0 && run.transparentLabel === 0) return null; // not computed there
    return v >= 128 ? 1 : 0;
  }
  if (run.kind === 'classification' && v === run.transparentLabel) return null;
  if (run.kind !== 'segmentation' && run.kind !== 'classification') return null;
  return v;
}

function positive(run: ComparedRun['output'], label: number): boolean {
  if (run.kind === 'heatmap') return label === 1;
  if (run.kind === 'segmentation') return label !== (run.transparentLabel ?? 0);
  return label === 1;
}

export interface RunComparison {
  mode: 'positive' | 'labels';
  /** Category names, in table order. */
  categories: string[];
  /** Rows: first run; columns: second run. */
  table: number[][];
  /** Cells compared. */
  n: number;
  agreement: number;
  kappa: KappaResult;
  /** Level-0 size of one compared cell. */
  cell: { width: number; height: number };
  /** Map of the grid: 0 agree or not compared, 1 only the first says positive (or they differ), 2 only the second. */
  map: Omit<PathologyRunOutput, 'provider' | 'attempted' | 'durationMs'>;
}

export function compareRuns(a: ComparedRun, b: ComparedRun): RunComparison {
  const ra = a.output.roi;
  const rb = b.output.roi;
  const x0 = Math.max(ra.x, rb.x);
  const y0 = Math.max(ra.y, rb.y);
  const x1 = Math.min(ra.x + ra.width, rb.x + rb.width);
  const y1 = Math.min(ra.y + ra.height, rb.y + rb.height);
  if (x1 <= x0 || y1 <= y0) throw new Error('The two runs cover no common part of the slide.');
  const cw = Math.max(ra.width / a.output.resultWidth, rb.width / b.output.resultWidth);
  const ch = Math.max(ra.height / a.output.resultHeight, rb.height / b.output.resultHeight);
  const cols = Math.max(1, Math.floor((x1 - x0) / cw));
  const rows = Math.max(1, Math.floor((y1 - y0) / ch));
  const twoLabels = (r: ComparedRun) => r.output.kind === 'heatmap' || Object.keys(r.labels).length === 2;
  const mode: RunComparison['mode'] = (a.output.kind === 'heatmap' || b.output.kind === 'heatmap' || (twoLabels(a) && twoLabels(b))) ? 'positive' : 'labels';
  const categories =
    mode === 'positive' ? ['negative', 'positive'] : [...new Set([...Object.values(a.labels), ...Object.values(b.labels)])].sort();
  const k = categories.length;
  const table = Array.from({ length: k }, () => new Array<number>(k).fill(0));
  const buffer = new Uint8Array(cols * rows);
  let n = 0;
  let agree = 0;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x = x0 + (c + 0.5) * cw;
      const y = y0 + (r + 0.5) * ch;
      const la = labelAt(a.output, x, y);
      const lb = labelAt(b.output, x, y);
      if (la === null || lb === null) continue;
      let i: number;
      let j: number;
      if (mode === 'positive') {
        i = positive(a.output, la) ? 1 : 0;
        j = positive(b.output, lb) ? 1 : 0;
      } else {
        i = categories.indexOf(a.labels[la] ?? String(la));
        j = categories.indexOf(b.labels[lb] ?? String(lb));
        if (i < 0 || j < 0) continue;
      }
      table[i]![j]!++;
      n++;
      if (i === j) agree++;
      else buffer[r * cols + c] = mode === 'positive' ? (i === 1 ? 1 : 2) : 1;
    }
  }
  if (n === 0) throw new Error('The two runs have no cell they both say something about.');
  return {
    mode,
    categories,
    table,
    n,
    agreement: agree / n,
    kappa: cohenKappa(table),
    cell: { width: cw, height: ch },
    map: {
      kind: 'segmentation',
      roi: { x: x0, y: y0, width: cols * cw, height: rows * ch },
      mpp: 0,
      resultWidth: cols,
      resultHeight: rows,
      buffer,
      transparentLabel: 0,
    },
  };
}
