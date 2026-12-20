/**
 * Evaluate › Many models: what the page shows, as plain data. Every model
 * scored on the same cases of a dataset is ranked and tested together
 * (Friedman, then Nemenyi only when it rejects; Holm-corrected Wilcoxon
 * pairs; bootstrap ranks; power), each model is compared across datasets
 * (Mann-Whitney U), and the manuscript figures of the released line (v0.16.2,
 * BenchmarkComparePanel) follow when the records carry their data: volume
 * agreement, tumour inclusion, lesion detection, run time, case covariates
 * and the effect of post-processing.
 *
 * Each figure is a {@link FigureSpec}: the chart kit's own data shapes
 * (DotStrip rows, a HeatGrid, a line chart, a scatter, the rank diagram) and
 * the table behind it. The page draws them; the exports draw the same specs
 * built from {@link exportRecords}, the pseudonymised view, so no export
 * carries a case id, a dataset name or a file name.
 *
 * Structures follow the statistical report (./report-tables structureChoices,
 * projectStructure), so the page and the report agree on what is compared.
 * Pure; tests/many-models.test.ts.
 */
import type { BenchmarkRecord, ReproEnv } from './types';
import { canonicalDatasetId, datasetKey, latestByDatasetModel, recordsToMatrix, type SegMetricKey } from './compare';
import { projectStructure, runtimeSummary, structureChoices, volumeAgreementRows, volumesMl } from './report-tables';
import { sanitizeForExport, sanitizeFreeText } from './export-privacy';
import { isUsableRecord } from './record-import';
import {
  availableCovariates,
  bootstrapRanks,
  covariatePoints,
  covariateTest,
  crossDatasetFigures,
  fmtP,
  metricValue,
  kendallW,
  lesionStrips,
  nemenyiCliques,
  postprocessComparison,
  powerAnalysis,
  runtimeGroups,
  tumourInclusionPoints,
} from './figures';
import { recordModelKey } from '../eval/compare-records';
import { friedmanOmnibus, nemenyiCriticalDifference, pairwiseWilcoxonHolm } from '../stats/multi-model';
import { dotStripTable, heatGridTable, quantile, type AxisScale, type ChartTable, type DotStripRow, type DotStripTitles, type HeatGridData } from '../plots/kit';
import { count } from '../ui/format';
import { maxOf, minOf } from '../stats/extent';

/* ------------------------------------------------------------------ */
/* Figure specs                                                        */
/* ------------------------------------------------------------------ */

/** A chart colour: data series 1–6, or the reference grey (src/components/plots/Plots.tsx SeriesColor). */
export type FigureColor = 1 | 2 | 3 | 4 | 5 | 6 | 'ref';

interface FigureBase {
  /** File-name-safe, unique within the page: the stem of every file the figure is exported to. */
  id: string;
  /** The id with each dataset name as "#": the same figure in the export view has the same key. */
  key: string;
  /** The datasets named in the id, in order. */
  datasets: string[];
  title: string;
  caption: string;
  /** The chart's accessible name. */
  summary: string;
  /** Every value the chart plots (the table view, the CSV). */
  table: ChartTable;
}

export type FigureSpec = FigureBase &
  (
    | {
        kind: 'ranks';
        /** In rank order, best first. */
        models: { label: string; rank: number }[];
        /** Nemenyi critical difference; null beyond the table's 10 models. */
        cd: number | null;
        /** Groups the Nemenyi test does not tell apart (indices into `models`); empty when not applied. */
        cliques: [number, number][];
        applied: boolean;
      }
    | { kind: 'dots'; rows: DotStripRow[]; titles: DotStripTitles; scale: AxisScale; domain?: [number, number] }
    | { kind: 'heat'; data: HeatGridData; domain: [number, number]; digits: number; pValues?: boolean }
    | {
        kind: 'line';
        series: { label: string; points: { x: number; y: number }[]; color: FigureColor; dash?: boolean }[];
        xLabel: string;
        yLabel: string;
        xDomain: [number, number];
        yDomain: [number, number];
      }
    | {
        kind: 'scatter';
        points: { x: number; y: number; color: FigureColor }[];
        groups: { label: string; color: FigureColor }[];
        xLabel: string;
        yLabel: string;
      }
  );

/* ------------------------------------------------------------------ */
/* Names                                                               */
/* ------------------------------------------------------------------ */

const METRICS: { key: SegMetricKey; label: string }[] = [
  { key: 'dice', label: 'Dice' },
  { key: 'iou', label: 'IoU' },
  { key: 'hd95Mm', label: 'HD95 (mm)' },
  { key: 'assdMm', label: 'ASSD (mm)' },
  { key: 'volumetricSimilarity', label: 'Volumetric similarity' },
  { key: 'nsd2Mm', label: 'Surface Dice at 2 mm' },
  { key: 'nsd5Mm', label: 'Surface Dice at 5 mm' },
];
export const metricLabel = (m: SegMetricKey) => METRICS.find((x) => x.key === m)?.label ?? m;
const isFraction = (m: SegMetricKey) => m !== 'hd95Mm' && m !== 'assdMm';

