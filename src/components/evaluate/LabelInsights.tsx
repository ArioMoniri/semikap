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
 * ranked list of the strongest and weakest pairs replaces the grid. A label
 * with more than BIN_ABOVE cases is drawn as counts per bin (LabelSizeBins).
 *
 * Work. Nothing is worked out while the section is hidden (the Analysis page
 * stays mounted, hidden, while a comparison is open): the summary line once
 * the section is shown, the charts and the co-occurrence once it is open.
 */
import { Download } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { displayNames } from '../../lib/benchmark/verdict';
import {
  BIN_ABOVE,
  GRID_MAX_LABELS,
  OUTLIER_MIN_CASES,
  OUTLIER_RULE,
  PERCENTILE_MIN_CASES,
  REFERENCE,
  coOccurrence,
  formatSize,
  labelSources,
  labelSummary,
  namerFromLists,
  rankedPairs,
  summaryLine,
  summaryTable,
  unitWord,
  type CoOccurrence,
  type LabelNamer,
  type LabelRow,
  type LabelSummary,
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
import { LabelSizeBins, type BinRow } from './LabelSizeBins';

/** Pairs listed at each end of the ranking. */
const PAIRS_EACH_END = 10;
/** Outlier cases named (and, in the binned view, drawn) for one label; the rest are counted. */
const OUTLIERS_NAMED = 20;

const percent = (share: number) => `${Math.round(share * 100)}%`;
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Names from each record's own label list, when the profile still has it. */
function useNamer(): LabelNamer {
  const lists = useLabelSchemaStore((s) => s.lists);
  return useMemo(() => namerFromLists(lists), [lists]);
}

/**
 * Whether the element is shown (laid out with a size: not inside a hidden
 * page); true where there is no ResizeObserver (the server, tests). A hidden
 * element has no size, so a resize tells when it is shown or hidden again.
 */
function useShown<T extends Element>() {
  const ref = useRef<T>(null);
  const [on, setOn] = useState(() => typeof ResizeObserver === 'undefined');
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const read = () => setOn(el.getClientRects().length > 0);
    read();
    const watch = new ResizeObserver(read);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  return [ref, on] as const;
}

/**
 * `make()` while `active`; while not, the last value made (so a section that
 * is hidden keeps what it showed and nothing is worked out for it).
 */
function useWhile<T>(active: boolean, make: () => T, deps: readonly unknown[]): T | null {
  const [kept, keep] = useState<{ deps: readonly unknown[]; value: T } | null>(null);
  const fresh = kept && kept.deps.length === deps.length && kept.deps.every((d, i) => Object.is(d, deps[i]));
  const value = active && !fresh ? make() : null;
  useEffect(() => {
    if (value !== null) keep({ deps, value });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `value` is new exactly when the deps are.
  }, [value]);
  return value ?? kept?.value ?? null;
}

const STRIP_TITLES = (unit: SizeUnit): DotStripTitles => ({
  rowTitle: 'Label',
  pointTitle: 'Case',
  valueTitle: `Volume (${unitWord(unit)})`,
  spreadTitle: '10th to 90th percentile',
  outlierTitle: `Outlier (${OUTLIER_RULE})`,
});

/** One strip row per label with sizes in this unit. */
function stripRows(rows: readonly LabelRow[]): DotStripRow[] {
  return rows.map((l) => {
    const out = new Set(l.outliers);
    return {
      id: `l${l.label}-${l.name}`,
      label: l.name,
      points: l.sizes.map((v, i) => ({
        id: `c${i}`,
        label: v.caseId,
        value: v.value,
        ...(out.has(v) ? { outlier: true } : {}),
      })),
      median: l.median,
      ...(Number.isFinite(l.p10) ? { spread: [l.p10, l.p90] as [number, number] } : {}),
    };
  });
}

/** The strip's table, rounded in the CSV like the summary. */
function stripTable(rows: DotStripRow[], unit: SizeUnit): ChartTable {
  const t = dotStripTable(rows, STRIP_TITLES(unit));
  return { ...t, columns: t.columns.map((c) => (c.numeric ? { ...c, csvPrecision: 6 } : c)) };
}

function SizeChart({ unit, rows, many, cases }: { unit: SizeUnit; rows: LabelRow[]; many: boolean; cases: number }) {
  const strip = useMemo(() => stripRows(rows), [rows]);
  const table = useMemo(() => stripTable(strip, unit), [strip, unit]);
  const binned = rows.some((l) => l.sizes.length > BIN_ABOVE);
  const bins = useMemo<BinRow[] | null>(
    () =>
      binned
        ? rows.map((l) => ({
            id: `l${l.label}-${l.name}`,
            label: l.name,
            values: l.sizes.map((v) => v.value),
            median: l.median,
            ...(Number.isFinite(l.p10) ? { spread: [l.p10, l.p90] as [number, number] } : {}),
            outliers: l.outliers.map((o) => o.value),
          }))
        : null,
    [rows, binned]
  );
  const titles = STRIP_TITLES(unit);
  const outliers = rows.reduce((n, l) => n + l.outliers.length, 0);
  const summary = `Volume of ${count(rows.length, 'label')} across ${count(cases, 'case')}; ${count(outliers, 'outlier')}.`;
  const bar = `Bar: 10th to 90th percentile (from ${PERCENTILE_MIN_CASES} cases).`;
  return (
    <ChartFrame
      level={4}
      title={many ? `Size by label, ${unitWord(unit)}` : 'Size by label'}
      fileName={`label-sizes-${unit === 'mL' ? 'ml' : 'voxels'}`}
      caption={
        bins
          ? `A label has more than ${BIN_ABOVE} cases, so each label is drawn as counts per bin, log axis. Tick: median. ${bar} Ring: outlier (up to ${OUTLIERS_NAMED} a label). The table lists every case.`
          : `One dot per case with the label, log axis. Tick: median. ${bar} Ring: ${OUTLIER_RULE}.`
      }
      table={table}
    >
      {bins ? (
        <LabelSizeBins
          rows={bins}
          summary={summary}
          valueTitle={titles.valueTitle}
          spreadTitle={titles.spreadTitle!}
          outlierTitle="Outlier"
          ringCap={OUTLIERS_NAMED}
        />
      ) : (
        <DotStrip
          rows={strip}
          {...titles}
          scale="log"
          width={720}
          format={(v) => `${formatSize(v, unit)} ${unitWord(unit)}`}
          summary={summary}
        />
      )}
    </ChartFrame>
  );
}

function gridData(co: CoOccurrence): HeatGridData {
  return {
    rows: co.labels,
    columns: co.labels,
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

function gridTable(co: CoOccurrence): ChartTable {
  const rows: ChartTable['rows'] = [];
  co.labels.forEach((a, i) =>
    co.labels.forEach((b, j) => rows.push([a, b, co.both[i]![i]!, co.both[i]![j]!, co.share[i]![j]!]))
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

function Together({ co }: { co: CoOccurrence }) {
  const title = 'Labels that occur together';
  if (co.labels.length <= GRID_MAX_LABELS) {
    return (
      <ChartFrame
        level={4}
        title={title}
        fileName="labels-together"
        caption="Of the cases with the row’s label, the share that also have the column’s. The diagonal is the number of cases."
        table={gridTable(co)}
      >
        <HeatGrid
          {...gridData(co)}
          domain={[0, 1]}
          summary={`Share of the cases with each label that also have each other label, for ${count(co.labels.length, 'label')}.`}
        />
      </ChartFrame>
    );
  }
  const all = rankedPairs(co);
  const shown = all.length <= PAIRS_EACH_END * 2 ? all : [...all.slice(0, PAIRS_EACH_END), ...all.slice(-PAIRS_EACH_END)];
  // The first label names the row (the drawing cuts long row names); the second is printed in full in its own column.
  const data: HeatGridData = {
    rows: shown.map((p) => p.from),
    columns: ['Also with', 'Share', 'Cases'],
    values: shown.map((p) => [null, p.share, null]),
    rowTitle: 'Label',
    columnTitle: 'Measure',
    valueTitle: 'Share of the label’s cases',
    plain: shown.flatMap((p, r) => [
      { row: r, column: 0, text: p.to },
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
    rows: all.map((p, i) => [i + 1, p.from, p.to, p.of, p.both, p.share]),
  };
  return (
    <ChartFrame
      level={4}
      title={title}
      fileName="label-pairs"
      caption={`${count(co.labels.length, 'label')} are too many for a grid: the ${shown.length < all.length ? `${PAIRS_EACH_END} strongest and ${PAIRS_EACH_END} weakest` : 'ranked'} pairs. Share: of the first label’s cases. Labels in no case are left out.`}
      table={table}
    >
      <div data-testid="label-pairs">
        <HeatGrid {...data} domain={[0, 1]} summary="Label pairs ranked by how often the second label is in the first one's cases." />
      </div>
    </ChartFrame>
  );
}

/** Says when the table is wider than its box, so the columns past the edge are not missed. */
function useOverflows<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [wide, setWide] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    // The table's own box (ui/Table) is the one that scrolls; check both.
    const boxes = [el, el.firstElementChild].filter((b): b is Element => !!b);
    const read = () => setWide(boxes.some((b) => b.scrollWidth > b.clientWidth + 1));
    read();
    const watch = new ResizeObserver(read);
    for (const b of boxes) watch.observe(b);
    const table = el.querySelector('table');
    if (table) watch.observe(table);
    return () => watch.disconnect();
  }, []);
  return [ref, wide] as const;
}

function outlierText(rows: readonly LabelRow[]): string {
  const flagged = rows.filter((l) => l.outliers.length > 0);
  if (flagged.length === 0) {
    return `No case is ${OUTLIER_RULE} (needs ${OUTLIER_MIN_CASES} or more cases with a size).`;
  }
  return `${cap(OUTLIER_RULE)}: ${flagged
    .map((l) => {
      const named = l.outliers.slice(0, OUTLIERS_NAMED).map((o) => `${o.caseId} (${formatSize(o.value, l.unit)} ${unitWord(l.unit)})`);
      const more = l.outliers.length - named.length;
      return `${l.name}: ${named.join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
    })
    .join('; ')}.`;
}

function SummaryTable({ s }: { s: LabelSummary }) {
  const [box, wide] = useOverflows<HTMLDivElement>();
  return (
    <>
      {/* Scrolls sideways on a narrow screen; focusable so the keyboard can scroll it. */}
      <div ref={box} className="max-w-full overflow-x-auto" tabIndex={0} role="region" aria-label="Each label, table">
        <Table aria-label="Labels in this set">
          <THead>
            <tr>
              <Th>Label</Th>
              <Th numeric>Cases</Th>
              <Th numeric>Outliers</Th>
              <Th numeric>Median</Th>
              <Th numeric>10th to 90th percentile</Th>
              <Th numeric>Smallest</Th>
              <Th numeric>Largest</Th>
            </tr>
          </THead>
          <tbody>
            {s.labels.map((l) => {
              const u = unitWord(l.unit);
              const none = l.sizes.length === 0;
              const size = (v: number) => (none ? '–' : `${formatSize(v, l.unit)} ${u}`);
              return (
                <Tr key={l.name}>
                  <Td className="font-medium">{l.name}</Td>
                  <Td numeric>{l.known === 0 ? '–' : `${l.present} of ${l.known} (${percent(l.share)})`}</Td>
                  <Td numeric>{l.fences ? l.outliers.length : '–'}</Td>
                  <Td numeric>{size(l.median)}</Td>
                  <Td numeric>
                    {Number.isFinite(l.p10) ? `${formatSize(l.p10, l.unit)} to ${formatSize(l.p90, l.unit)} ${u}` : '–'}
                  </Td>
                  <Td numeric>{size(l.min)}</Td>
                  <Td numeric>{size(l.max)}</Td>
                </Tr>
              );
            })}
          </tbody>
        </Table>
      </div>
      {wide && (
        <p className="text-body-sm text-muted" data-testid="label-table-scrolls">
          The table is wider than the page: scroll it sideways for the size columns.
        </p>
      )}
    </>
  );
}

function Notes({ s }: { s: LabelSummary }) {
  const lines: string[] = [];
  const allNoVolume = s.labels.length > 0 && s.labels.every((l) => l.noValue === l.cases);
  if (allNoVolume) {
    lines.push(
      `None of the ${count(s.cases, 'case')} has a stored volume (imported scores carry none), so there are no label counts or sizes.`
    );
  } else {
    for (const l of s.labels) {
      if (l.noValue > 0) {
        lines.push(
          `${l.name}: ${count(l.noValue, 'case')} ${l.noValue === 1 ? 'has' : 'have'} scores but no stored volume (imported scores carry none); left out of the count and the sizes.`
        );
      }
      if (l.lackingMl > 0) {
        lines.push(
          `${l.name}: ${count(l.lackingMl, 'case')} with the label ${l.lackingMl === 1 ? 'has' : 'have'} no volume in mL; left out of the sizes.`
        );
      }
      if (l.unit === 'voxels' && l.sizes.length > 0) {
        lines.push(
          `${l.name} is in voxels: no case has a volume in mL. Voxel sizes may differ between cases; sizes are not comparable across cases with different spacing.`
        );
      }
    }
  }
  if (s.refConflicts > 0) {
    lines.push(
      `${count(s.refConflicts, 'case')}: the models’ records give different reference volumes; the first record’s is used.`
    );
  }
  return (
    <>
      {lines.map((line) => (
        <p key={line} className="text-body-sm text-muted">
          {line}
        </p>
      ))}
    </>
  );
}

export function LabelInsights({
  records,
  id,
  defaultOpen = false,
}: {
  /** The results that count (each model's newest per case). */
  records: readonly BenchmarkRecord[];
  /** Tells two mounts apart (the Analysis page stays mounted under a comparison): `label-insights-<id>`. */
  id: 'analysis' | 'comparison';
  /** Start open (tests). Default closed. */
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const [picked, setSource] = useState(REFERENCE);
  const [root, onScreen] = useShown<HTMLDivElement>();
  const models = useMemo(() => labelSources(records), [records]);
  const source = picked === REFERENCE || models.includes(picked) ? picked : REFERENCE;
  const modelName = useMemo(() => displayNames(models), [models]);
  const namer = useNamer();
  const s = useWhile(onScreen, () => labelSummary(records, source, namer), [records, source, namer]);
  const co = useWhile(onScreen && open, () => coOccurrence(records, source, namer), [records, source, namer]);
  const from = source === REFERENCE ? 'the reference' : `${modelName(source)}’s predictions`;

  const sized = s ? s.labels.filter((l) => l.sizes.length > 0) : [];
  const units = (['mL', 'voxels'] as const).filter((u) => sized.some((l) => l.unit === u));

  return (
    <CollapsibleSection
      ref={root}
      title={<span className="whitespace-nowrap">Labels in this set</span>}
      trailing={<span data-testid="label-insights-summary">{s ? summaryLine(s) : ''}</span>}
      open={open}
      onOpenChange={setOpen}
      className="border-t [contain:layout_style]"
      data-testid={`label-insights-${id}`}
    >
      {!s ? null : s.cases === 0 ? (
        <EmptyState compact title="No segmentation results">
          These results have no segmentation scores. Label statistics need per-label volumes.
        </EmptyState>
      ) : (
        <div className="space-y-4 pt-1">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <p className="max-w-[72ch] text-body-sm text-muted">
              Volumes from {from}
              {id === 'analysis' ? ', pooled over every result set on this page (labels matched by name)' : ''}. Cases: those
              with the label, of the {count(s.cases, 'case')} with results less those with no stored volume; a case
              with no row for a label counts as without it. Sizes leave out cases without the label. Quartiles and
              percentiles interpolate between ranks (numpy’s default); the 10th to 90th percentile is shown from{' '}
              {PERCENTILE_MIN_CASES} cases.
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
                    onSelect: () =>
                      downloadText('labels-in-this-set.csv', tableToCsv(summaryTable(s)), CSV_TYPE, { bom: true }),
                  },
                ]}
              />
            </div>
            <SummaryTable s={s} />
            <Notes s={s} />
            <p className="text-body-sm text-fg" data-testid="label-outliers">
              {outlierText(s.labels)}
            </p>
          </section>

          {open &&
            units.map((unit) => (
              <SizeChart
                key={unit}
                unit={unit}
                rows={sized.filter((l) => l.unit === unit)}
                many={units.length > 1}
                cases={s.cases}
              />
            ))}

          {co && co.labels.length >= 2 && s.labels.some((l) => l.present > 0) && <Together co={co} />}
        </div>
      )}
    </CollapsibleSection>
  );
}
