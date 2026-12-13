/**
 * "Labels in this set" (#134): across the cases of a result set, how often
 * each label occurs, how its size varies, which cases are outliers and which
 * labels occur together. Closed by default behind a one-line summary; works
 * from the stored results only (lib/insights/label-stats.ts) and writes
 * nothing to storage.
 *
 * Three views, each with a table and a CSV download: the summary table (it is
 * the table; the CSV is in its menu), the size strip and the co-occurrence
 * grid (ChartFrame: "Show as table", PNG and CSV). With more than 12 labels a
 * ranked list of the strongest and weakest pairs replaces the grid.
 */
import { Download } from 'lucide-react';
import { useMemo, useState } from 'react';
import { displayNames } from '../../lib/benchmark/verdict';
import { labelName } from '../../lib/benchmark/label-names';
import {
  GRID_MAX_LABELS,
  OUTLIER_RULE,
  REFERENCE,
  OUTLIER_MIN_CASES,
  formatSize,
  summaryLine,
  summaryTable,
  unitWord,
  coOccurrence,
  labelSources,
  labelSummary,
  rankedPairs,
  type CoOccurrence,
  type LabelRow,
  type SizeUnit,
} from '../../lib/insights/label-stats';
import { useLabelSchemaStore } from '../../lib/labels/store';
import { CSV_TYPE, tableToCsv } from '../../lib/plots/export';
import type { ChartTable, DotStripRow, DotStripTitles, HeatGridData } from '../../lib/plots/kit';
import { dotStripTable } from '../../lib/plots/kit';
import { downloadText } from '../../lib/ui/download';
import { count } from '../../lib/ui/format';
import type { BenchmarkRecord } from '../../lib/benchmark/types';
import { ChartFrame } from '../plots/ChartFrame';
import { DotStrip } from '../plots/DotStrip';
import { HeatGrid } from '../plots/HeatGrid';
import { CollapsibleSection } from '../ui/Collapsible';
import { EmptyState } from '../ui/EmptyState';
import { Field, Select } from '../ui/Input';
import { OverflowMenu } from '../ui/Menu';
import { Table, THead, Td, Th, Tr } from '../ui/Table';

/** Pairs listed at each end of the ranking. */
const PAIRS_EACH_END = 10;

const percent = (share: number) => `${Math.round(share * 100)}%`;

/** Names from the label list the results were scored with, when the profile still has it. */
function useListNames(records: readonly BenchmarkRecord[]): Record<number, string> | undefined {
  const lists = useLabelSchemaStore((s) => s.lists);
  return useMemo(() => {
    const id = records.find((r) => r.labelListId)?.labelListId;
    const list = id ? lists.find((l) => l.id === id) : undefined;
    if (!list) return undefined;
    return Object.fromEntries(list.schema.labels.map((l) => [l.value, l.name]));
  }, [records, lists]);
}

const STRIP_TITLES = (unit: SizeUnit): DotStripTitles => ({
  rowTitle: 'Label',
  pointTitle: 'Case',
  valueTitle: `Volume (${unitWord(unit)})`,
  spreadTitle: '10th to 90th percentile',
  outlierTitle: `Outlier (${OUTLIER_RULE})`,
});

/** One strip row per label present somewhere, in this unit. */
function stripRows(rows: readonly LabelRow[], nameOf: (label: number) => string): DotStripRow[] {
  return rows.map((l) => {
    const out = new Set(l.outliers);
    return {
      id: `l${l.label}`,
      label: nameOf(l.label),
      points: l.values.map((v, i) => ({
        id: `c${i}`,
        label: v.caseId,
        value: v.value,
        ...(out.has(v) ? { outlier: true } : {}),
      })),
      median: l.median,
      spread: [l.p10, l.p90],
    };
  });
}

/** The strip's table, rounded in the CSV like the summary. */
function stripTable(rows: DotStripRow[], unit: SizeUnit): ChartTable {
  const t = dotStripTable(rows, STRIP_TITLES(unit));
  return { ...t, columns: t.columns.map((c) => (c.numeric ? { ...c, csvPrecision: 6 } : c)) };
}

function gridData(co: CoOccurrence, nameOf: (label: number) => string): HeatGridData {
  const names = co.labels.map(nameOf);
  return {
    rows: names,
    columns: names,
    values: co.share.map((row, i) => row.map((v, j) => (i === j ? null : v))),
    rowTitle: 'Cases with',
    columnTitle: 'Also with',
    valueTitle: 'Share of the row label’s cases',
    plain: co.labels.map((_, i) => ({
      row: i,
      column: i,
      text: String(co.both[i]![i]),
      note: 'cases with this label',
    })),
  };
}

function gridTable(co: CoOccurrence, nameOf: (label: number) => string): ChartTable {
  const rows: ChartTable['rows'] = [];
  co.labels.forEach((a, i) =>
    co.labels.forEach((b, j) =>
      rows.push([nameOf(a), nameOf(b), co.both[i]![i]!, co.both[i]![j]!, co.share[i]![j]!])
    )
  );
  return {
    columns: [
      { label: 'Label' },
      { label: 'Also with' },
      { label: 'Cases with the label', numeric: true },
      { label: 'Cases with both', numeric: true },
      { label: 'Share', numeric: true, csvPrecision: 4 },
    ],
    rows,
  };
}