/** A file-name part: lower case, anything but letters, digits, "_", "." and "-" as "-". */
function slug(s: string): string {
  return (
    s
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9_.-]+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^[-_.]+|[-_.]+$/g, '') || 'x'
  );
}
/** A dataset's name inside a figure id. */
const ds = (dataset: string) => ({ dataset });
/** A figure's id, key and datasets, from its parts. */
function ident(...parts: (string | { dataset: string })[]): Pick<FigureBase, 'id' | 'key' | 'datasets'> {
  return {
    id: parts.map((p) => slug(typeof p === 'string' ? p : p.dataset)).join('_'),
    key: parts.map((p) => (typeof p === 'string' ? slug(p) : '#')).join('_'),
    datasets: parts.flatMap((p) => (typeof p === 'string' ? [] : [p.dataset])),
  };
}

/** How each model is shown: its name, or name@version where two models share a name. */
function modelLabels(records: readonly BenchmarkRecord[]): (key: string) => string {
  const names = new Map<string, string>();
  for (const r of records) names.set(recordModelKey(r), r.model.name);
  const uses = new Map<string, number>();
  for (const n of names.values()) uses.set(n, (uses.get(n) ?? 0) + 1);
  return (key) => {
    const n = names.get(key);
    return n !== undefined && uses.get(n) === 1 ? n : key;
  };
}

const f3 = (v: number) => (Number.isFinite(v) ? Number(v.toFixed(3)) : NaN);
const p3 = (p: number) => (!Number.isFinite(p) ? '–' : p < 0.001 ? '<0.001' : p.toFixed(3));

/* ------------------------------------------------------------------ */
/* The page                                                            */
/* ------------------------------------------------------------------ */

export interface ManyModelsQuery {
  /** A structure id from `structures`; the first when absent or unknown. */
  structure?: string;
  metric: SegMetricKey;
}

export interface SummaryRow {
  model: string;
  label: string;
  n: number;
  mean: number;
  sd: number;
  median: number;
  q1: number;
  q3: number;
  meanRank: number;
}

export interface DatasetView {
  dataset: string;
  /** Two or more models on two or more shared cases. */
  ok: boolean;
  /** What is missing when not `ok`. */
  note?: string;
  /** Model labels, best first. */
  models: string[];
  cases: number;
  /** Cases left out because some model has no value for them. */
  dropped: number;
  /** The omnibus test in one sentence. */
  verdict: string;
  rows: SummaryRow[];
  /** The ranks diagram and the per-case scores. */
  figures: FigureSpec[];
}

export interface ManyModelsView {
  structures: { id: string; name: string; fixed: boolean }[];
  structure: string | null;
  structureName: string;
  /** Measures with a value on some record of the structure. */
  metrics: SegMetricKey[];
  datasets: DatasetView[];
  /** One figure per pair of datasets. */
  across: FigureSpec[];
  /** Why there is no across-datasets figure, when there is none. */
  acrossNote?: string;
  /** Stored records left out because a field the page reads is missing or of the wrong type. */
  unreadable: number;
}

/**
 * The segmentation records the page can read (./record-import isUsableRecord). Import checks
 * the same, but a record stored by an older build or another tool must not break the page.
 */
export function usable(records: readonly BenchmarkRecord[]): BenchmarkRecord[] {
  return records.filter((r) => r.task === 'segmentation' && isUsableRecord(r));
}

interface Scope {
  records: BenchmarkRecord[];
  structure: string | null;
  structureName: string;
  fixed: boolean;
  structures: ManyModelsView['structures'];
  label: (key: string) => string;
}

function scope(records: readonly BenchmarkRecord[], q: ManyModelsQuery): Scope {
  const seg = records.filter((r) => r.task === 'segmentation');
  const structures = structureChoices(seg);
  const chosen = structures.find((s) => s.id === q.structure) ?? structures[0] ?? null;
  const projected = chosen ? projectStructure(seg, chosen.id).map((r) => ({ ...r, datasetName: canonicalDatasetId(r.datasetName) })) : [];
  return {
    records: projected,
    structure: chosen?.id ?? null,
    structureName: chosen?.name ?? '',
    fixed: chosen?.fixed ?? false,
    structures,
    label: modelLabels(seg),
  };
}

const describeStats = (xs: number[]) => {
  const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
  const sd = Math.sqrt(xs.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, xs.length - 1));
  return { mean, sd, median: quantile(xs, 0.5), q1: quantile(xs, 0.25), q3: quantile(xs, 0.75) };
};

/**
 * The score matrix of one dataset, without the models that have no value of the measure on any
 * case (a model scored without surface distances, say): kept, such a model would leave out every
 * case. Their names, for a sentence.
 */
function datasetMatrix(s: Scope, dataset: string, metric: SegMetricKey) {
  const inDs = s.records.filter((r) => datasetKey(r) === dataset);
  const all = new Set(inDs.map(recordModelKey));
  const scored = new Set(inDs.filter((r) => Number.isFinite(metricValue(r, 1, metric))).map(recordModelKey));
  const empty = [...all].filter((k) => !scored.has(k)).sort();
  const m = recordsToMatrix(empty.length ? inDs.filter((r) => scored.has(recordModelKey(r))) : s.records, { dataset, label: 1, metric });
  return { m, empty };
}

