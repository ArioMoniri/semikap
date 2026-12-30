/**
 * On-screen summary of a pathology run (tests/pathology-summary.test.ts):
 * area per class for segmentation, counts for classification and detection,
 * the share above 0.5 for heatmaps, and how long the run took.
 *
 * Wording (#263): the area is the analysed area, glass included, so a
 * "background" share is glass plus anything the model did not call tissue,
 * not a property of the tissue. The heatmap's 0.5 is a fixed cut-off on the
 * model's score, not a calibrated probability or the vendor's operating point.
 */
import type { PathologyRunOutput } from '../../types';
import { count } from './format';

export interface PathologySummaryRow {
  label: string;
  value: string;
  /** Share of the analysed area (segmentation, heatmap) or of all patches, 0..1. */
  share: number;
}

export interface PathologySummary {
  kind: PathologyRunOutput['kind'];
  headline: string;
  rows: PathologySummaryRow[];
  /** What the shares are of, in a sentence; shown under the headline. */
  note?: string;
  duration: string;
}

const DECIMALS = (v: number) => (v >= 100 ? 0 : v >= 10 ? 1 : 2);

function number(v: number, digits = DECIMALS(v)): string {
  return new Intl.NumberFormat('en', { maximumFractionDigits: digits }).format(v);
}

/** An area given in µm², shown in mm² (µm² below 0.01 mm²). */
function area(um2: number): string {
  const mm2 = um2 / 1e6;
  return mm2 > 0 && mm2 < 0.01 ? `${number(um2, 0)} µm²` : `${number(mm2)} mm²`;
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${number(ms / 1000, 1)} s`;
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)} min ${s % 60} s`;
}

function labelOf(labels: Record<number, string>, i: number): string {
  return labels[i] ?? `Class ${i}`;
}

function tally(values: Iterable<number>): Map<number, number> {
  const m = new Map<number, number>();
  for (const v of values) m.set(v, (m.get(v) ?? 0) + 1);
  return m;
}

const byCount = (a: [number, number], b: [number, number]) => b[1] - a[1] || a[0] - b[0];

/**
 * @param labels class names from the manifest, or the heatmap's label.
 */
export function summarizePathologyRun(
  out: PathologyRunOutput,
  labels: Record<number, string> | string
): PathologySummary {
  const names = typeof labels === 'string' ? {} : labels;
  const duration = formatDuration(out.durationMs);
  const pixels = out.buffer.length;
  const pixelArea = out.mpp * out.mpp;

  if (out.kind === 'heatmap') {
    const name = typeof labels === 'string' ? labels : 'Score';
    let high = 0;
    let sum = 0;
    for (const v of out.buffer) {
      if (v >= 128) high++;
      sum += v;
    }
    const share = pixels ? high / pixels : 0;
    const pct = `${number(share * 100, 1)}%`;
    return {
      kind: out.kind,
      headline: `${pct} of the analysed area scored 0.5 or more`,
      note: 'Score 0.5 is a fixed cut-off, not a calibrated probability or the vendor\'s operating point.',
      rows: [
        { label: `${name} ≥ 0.5`, value: pct, share },
        { label: 'Mean score', value: (pixels ? sum / pixels / 255 : 0).toFixed(2), share: pixels ? sum / pixels / 255 : 0 },
      ],
      duration,
    };
  }

  if (out.kind === 'classification' || out.kind === 'detection' || out.kind === 'instance-segmentation') {
    const patches = out.patches ?? [];
    const noun = out.kind === 'classification' ? 'patch' : out.kind === 'detection' ? 'detection' : 'instance';
    const plural = out.kind === 'classification' ? 'patches' : `${noun}s`;
    const rows = [...tally(patches.map((p) => p.label))].sort(byCount).map(([i, n]) => ({
      label: labelOf(names, i),
      value: count(n, noun, plural),
      share: n / patches.length,
    }));
    return {
      kind: out.kind,
      headline: out.kind === 'classification' ? `${count(patches.length, 'patch', 'patches')} classified` : count(patches.length, noun),
      rows,
      duration,
    };
  }

  const rows = [...tally(out.buffer)].sort(byCount).map(([i, n]) => ({
    label: labelOf(names, i),
    value: area(n * pixelArea),
    share: n / pixels,
  }));
  return {
    kind: out.kind,
    headline: `Analysed area ${area(pixels * pixelArea)}, ${count(rows.length, 'class', 'classes')} found`,
    note: 'Shares are of the analysed area, glass included, not of the tissue.',
    rows,
    duration,
  };
}