function Together({ co, nameOf }: { co: CoOccurrence; nameOf: (label: number) => string }) {
  const title = 'Labels that occur together';
  if (co.labels.length <= GRID_MAX_LABELS) {
    const data = gridData(co, nameOf);
    return (
      <ChartFrame
        level={4}
        title={title}
        fileName="labels-together"
        caption="Of the cases with the row’s label, the share that also have the column’s. The diagonal is the number of cases."
        table={gridTable(co, nameOf)}
      >
        <HeatGrid
          {...data}
          domain={[0, 1]}
          summary={`Share of the cases with each label that also have each other label, for ${count(co.labels.length, 'label')}.`}
        />
      </ChartFrame>
    );
  }
  const all = rankedPairs(co);
  const shown =
    all.length <= PAIRS_EACH_END * 2
      ? all
      : [...all.slice(0, PAIRS_EACH_END), ...all.slice(-PAIRS_EACH_END)];
  // The first label names the row (the drawing cuts long row names); the second is printed in full in its own column.
  const data: HeatGridData = {
    rows: shown.map((p) => nameOf(p.from)),
    columns: ['Also with', 'Share', 'Cases'],
    values: shown.map((p) => [null, p.share, null]),
    rowTitle: 'Label',
    columnTitle: 'Measure',
    valueTitle: 'Share of the label’s cases',
    plain: shown.flatMap((p, r) => [
      { row: r, column: 0, text: nameOf(p.to) },
      { row: r, column: 2, text: `${p.both} of ${p.of}` },
    ]),
  };
  const table: ChartTable = {
    columns: [
      { label: 'Rank', numeric: true },
      { label: 'Label' },
      { label: 'Also with' },
      { label: 'Cases with the label', numeric: true },
      { label: 'Cases with both', numeric: true },
      { label: 'Share', numeric: true, csvPrecision: 4 },
    ],
    rows: all.map((p, i) => [i + 1, nameOf(p.from), nameOf(p.to), p.of, p.both, p.share]),
  };
  return (
    <ChartFrame
      level={4}
      title={title}
      fileName="label-pairs"
      caption={`${count(co.labels.length, 'label')} are too many for a grid: the ${shown.length < all.length ? `${PAIRS_EACH_END} strongest and ${PAIRS_EACH_END} weakest` : 'ranked'} pairs. Share: of the first label’s cases.`}
      table={table}
    >
      <div data-testid="label-pairs">
        <HeatGrid
          {...data}
          domain={[0, 1]}
          summary={`Label pairs ranked by how often the second label is in the first one's cases.`}
        />
      </div>
    </ChartFrame>
  );
}