function emptyNote(s: Scope, empty: readonly string[], metric: SegMetricKey): string | undefined {
  if (!empty.length) return undefined;
  const names = empty.map(s.label);
  const list = names.length === 1 ? names[0]! : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
  return `${list} ${names.length === 1 ? 'has' : 'have'} no ${metricLabel(metric)} values and ${names.length === 1 ? 'is' : 'are'} left out.`;
}

function datasetView(s: Scope, dataset: string, metric: SegMetricKey): DatasetView {
  const { m, empty } = datasetMatrix(s, dataset, metric);
  const k = m.models.length;
  const n = m.cases.length;
  const left = emptyNote(s, empty, metric);
  const base = { dataset, cases: n, dropped: m.droppedCases.length };
  if (k < 2 || n < 2)
    return {
      ...base,
      ok: false,
      note: `Needs two or more models scored on the same cases (${count(k, 'model')}, ${count(n, 'case')}).${left ? ` ${left}` : ''}`,
      models: m.models.map(s.label),
      verdict: '',
      rows: [],
      figures: [],
    };
  const om = friedmanOmnibus(m.values, m.higherIsBetter);
  const ranks = om.friedman.meanRanks;
  const order = m.models.map((_, j) => j).sort((a, b) => ranks[a]! - ranks[b]! || m.models[a]!.localeCompare(m.models[b]!));
  const rows: SummaryRow[] = order.map((j) => ({
    model: m.models[j]!,
    label: s.label(m.models[j]!),
    n,
    ...describeStats(m.values.map((r) => r[j]!)),
    meanRank: ranks[j]!,
  }));
  const pWords = `${om.method === 'exact' && Number.isFinite(om.p) ? 'exact ' : ''}${fmtP(om.p)}`;
  const verdict = om.rejects
    ? `The ${k} models differ (Friedman test, ${pWords}).`
    : `No clear difference between the ${k} models (Friedman test, ${pWords}).`;
  const name = metricLabel(metric);
  const where = `${dataset}, ${s.structureName}, ${name}`;
  const cd = k <= 10 ? nemenyiCriticalDifference(k, n) : null;
  const sorted = order.map((j) => ranks[j]!);
  const cliques = om.rejects && cd !== null ? nemenyiCliques(sorted, cd) : [];
  const rankCaption =
    `Mean rank over ${count(n, 'case')}, 1 = best. ` +
    (cd === null
      ? 'The Nemenyi table covers up to 10 models, so no groups are drawn.'
      : om.rejects
        ? `Bars join models the Nemenyi test does not tell apart (critical difference ${cd.toFixed(2)}).`
        : 'No groups are drawn: the Friedman test found no difference, so the Nemenyi test is not applied.');
  const ranksFig: FigureSpec = {
    kind: 'ranks',
    ...ident('ranks', ds(dataset), s.structureName, metric),
    title: `Ranks (${where})`,
    caption: rankCaption,
    summary: `Mean rank of ${count(k, 'model')} on ${count(n, 'case')}; ${rows[0]!.label} ranks first.`,
    models: rows.map((r) => ({ label: r.label, rank: r.meanRank })),
    cd,
    cliques,
    applied: om.rejects && cd !== null,
    table: {
      columns: [{ label: 'Model' }, { label: 'Mean rank', numeric: true, digits: 2 }, { label: 'Nemenyi critical difference', numeric: true, digits: 2 }],
      rows: rows.map((r) => [r.label, r.meanRank, cd]),
    },
  };
  const titles: DotStripTitles = { rowTitle: 'Model', pointTitle: 'Case', valueTitle: name, spreadTitle: '25th to 75th percentile' };
  const dotRows: DotStripRow[] = order.map((j) => {
    const vals = m.values.map((r) => r[j]!);
    return {
      id: m.models[j]!,
      label: s.label(m.models[j]!),
      points: m.cases.map((c, i) => ({ id: c, label: c, value: vals[i]! })),
      median: quantile(vals, 0.5),
      spread: [quantile(vals, 0.25), quantile(vals, 0.75)],
    };
  });
  const perCase: FigureSpec = {
    kind: 'dots',
    ...ident('per-case', ds(dataset), s.structureName, metric),
    title: `Scores per case (${where})`,
    caption: `${name} of each model on each case; tick at the median, bar from the 25th to the 75th percentile.${m.droppedCases.length ? ` ${count(m.droppedCases.length, 'case')} left out: not every model has a value for them.` : ''}`,
    summary: `${name} per case for ${count(k, 'model')} on ${count(n, 'case')}.`,
    rows: dotRows,
    titles,
    scale: 'linear',
    table: dotStripTable(dotRows, titles),
  };
  return { ...base, ok: true, ...(left ? { note: left } : {}), models: rows.map((r) => r.label), verdict, rows, figures: [ranksFig, perCase] };
}