export function LabelInsights({
  records,
  defaultOpen = false,
}: {
  /** The results that count (each model's newest per case). */
  records: readonly BenchmarkRecord[];
  /** Start open (tests). Default closed. */
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const [picked, setSource] = useState(REFERENCE);
  const models = useMemo(() => labelSources(records), [records]);
  const source = picked === REFERENCE || models.includes(picked) ? picked : REFERENCE;
  const modelName = useMemo(() => displayNames(models), [models]);
  const listNames = useListNames(records);
  const nameOf = useMemo(() => (label: number) => labelName(label, [listNames]), [listNames]);
  const s = useMemo(() => labelSummary(records, source), [records, source]);
  const co = useMemo(() => (open ? coOccurrence(records, source) : null), [open, records, source]);
  const from = source === REFERENCE ? 'the reference' : `${modelName(source)}’s predictions`;

  const sized = s.labels.filter((l) => l.present > 0);
  const units = (['mL', 'voxels'] as const).filter((u) => sized.some((l) => l.unit === u));
  const noVolume = s.labels.filter((l) => l.noValue > 0);
  const inVoxels = s.labels.filter((l) => l.lackingMl > 0);
  const outlierRows = s.labels.filter((l) => l.outliers.length > 0);

  return (
    <CollapsibleSection
      title={<span className="whitespace-nowrap">Labels in this set</span>}
      trailing={<span data-testid="label-insights-summary">{summaryLine(s, nameOf)}</span>}
      open={open}
      onOpenChange={setOpen}
      className="border-t"
      data-testid="label-insights"
    >
      {s.cases === 0 ? (
        <EmptyState compact title="No segmentation results">
          These results have no segmentation scores. Label statistics need per-label volumes.
        </EmptyState>
      ) : (
        <div className="space-y-4 pt-1">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <p className="max-w-[72ch] text-body-sm text-muted">
              Volumes from {from}. Share is of the {count(s.cases, 'case')} with results; a case
              without the label counts in the share and is left out of the sizes. Percentiles
              interpolate between ranks.
            </p>
            {models.length > 0 && (
              <Field label="Volumes from" className="w-56">
                <Select value={source} onChange={(e) => setSource(e.target.value)}>
                  <option value={REFERENCE}>Reference</option>
                  {models.map((m) => (
                    <option key={m} value={m}>
                      {modelName(m)}
                    </option>
                  ))}
                </Select>
              </Field>
            )}
          </div>

          <section className="space-y-2" aria-label="Labels in this set, summary">
            <div className="flex min-h-7 items-center justify-between gap-2">
              <h4 className="text-title font-semibold text-fg">Each label</h4>
              <OverflowMenu
                label="More for Each label"
                items={[
                  {
                    label: 'Download data (CSV)',
                    icon: <Download aria-hidden />,
                    // No byte-order mark: the chart kit keeps that to ChartFrame (tests/plot-export.test.ts).
                    onSelect: () =>
                      downloadText(
                        'labels-in-this-set.csv',
                        tableToCsv(summaryTable(s, nameOf)),
                        CSV_TYPE
                      ),
                  },
                ]}
              />
            </div>
            {/* Scrolls sideways on a narrow screen; focusable so the keyboard can scroll it. */}
            <div
              className="max-w-full overflow-x-auto"
              tabIndex={0}
              role="region"
              aria-label="Each label, table"
            >
              <Table aria-label="Labels in this set">
                <THead>
                  <tr>
                    <Th>Label</Th>
                    <Th numeric>Cases</Th>
                    <Th numeric>Median</Th>
                    <Th numeric>10th to 90th percentile</Th>
                    <Th numeric>Smallest</Th>
                    <Th numeric>Largest</Th>
                    <Th numeric>Outliers</Th>
                  </tr>
                </THead>
                <tbody>
                  {s.labels.map((l) => {
                    const u = unitWord(l.unit);
                    const none = l.present === 0;
                    const size = (v: number) => (none ? '–' : `${formatSize(v, l.unit)} ${u}`);
                    return (
                      <Tr key={l.label}>
                        <Td className="font-medium">{nameOf(l.label)}</Td>
                        <Td numeric>
                          {l.present} of {l.cases} ({percent(l.share)})
                        </Td>
                        <Td numeric>{size(l.median)}</Td>
                        <Td numeric>
                          {none
                            ? '–'
                            : `${formatSize(l.p10, l.unit)} to ${formatSize(l.p90, l.unit)} ${u}`}
                        </Td>
                        <Td numeric>{size(l.min)}</Td>
                        <Td numeric>{size(l.max)}</Td>
                        <Td numeric>{l.fences ? l.outliers.length : '–'}</Td>
                      </Tr>
                    );
                  })}
                </tbody>
              </Table>
            </div>
            {noVolume.map((l) => (
              <p key={`nv${l.label}`} className="text-body-sm text-muted">
                {nameOf(l.label)}: {count(l.noValue, 'case')} {l.noValue === 1 ? 'has' : 'have'}{' '}
                scores but no stored volume (imported scores carry none);{' '}
                {l.noValue === 1 ? 'it is' : 'they are'} not counted as having the label.
              </p>
            ))}
            {inVoxels.map((l) => (
              <p key={`vx${l.label}`} className="text-body-sm text-muted">
                {nameOf(l.label)} is in voxels: {count(l.lackingMl, 'case')}{' '}
                {l.lackingMl === 1 ? 'has' : 'have'} no volume in mL.
              </p>
            ))}
            <p className="text-body-sm text-fg" data-testid="label-outliers">
              {outlierRows.length === 0
                ? `No outlier cases (${OUTLIER_RULE} of a label’s volumes; needs ${OUTLIER_MIN_CASES} or more cases with the label).`
                : `Check these cases, ${OUTLIER_RULE} of the label’s volumes: ${outlierRows
                    .map(
                      (l) =>
                        `${nameOf(l.label)}: ${l.outliers.map((o) => `${o.caseId} (${formatSize(o.value, l.unit)} ${unitWord(l.unit)})`).join(', ')}`
                    )
                    .join('; ')}.`}
            </p>
          </section>

          {units.map((unit) => {
            const rows = stripRows(
              sized.filter((l) => l.unit === unit),
              nameOf
            );
            const outliers = rows.reduce((n, r) => n + r.points.filter((p) => p.outlier).length, 0);
            const titles = STRIP_TITLES(unit);
            return (
              <ChartFrame
                key={unit}
                level={4}
                title={units.length > 1 ? `Size by label, ${unitWord(unit)}` : 'Size by label'}
                fileName={`label-sizes-${unit === 'mL' ? 'ml' : 'voxels'}`}
                caption={`One dot per case with the label, log axis. Tick: median. Bar: 10th to 90th percentile. Ring: ${OUTLIER_RULE}.`}
                table={stripTable(rows, unit)}
              >
                <DotStrip
                  rows={rows}
                  {...titles}
                  scale="log"
                  width={720}
                  format={(v) => `${formatSize(v, unit)} ${unitWord(unit)}`}
                  summary={`Volume of ${count(rows.length, 'label')} across ${count(s.cases, 'case')}; ${count(outliers, 'outlier')}.`}
                />
              </ChartFrame>
            );
          })}

          {co && co.labels.length >= 2 && sized.length > 0 && <Together co={co} nameOf={nameOf} />}
        </div>
      )}
    </CollapsibleSection>
  );
}