/** The page: one block per dataset, and the comparison across datasets. Cheap enough to redo on every change. */
export function manyModelsView(all: readonly BenchmarkRecord[], q: ManyModelsQuery): ManyModelsView {
  const records = usable(all);
  const s = scope(records, q);
  const datasets = [...new Set(s.records.map(datasetKey))].sort();
  const metrics = METRICS.map((x) => x.key).filter((key) =>
    s.records.some((r) => {
      const v = r.segmentation?.[0]?.[key];
      return typeof v === 'number' && Number.isFinite(v);
    })
  );
  const across = s.fixed || new Set(datasets).size < 2 ? acrossFigures(s, datasets, q.metric) : [];
  const acrossNote =
    across.length > 0
      ? undefined
      : datasets.length < 2
        ? 'Scores on a second dataset appear here, model by model.'
        : !s.fixed
          ? 'Not compared across datasets: these records carry no label names or label list, so the label may mean a different structure in each dataset.'
          : 'No two datasets to compare: a dataset is compared only with another dataset of the same post-processing.';
  return {
    structures: s.structures,
    structure: s.structure,
    structureName: s.structureName,
    metrics,
    datasets: datasets.map((d) => datasetView(s, d, q.metric)),
    across,
    acrossNote,
    unreadable: all.filter((r) => r.task === 'segmentation').length - records.length,
  };
}

function acrossFigures(s: Scope, datasets: string[], metric: SegMetricKey): FigureSpec[] {
  const name = metricLabel(metric);
  const values = new Map<string, number[]>();
  for (const [k, recs] of latestByDatasetModel(s.records)) {
    values.set(
      k,
      recs.map((r) => r.segmentation?.[0]?.[metric]).filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
    );
  }
  const caseIds = new Map<string, string[]>();
  for (const [k, recs] of latestByDatasetModel(s.records))
    caseIds.set(
      k,
      recs.filter((r) => Number.isFinite(r.segmentation?.[0]?.[metric] as number)).map((r) => r.case.caseId)
    );
  return crossDatasetFigures(s.records, { label: 1, metric, datasets }).map(({ pair: [a, b], rows }) => {
    const sorted = [...rows].sort((x, y) => s.label(x.model).localeCompare(s.label(y.model)));
    const dotRows: DotStripRow[] = sorted.flatMap((r) =>
      [a, b].map((ds) => {
        const key = JSON.stringify([ds, r.model]);
        const vals = values.get(key) ?? [];
        const ids = caseIds.get(key) ?? [];
        return {
          id: key,
          label: `${s.label(r.model)} · ${ds}`,
          points: vals.map((v, i) => ({ id: ids[i]!, label: ids[i]!, value: v })),
          median: vals.length ? quantile(vals, 0.5) : undefined,
        };
      })
    );
    return {
      kind: 'dots' as const,
      ...ident('across', ds(a), ds(b), s.structureName, metric),
      title: `Across datasets (${a} and ${b}, ${s.structureName}, ${name})`,
      caption: `${name} of each model on the cases of each dataset, tick at the median. The table gives the Mann-Whitney U test per model: the datasets hold different cases, so the test is unpaired.`,
      summary: `${name} of ${count(rows.length, 'model')} on ${a} and on ${b}.`,
      rows: dotRows,
      titles: { rowTitle: 'Model and dataset', pointTitle: 'Case', valueTitle: name },
      scale: 'linear' as const,
      table: {
        columns: [
          { label: 'Model' },
          { label: `Median, ${a}`, numeric: true },
          { label: `Cases, ${a}`, numeric: true, digits: 0 },
          { label: `Median, ${b}`, numeric: true },
          { label: `Cases, ${b}`, numeric: true, digits: 0 },
          { label: 'Difference of medians', numeric: true },
          { label: 'Mann-Whitney p', numeric: true },
          { label: 'Rank-biserial r', numeric: true, digits: 2 },
        ],
        rows: sorted.map((r) => [s.label(r.model), r.median[0]!, r.n[0]!, r.median[1]!, r.n[1]!, r.median[0]! - r.median[1]!, r.pValue, r.effectSize]),
      },
    };
  });
}

/** The heavier statistics of one dataset: bootstrap ranks, pairwise tests, power. Worked out when asked for. */
export function datasetDetails(records: readonly BenchmarkRecord[], q: ManyModelsQuery, dataset: string): FigureSpec[] {
  const s = scope(usable(records), q);
  return detailsOf(s, dataset, q.metric);
}

function detailsOf(s: Scope, dataset: string, metric: SegMetricKey): FigureSpec[] {
  const { m } = datasetMatrix(s, dataset, metric);
  const k = m.models.length;
  const n = m.cases.length;
  if (k < 2 || n < 2) return [];
  const name = metricLabel(metric);
  const where = `${dataset}, ${s.structureName}, ${name}`;
  const ranks = friedmanOmnibus(m.values, m.higherIsBetter).friedman.meanRanks;
  const order = m.models.map((_, j) => j).sort((a, b) => ranks[a]! - ranks[b]! || m.models[a]!.localeCompare(m.models[b]!));
  const out: FigureSpec[] = [];

  const ru = bootstrapRanks(m.values, m.higherIsBetter);
  const w = kendallW(m.values, m.higherIsBetter);
  const ruTitles: DotStripTitles = { rowTitle: 'Model', pointTitle: 'Observed rank', pointPlural: 'observed', valueTitle: 'Rank (1 = best)', spreadTitle: '95% bootstrap interval', medianTitle: 'Bootstrap median' };
  const ruRows: DotStripRow[] = order.map((j) => ({
    id: m.models[j]!,
    label: s.label(m.models[j]!),
    points: [{ id: 'observed', label: 'Observed rank', value: ru.observed[j]! }],
    median: ru.median[j]!,
    spread: [ru.lo[j]!, ru.hi[j]!],
  }));
  out.push({
    kind: 'dots',
    ...ident('rank-uncertainty', ds(dataset), s.structureName, metric),
    title: `How sure the ranking is (${where})`,
    caption: `Rank of each model by its mean, on ${ru.reps} resamples of the ${count(n, 'case')} (fixed seed). Dot: the rank on all cases; bar: 95% of the resampled ranks. Kendall's W = ${Number.isFinite(w) ? w.toFixed(2) : '–'} (1 = every case ranks the models the same way).`,
    summary: `Bootstrap ranks of ${count(k, 'model')}.`,
    rows: ruRows,
    titles: ruTitles,
    scale: 'linear',
    domain: [0.5, k + 0.5],
    table: dotStripTable(ruRows, ruTitles),
  });

  const labels = order.map((j) => s.label(m.models[j]!));
  const keys = order.map((j) => m.models[j]!);
  const pw = pairwiseWilcoxonHolm(m.values, m.models);
  const values: (number | null)[][] = keys.map(() => keys.map(() => null));
  for (const p of pw) {
    const [i, j] = [keys.indexOf(p.a), keys.indexOf(p.b)];
    values[i]![j] = p.pHolm;
    values[j]![i] = p.pHolm;
  }
  const data: HeatGridData = {
    rows: labels,
    columns: labels,
    values,
    rowTitle: 'Model',
    columnTitle: 'Model',
    valueTitle: 'Holm-adjusted p',
    plain: labels.map((_, i) => ({ row: i, column: i, text: '–', note: 'the same model' })),
  };
  out.push({
    kind: 'heat',
    ...ident('pairwise', ds(dataset), s.structureName, metric),
    title: `Pairs of models (${where})`,
    caption: `Wilcoxon signed-rank test for each pair on the same cases, p adjusted for ${count(pw.length, 'pair')} with Holm's method. Darker = smaller p; below 0.05 the pair differs.`,
    summary: `Holm-adjusted p for ${count(pw.length, 'pair')} of models.`,
    data,
    domain: [0.1, 0],
    digits: 3,
    pValues: true,
    table: heatGridTable(data),
  });

  const pa = powerAnalysis(m.values, isFraction(metric) ? [0.01, 0.02] : [1, 2]);
  if (pa) {
    const maxN = Math.max(50, Math.min(1000, n * 4));
    const curve = pa.curve.filter((c) => c.n <= maxN && Number.isFinite(c.mdd));
    const yMax = Math.max(maxOf(curve.map((c) => c.hi).filter(Number.isFinite)), pa.mddAtN || 0) * 1.05 || 1;
    const series = [
      { label: 'Median pair', points: curve.map((c) => ({ x: c.n, y: c.mdd })), color: 1 as const },
      { label: 'Quartiles of the pairs', points: curve.map((c) => ({ x: c.n, y: c.lo })), color: 'ref' as const, dash: true },
      { label: 'Quartiles of the pairs (upper)', points: curve.map((c) => ({ x: c.n, y: c.hi })), color: 'ref' as const, dash: true },
    ];
    const at = pa.nFor.map((x) => `${x.delta}: ${Number.isFinite(x.n) ? count(x.n, 'case') : 'more than 20,000 cases'}`).join('; ');
    out.push({
      kind: 'line',
      ...ident('power', ds(dataset), s.structureName, metric),
      title: `Cases needed (${where})`,
      caption: `Smallest mean difference a paired t-test finds with 80% power (α = 0.05 / ${pa.pairs} pairs), from the spread of the paired differences. With these ${count(n, 'case')}: ${f3(pa.mddAtN)}. Cases needed for a difference of ${at}.`,
      summary: `Detectable difference against the number of cases.`,
      series,
      xLabel: 'Cases',
      yLabel: `Detectable difference in ${name}`,
      xDomain: [0, maxN],
      yDomain: [0, yMax],
      table: {
        columns: [{ label: 'Cases', numeric: true, digits: 0 }, { label: 'Detectable difference, median pair', numeric: true, digits: 4 }, { label: 'Lower quartile pair', numeric: true, digits: 4 }, { label: 'Upper quartile pair', numeric: true, digits: 4 }],
        rows: curve.map((c) => [c.n, c.mdd, c.lo, c.hi]),
      },
    });
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Manuscript figures                                                  */
/* ------------------------------------------------------------------ */

const COLORS: FigureColor[] = [1, 2, 3, 4, 5, 6];

function byDataset<T extends { dataset: string }>(rows: readonly T[]): [string, T[]][] {
  const m = new Map<string, T[]>();
  for (const r of rows) m.set(r.dataset, [...(m.get(r.dataset) ?? []), r]);
  return [...m].sort(([a], [b]) => a.localeCompare(b));
}

/** The figures beyond the per-dataset comparison, each only when the records carry its data. */
export function manuscriptFigures(all: readonly BenchmarkRecord[], q: ManyModelsQuery): FigureSpec[] {
  const records = usable(all);
  return manuscriptOf(scope(records, q), records, q.metric);
}

function manuscriptOf(s: Scope, all: readonly BenchmarkRecord[], metric: SegMetricKey): FigureSpec[] {
  const out: FigureSpec[] = [];
  const name = metricLabel(metric);

  // Volume agreement (Bland–Altman as a strip): pred − ref per case, bias and limits of agreement per model.
  const caseDiffs = new Map<string, { id: string; diff: number }[]>();
  for (const [k, recs] of latestByDatasetModel(s.records)) {
    caseDiffs.set(
      k,
      recs.flatMap((r) => {
        const v = r.segmentation?.[0] ? volumesMl(r.segmentation[0]) : null;
        return v ? [{ id: r.case.caseId, diff: v.pred - v.ref }] : [];
      })
    );
  }
  for (const [ds, rows] of byDataset(volumeAgreementRows(s.records, 1))) {
    const sorted = [...rows].sort((a, b) => s.label(a.model).localeCompare(s.label(b.model)));
    const dotRows: DotStripRow[] = sorted.map((r) => ({
      id: r.model,
      label: s.label(r.model),
      points: (caseDiffs.get(JSON.stringify([ds, r.model])) ?? []).map((p) => ({ id: p.id, label: p.id, value: p.diff })),
      median: r.bias,
      spread: [r.loaLow, r.loaHigh],
    }));
    out.push({
      kind: 'dots',
      ...ident('volume-agreement', { dataset: ds }, s.structureName),
      title: `Volume agreement (${ds}, ${s.structureName})`,
      caption: 'Predicted minus reference volume of each case, in mL. Tick: the mean difference (bias); bar: the 95% limits of agreement (Bland–Altman). The table adds the ICC(A,1).',
      summary: `Volume differences of ${count(rows.length, 'model')} on ${ds}.`,
      rows: dotRows,
      titles: { rowTitle: 'Model', pointTitle: 'Case', valueTitle: 'Predicted − reference (mL)', spreadTitle: '95% limits of agreement', medianTitle: 'Mean difference' },
      scale: 'linear',
      table: {
        columns: [
          { label: 'Model' },
          { label: 'Cases', numeric: true, digits: 0 },
          { label: 'Mean difference (mL)', numeric: true, digits: 2 },
          { label: 'Lower limit (mL)', numeric: true, digits: 2 },
          { label: 'Upper limit (mL)', numeric: true, digits: 2 },
          { label: 'ICC(A,1)', numeric: true },
          { label: 'ICC 95% CI, low', numeric: true },
          { label: 'ICC 95% CI, high', numeric: true },
        ],
        rows: sorted.map((r) => [s.label(r.model), r.n, r.bias, r.loaLow, r.loaHigh, r.icc, r.iccLow, r.iccHigh]),
      },
    });
  }

  // Liver/tumour records only: tumour inclusion and lesion detection read the groups' labels 1 and 2.
  const seg = all.filter((r) => r.task === 'segmentation').map((r) => ({ ...r, datasetName: canonicalDatasetId(r.datasetName) }));
  const label = modelLabels(seg);
  for (const [ds, pts] of byDataset(tumourInclusionPoints(seg))) {
    const models = [...new Set(pts.map((p) => p.model))].sort((a, b) => label(a).localeCompare(label(b)));
    const color = (m: string) => COLORS[models.indexOf(m) % COLORS.length]!;
    out.push({
      kind: 'scatter',
      ...ident('tumour-inclusion', { dataset: ds }),
      title: `Tumour inside the liver outline (${ds})`,
      caption: 'Share of the reference tumour that each model labels as liver or tumour, against its whole-liver Dice; one dot per case and model.',
      summary: `Tumour inclusion against whole-liver Dice on ${ds}.`,
      points: pts.map((p) => ({ x: p.dice, y: p.inclusion, color: color(p.model) })),
      groups: models.slice(0, COLORS.length).map((m) => ({ label: label(m), color: color(m) })),
      xLabel: 'Whole-liver Dice',
      yLabel: 'Tumour inclusion',
      table: {
        columns: [{ label: 'Model' }, { label: 'Case' }, { label: 'Whole-liver Dice', numeric: true }, { label: 'Tumour inclusion', numeric: true }],
        rows: pts.map((p) => [label(p.model), p.caseId, p.dice, p.inclusion]),
      },
    });
  }
  for (const [ds, strips] of byDataset(lesionStrips(seg))) {
    const sorted = [...strips].sort((a, b) => label(a.model).localeCompare(label(b.model)));
    const dotRows: DotStripRow[] = sorted.map((st) => ({
      id: st.model,
      label: label(st.model),
      points: st.lesions.map((l) => ({
        id: `${l.caseId}#${l.index}`,
        label: `${l.caseId}, lesion ${l.index + 1}${l.scored ? '' : ` (under ${st.minVolumeMl} mL, not scored)`}${l.detected ? '' : ', missed'}`,
        value: l.volumeMl,
        outlier: !l.detected,
      })),
    }));
    const found = sorted.map((st) => `${sorted.length > 1 ? `${label(st.model)}: ` : ''}${st.tp} of ${st.refLesions} scored lesions found, ${st.fpPerCase.toFixed(2)} false lesions per case`).join('; ');
    out.push({
      kind: 'dots',
      ...ident('lesion-detection', { dataset: ds }),
      title: `Lesions found (${ds})`,
      caption: `Each reference tumour lesion by its volume; a ring is a lesion the model missed. ${found}.`,
      summary: `Reference lesions found and missed on ${ds}.`,
      rows: dotRows,
      titles: { rowTitle: 'Model', pointTitle: 'Lesion', valueTitle: 'Lesion volume (mL)', outlierTitle: 'Missed' },
      scale: 'log',
      table: dotStripTable(dotRows, { rowTitle: 'Model', pointTitle: 'Lesion', valueTitle: 'Lesion volume (mL)', outlierTitle: 'Missed' }),
    });
  }

  // Run time per model and dataset (one inference per case).
  const rt = runtimeGroups(s.records);
  if (rt.length) {
    const rows: DotStripRow[] = [...rt]
      .sort((a, b) => label(a.model).localeCompare(label(b.model)) || a.dataset.localeCompare(b.dataset))
      .map((g) => ({
        id: JSON.stringify([g.model, g.dataset]),
        label: `${label(g.model)} · ${g.dataset}`,
        points: g.seconds.map((x) => ({ id: x.caseId, label: x.caseId, value: x.s })),
        median: quantile(
          g.seconds.map((x) => x.s),
          0.5
        ),
      }));
    const titles: DotStripTitles = { rowTitle: 'Model and dataset', pointTitle: 'Case', valueTitle: 'Inference time (s)' };
    out.push({
      kind: 'dots',
      ...ident('runtime'),
      title: 'Inference time',
      caption: `Seconds per case, tick at the median. Where it ran: ${runtimeSummary(s.records)}.`,
      summary: `Inference time of ${count(new Set(rt.map((g) => g.model)).size, 'model')}.`,
      rows,
      titles,
      scale: 'log',
      table: dotStripTable(rows, titles),
    });
  }

  // Case covariates.
  for (const cov of availableCovariates(s.records, 1)) {
    const pts = covariatePoints(s.records, cov, 1, metric);
    if (!pts.length) continue;
    const datasets = [...new Set(pts.map((p) => p.dataset))].sort();
    const tests = datasets.map((d) => `${d}: ${covariateTest(pts.filter((p) => p.dataset === d), cov.kind)}`).join('; ');
    const base = {
      ...ident('covariate', cov.id.replace(/^meta\./, ''), s.structureName, metric),
      title: `${name} by ${cov.label.toLowerCase()} (${s.structureName})`,
      caption: `One dot per case and model. ${tests}.`,
      summary: `${name} against ${cov.label.toLowerCase()}.`,
    };
    const table: ChartTable = {
      columns: [{ label: 'Dataset' }, { label: 'Model' }, { label: 'Case' }, { label: cov.label, numeric: cov.kind === 'numeric' }, { label: name, numeric: true }],
      rows: pts.map((p) => [p.dataset, label(p.model), p.caseId, p.x, p.y]),
    };
    if (cov.kind === 'numeric') {
      const color = (d: string) => COLORS[datasets.indexOf(d) % COLORS.length]!;
      out.push({
        ...base,
        kind: 'scatter',
        points: pts.map((p) => ({ x: p.x as number, y: p.y, color: color(p.dataset) })),
        groups: datasets.slice(0, COLORS.length).map((d) => ({ label: d, color: color(d) })),
        xLabel: cov.label,
        yLabel: name,
        table,
      });
    } else {
      const cats = [...new Set(pts.map((p) => String(p.x)))].sort();
      const rows: DotStripRow[] = cats.map((c) => {
        const vs = pts.filter((p) => String(p.x) === c);
        return {
          id: c,
          label: c,
          points: vs.map((p, i) => ({ id: `${p.dataset}/${p.model}/${p.caseId}/${i}`, label: `${label(p.model)} · ${p.caseId}`, value: p.y })),
          median: quantile(
            vs.map((p) => p.y),
            0.5
          ),
        };
      });
      out.push({ ...base, kind: 'dots', rows, titles: { rowTitle: cov.label, pointTitle: 'Case', valueTitle: name }, scale: 'linear', table });
    }
  }

  // Post-processing effect: raw and post-processed medians per model.
  for (const b of postprocessComparison(s.records, 1, metric)) {
    const columns = ['raw', ...b.variants];
    const rows = b.rows.map((r) => [r.raw, ...b.variants.map((v) => r.variants.find((x) => x.variant === v)?.median ?? null)]);
    const flat = rows.flat().filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    const lo = minOf(flat);
    const hi = maxOf(flat);
    const data: HeatGridData = {
      rows: b.rows.map((r) => label(r.model)),
      columns,
      values: rows,
      rowTitle: 'Model',
      columnTitle: 'Post-processing',
      valueTitle: `Median ${name}`,
    };
    const ps = b.rows.flatMap((r) => r.variants.map((v) => `${label(r.model)} ${v.variant}: ${fmtP(v.p)}`)).join('; ');
    out.push({
      kind: 'heat',
      ...ident('postprocessing', ds(b.base), s.structureName, metric),
      title: `Post-processing (${b.base}, ${s.structureName}, ${name})`,
      caption: `Median ${name} of the raw output and after each post-processing step, on the same cases. Signed-rank test, raw against post-processed: ${ps}.`,
      summary: `Median ${name} before and after post-processing on ${b.base}.`,
      data,
      domain: isFraction(metric) ? [lo, hi] : [hi, lo],
      digits: isFraction(metric) ? 3 : 1,
      table: heatGridTable(data),
    });
  }
  return out;
}

/** Every figure of the page, the details of each dataset included: what "Export figures" writes. */
export function allFigures(all: readonly BenchmarkRecord[], q: ManyModelsQuery): FigureSpec[] {
  const records = usable(all);
  const s = scope(records, q);
  const view = manyModelsView(records, { ...q, structure: s.structure ?? undefined });
  return [
    ...view.datasets.flatMap((d) => [...d.figures, ...(d.ok ? detailsOf(s, d.dataset, q.metric) : [])]),
    ...view.across,
    ...manuscriptOf(s, records, q.metric),
  ];
}

/* ------------------------------------------------------------------ */
/* The export view                                                     */
/* ------------------------------------------------------------------ */

/**
 * The records every export of the page is made from: case ids, image and
 * reference names, dataset names and record ids as salted pseudonyms
 * (./export-privacy sanitizeForExport, keyed by the profile's salt), patient
 * ids dropped, and model names and versions, the provider and the
 * environment strings masked (sanitizeFreeText). Two models whose masked
 * names coincide are numbered, "<path> (1)" and "<path> (2)", in the order of
 * their real keys, so they are never merged.
 */
export async function exportRecords(records: readonly BenchmarkRecord[], salt: string): Promise<BenchmarkRecord[]> {
  return (await masked(records, salt)).records;
}

async function masked(records: readonly BenchmarkRecord[], salt: string): Promise<{ records: BenchmarkRecord[]; datasets: Map<string, string> }> {
  const canonical = usable(records).map((r) => ({ ...r, datasetName: canonicalDatasetId(r.datasetName) }));
  const safe = (await sanitizeForExport(canonical, null, { salt })).records;
  const keys = [...new Set(canonical.map(recordModelKey))].sort();
  const masked = new Map<string, { name: string; version: string }>();
  const byMask = new Map<string, string[]>();
  for (const key of keys) {
    const r = canonical.find((x) => recordModelKey(x) === key)!;
    const m = { name: sanitizeFreeText(r.model.name), version: sanitizeFreeText(r.model.version) };
    masked.set(key, m);
    const mk = `${m.name}@${m.version}`;
    byMask.set(mk, [...(byMask.get(mk) ?? []), key]);
  }
  for (const group of byMask.values())
    if (group.length > 1) group.forEach((key, i) => (masked.get(key)!.name = `${masked.get(key)!.name} (${i + 1})`));
  // Figures name a dataset by its key ("dsA [lcc]": ranks, per case, across datasets) or by its
  // plain name (post-processing, volume agreement): map both.
  const datasets = new Map<string, string>();
  canonical.forEach((r, i) => {
    datasets.set(r.datasetName, safe[i]!.datasetName);
    datasets.set(datasetKey(r), datasetKey(safe[i]!));
  });
  const list = safe.map((r, i) => {
    const m = masked.get(recordModelKey(canonical[i]!))!;
    const out: BenchmarkRecord = {
      ...r,
      model: { ...r.model, name: m.name, version: m.version, sha256: sanitizeFreeText(r.model.sha256) },
      runtime: { ...r.runtime, provider: sanitizeFreeText(r.runtime.provider) },
    };
    if (r.env) out.env = Object.fromEntries(Object.entries(r.env).map(([k, v]) => [k, typeof v === 'string' ? sanitizeFreeText(v) : v])) as unknown as ReproEnv;
    return out;
  });
  return { records: list, datasets };
}

export interface ExportView {
  /** {@link exportRecords}. */
  records: BenchmarkRecord[];
  /** {@link allFigures} of the export records. */
  figures: FigureSpec[];
  /** The export-view figure that stands for a figure on the page. */
  find(spec: Pick<FigureSpec, 'key' | 'datasets'>): FigureSpec | undefined;
}

/** The figures as they are exported, and which one stands for each figure on the page. */
export async function exportView(records: readonly BenchmarkRecord[], salt: string, q: ManyModelsQuery): Promise<ExportView> {
  const { records: safe, datasets } = await masked(records, salt);
  const figures = allFigures(safe, q);
  const byKey = new Map(figures.map((f) => [JSON.stringify([f.key, f.datasets]), f]));
  return {
    records: safe,
    figures,
    find: (spec) => byKey.get(JSON.stringify([spec.key, spec.datasets.map((d) => datasets.get(d) ?? '')])),
  };
}

/** The text a cell of a p-value grid shows: three decimals, "<0.001" below that. */
export const pCellText = p3;
