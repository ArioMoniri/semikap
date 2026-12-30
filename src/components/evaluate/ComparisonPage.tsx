/**
 * One saved comparison (`#/evaluate/<id>/<tab>`, UX spec §3.3 and the
 * compare-results mockup): its name, what it compares, and five tabs over its
 * own results.
 *
 * - Summary: the verdict in plain words with its measures, what the verdict
 *   means, the ranking for 3 or more models, the 3 cases where the models
 *   disagree most and the next steps.
 * - Cases: every case, ordered by disagreement, with a stepper and a Details
 *   inspector for the selected case.
 * - Statistics, Subgroups, Report: the Leaderboard's details, Analysis and
 *   Governance, for this comparison's results.
 *
 * Only the open tab is mounted. The paired comparison's settings live here,
 * so the Summary reads what Statistics sets, and while the page is hidden its
 * results keep the records last shown (nothing is recomputed). Agent work-up
 * comparisons keep their single trace view. Rename and delete are here.
 */

import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, ChevronLeft, ChevronRight, Lock, X } from 'lucide-react';
import { MAX_NAME, type Comparison } from '../../lib/benchmark/comparisons';
import { boundResults } from '../../lib/benchmark/comparison-verdict';
import { ComparisonDetails } from './ComparisonDetails';
import { ReadersResult } from './ReadersResult';
import { frozenCheck, frozenDay, type FrozenCheck } from '../../lib/benchmark/freeze';
import { useBenchmarkStore } from '../../lib/state/benchmarkStore';
import { useRegistry } from '../../lib/registry/useRegistry';
import { leaderboardFiles, newestPerCase, setAsideText, splitText, type CountedResults } from '../../lib/benchmark/result-sets';
import {
  CHIP_MEANING,
  casesByDisagreement,
  comparisonDescription,
  nextSteps,
  ranking,
  topDisagreements,
  type CaseRow,
} from '../../lib/benchmark/comparison-summary';
import { headlineMetrics } from '../../lib/benchmark/answer';
import { displayNames, metricInfo, type MetricInfo } from '../../lib/benchmark/verdict';
import { casePairing, defaultCompareMetric, isBuiltinMetric, metricMapsByModel, type CompareMetric } from '../../lib/eval/compare-records';
import type { BenchmarkRecord } from '../../lib/benchmark/types';
import { useComparisonStore } from '../../lib/state/comparisonStore';
import { COMPARISON_TABS, COMPARISON_TAB_TITLES, type ComparisonTab } from '../../lib/ui/evaluate-route';
import { count } from '../../lib/ui/format';
import { directionText } from '../../lib/ui/glossary';
import { pairedOptions, summarizeOptions } from '../../lib/ui/options-summary';
import { cn } from '../../lib/ui/cn';
import { Button } from '../ui/Button';
import { CollapsibleSection } from '../ui/Collapsible';
import { EmptyState } from '../ui/EmptyState';
import { Input } from '../ui/Input';
import { InlineMessage, KeyValue, PageHeader, PanelHeader } from '../ui/Panel';
import { IMAGE_EXAMPLE, IMAGE_EXAMPLE_NOTE } from '../../lib/benchmark/image-example';
import { LabelListNote } from '../LabelListNote';
import { OpenCase } from './OpenCase';
import { noValueCasesNote } from '../../lib/inference/non-finite';
import { ConfirmDialog } from '../ui/Dialog';
import { Table, THead, Td, Th, Tr } from '../ui/Table';
import { Tabs, tabPanelProps } from '../ui/Tabs';
import { Term } from '../ui/Term';
import { RankVerdictChip } from '../ui/VerdictChip';
import { Tag } from '../ui/Tag';
import { FreezePanel } from './FreezePanel';
import { ComparisonAnswer, ModelName } from '../ComparisonAnswer';
import { TraceEvalPanel } from '../TraceEvalPanel';
import { SubgroupsTab } from './ComparisonSubgroups';
import { useComparisonAnswer, usePairedComparison, type PairedComparison } from '../usePairedComparison';
import { useLastShown, useSameItems } from '../useSteady';

/** The tabs drawn from today's Evaluate pages, for this comparison's results. */
export interface ComparisonViews {
  /**
   * The Leaderboard's details, with the page's paired comparison: `counted`
   * are the results that count (newest per model and case), `all` every
   * bound result (what its CSV and JSON export).
   */
  statistics(paired: PairedComparison, counted: CountedResults, all: readonly BenchmarkRecord[], c: Comparison): ReactNode;
  /** Under Subgroups' "More analysis": completeness, concordance, failures, case review, plots. */
  subgroups(records: BenchmarkRecord[]): ReactNode;
  /** Governance: model card, addendum, reference set, CLAIM checklist (the freeze and bundle are FreezePanel's). */
  report(records: BenchmarkRecord[], c: Comparison): ReactNode;
}

function Shell({ titleId, children }: { titleId: string; children: ReactNode }) {
  return (
    <div role="region" aria-labelledby={titleId} className="max-w-page space-y-4 px-6 py-5">
      {children}
    </div>
  );
}

function BackLink({ onBack }: { onBack(): void }) {
  return (
    <Button variant="ghost" size="xs" className="-ml-2" onClick={onBack}>
      <ArrowLeft /> Comparisons
    </Button>
  );
}

export function ComparisonPage({
  id,
  tab,
  active,
  records,
  onBack,
  onTab,
  views,
}: {
  id: string;
  tab: ComparisonTab;
  /** The page is shown (Evaluate is the open workspace). */
  active: boolean;
  records: readonly BenchmarkRecord[];
  /** Back to the list (also after a delete). */
  onBack(): void;
  onTab(tab: ComparisonTab): void;
  views: ComparisonViews;
}) {
  const titleId = useId();
  const comparison = useComparisonStore((s) => s.list.find((c) => c.id === id));
  const loaded = useComparisonStore((s) => s.loaded);

  if (!comparison) {
    return (
      <Shell titleId={titleId}>
        <BackLink onBack={onBack} />
        <PageHeader title="Comparison" titleId={titleId} />
        {loaded ? (
          <EmptyState
            title="This comparison is not in this profile"
            actions={
              <Button variant="primary" onClick={onBack}>
                Show comparisons
              </Button>
            }
          >
            It may have been deleted, or saved in another profile.
          </EmptyState>
        ) : (
          <p className="text-body text-muted" role="status">
            Reading the comparison…
          </p>
        )}
      </Shell>
    );
  }
  return (
    <Loaded
      comparison={comparison}
      tab={tab}
      active={active}
      records={records}
      onBack={onBack}
      onTab={onTab}
      views={views}
      titleId={titleId}
    />
  );
}

function Loaded({
  comparison: c,
  tab,
  active,
  records,
  onBack,
  onTab,
  views,
  titleId,
}: {
  comparison: Comparison;
  tab: ComparisonTab;
  active: boolean;
  records: readonly BenchmarkRecord[];
  onBack(): void;
  onTab(tab: ComparisonTab): void;
  views: ComparisonViews;
  titleId: string;
}) {
  const rename = useComparisonStore((s) => s.rename);
  const remove = useComparisonStore((s) => s.remove);
  const unfreeze = useComparisonStore((s) => s.unfreeze);
  const profileId = useBenchmarkStore((s) => s.currentProfileId);
  const entries = useRegistry();
  const [editing, setEditing] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [unfreezing, setUnfreezing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const tabsId = useId();

  // While hidden, keep the records last shown; a rebuilt list with the same
  // results is the same list. Either way the paired tests are not redone.
  const shown = useLastShown(records, active);
  const bound = useMemo(() => boundResults(c, shown), [c, shown]);
  // Every bound result, and of them the ones that count (each model's newest
  // per case, as bound.records): the list, every tab and the report read these.
  const boundAll = useSameItems(bound.all) as BenchmarkRecord[];
  const counted = useMemo(() => newestPerCase(boundAll), [boundAll]);
  const boundRecords = counted.records;
  // A frozen comparison is computed at its frozen settings, read-only.
  const paired = usePairedComparison(boundRecords, c.frozen?.settings ?? null);
  // Whether a frozen comparison's results are still the ones it was frozen
  // with, and still give its statistics. Not before the stored results are
  // read: until then none are found, which is not a change.
  const recordsRead = useBenchmarkStore((s) => s.recordsRead);
  const [check, setCheck] = useState<{ of: unknown; check: FrozenCheck } | null>(null);
  useEffect(() => {
    if (!c.frozen || !recordsRead) return;
    let live = true;
    const of = c.frozen;
    void frozenCheck(of, shown, boundRecords).then((x) => {
      if (live) setCheck({ of, check: x });
    });
    return () => {
      live = false;
    };
  }, [c.frozen, shown, boundRecords, recordsRead]);
  const checkNow = c.frozen && check?.of === c.frozen ? check.check : null;
  const inputsNow = checkNow?.inputs ?? null;
  const frozenTagNote = useId();
  const changedFiles = useMemo(() => {
    if (!inputsNow || inputsNow.same) return '';
    const sets = leaderboardFiles(shown);
    const names = inputsNow.changedFiles.map((k) => sets.find((x) => x.key === k)?.label ?? 'a file no longer stored');
    return names.join(', ');
  }, [inputsNow, shown]);
  // The Cases tab counts the rows it shows today, which can differ from the saved count.
  const casesFound = useDeciding(paired).rows.length;

  const traceBinding = useMemo(
    () => (c.results.store === 'traces' ? { files: c.results.traceFiles, models: c.models.map((m) => m.id) } : undefined),
    [c]
  );

  async function saveName() {
    if (editing === null) return;
    try {
      await rename(c.id, editing);
      setEditing(null);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  const description = comparisonDescription(c);

  return (
    <Shell titleId={titleId}>
      <BackLink onBack={onBack} />
      {editing !== null ? (
        <form
          className="flex flex-wrap items-center gap-2 pb-4"
          onSubmit={(e) => {
            e.preventDefault();
            void saveName();
          }}
        >
          <h1 id={titleId} className="sr-only">
            {c.name}
          </h1>
          <Input
            autoFocus
            aria-label="Comparison name"
            value={editing}
            maxLength={MAX_NAME}
            onChange={(e) => setEditing(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setEditing(null);
            }}
            className="w-[360px]"
          />
          <Button type="submit" variant="primary">
            Save name
          </Button>
          <Button onClick={() => setEditing(null)}>Cancel</Button>
        </form>
      ) : (
        <PageHeader
          title={c.name}
          titleId={titleId}
          description={description}
          actions={
            <>
              {c.frozen && (
                <>
                  <Tag data-testid="frozen-chip" aria-describedby={frozenTagNote}>
                    <Lock aria-hidden="true" /> Frozen {frozenDay(c.frozen.at)}
                  </Tag>
                  <span id={frozenTagNote} className="sr-only">
                    Its results, reference set, settings and verdict are pinned. Unfreeze it to change them.
                  </span>
                  <Button onClick={() => setUnfreezing(true)}>Unfreeze</Button>
                </>
              )}
              <Button onClick={() => setEditing(c.name)}>Rename</Button>
              <Button variant="danger" onClick={() => setConfirming(true)}>
                Delete
              </Button>
            </>
          }
        />
      )}
      {error && <InlineMessage tone="danger">{error}</InlineMessage>}
      <ComparisonDetails comparison={c} />
      {c.example === IMAGE_EXAMPLE && (
        // Above the tabs: Summary, Cases and Report all say the reference is the app's, not a person's (#155).
        <div data-testid="image-example-note">
          <InlineMessage role="note">{IMAGE_EXAMPLE_NOTE}</InlineMessage>
        </div>
      )}
      {confirming && (
        <ConfirmDialog
          title="Delete this comparison?"
          description={
            c.results.store === 'reads'
              ? 'The table of reads it was made from stays. Delete it in step 2 of a new Readers vs AI comparison.'
              : 'Its results stay in the Leaderboard.'
          }
          confirmLabel="Delete comparison"
          cancelLabel="Keep it"
          onClose={() => setConfirming(false)}
          onConfirm={() => {
            void remove(c.id).then(onBack);
          }}
        />
      )}
      {unfreezing && c.frozen && (
        <ConfirmDialog
          title="Unfreeze this comparison?"
          description="Its settings can change again, and the bundle waits for the next freeze. The history keeps this freeze."
          confirmLabel="Unfreeze"
          cancelLabel="Keep it frozen"
          onClose={() => setUnfreezing(false)}
          onConfirm={() => {
            setUnfreezing(false);
            const of = c.frozen?.definitionId;
            if (of) unfreeze(c.id, of).catch((e: unknown) => setError((e as Error).message));
          }}
        />
      )}
      {inputsNow && !inputsNow.same && (
        <InlineMessage tone="warning" role="alert">
          {`The results this comparison was frozen with changed${changedFiles ? ` (${changedFiles})` : ''}${inputsNow.missing ? `; ${count(inputsNow.missing, 'result')} removed` : ''}${inputsNow.labelListChanged ? '; some were scored with another label list' : ''}. What is shown is not the frozen result.`}
        </InlineMessage>
      )}
      {inputsNow?.same && checkNow && !checkNow.outputsSame && (
        <InlineMessage tone="warning" role="status" data-testid="frozen-outputs-changed">
          These results were computed differently when frozen. The frozen numbers are in the bundle.
        </InlineMessage>
      )}
      {bound.changed && !c.frozen && (
        <InlineMessage tone="warning">
          These results changed since the comparison was saved. Some of its scores were removed or replaced.
        </InlineMessage>
      )}
      {c.results.store === 'reads' ? (
        <ReadersResult comparison={c} />
      ) : c.results.store === 'traces' ? (
        <section className="rounded-sm border border-line bg-panel p-3" aria-label="Trace scores">
          <TraceEvalPanel key={`traces-${c.id}`} bound={traceBinding} />
        </section>
      ) : boundRecords.length === 0 ? (
        <EmptyState
          title="This comparison's results were cleared"
          actions={
            <Button variant="primary" onClick={() => setConfirming(true)}>
              Delete comparison
            </Button>
          }
        >
          Its scores were removed from this profile. Delete it, or set up a new comparison.
        </EmptyState>
      ) : (
        <>
          <Tabs
            label="Comparison"
            idBase={tabsId}
            activation="manual"
            value={tab}
            onChange={onTab}
            className="px-0"
            items={COMPARISON_TABS.map((t) =>
              t === 'cases'
                ? {
                    id: t,
                    label: (
                      <>
                        {COMPARISON_TAB_TITLES[t]} <span className="text-muted">{casesFound}</span>
                      </>
                    ),
                    ariaLabel: `${COMPARISON_TAB_TITLES[t]}, ${count(casesFound, 'case')}`,
                  }
                : { id: t, label: COMPARISON_TAB_TITLES[t] }
            )}
          />
          {COMPARISON_TABS.map((t) => (
            <div key={t} {...tabPanelProps(tabsId, t, t === tab)} className="space-y-4">
              {t === tab &&
                (t === 'summary' ? (
                  <SummaryTab paired={paired} counted={counted} onTab={onTab} />
                ) : t === 'cases' ? (
                  <CasesTab paired={paired} />
                ) : t === 'statistics' ? (
                  views.statistics(paired, counted, boundAll, c)
                ) : t === 'subgroups' ? (
                  <SubgroupsTab paired={paired} more={views.subgroups(boundRecords)} />
                ) : (
                  <>
                    <h2 className={H2}>Report</h2>
                    {profileId && (
                      <FreezePanel
                        comparison={c}
                        all={boundAll}
                        counted={boundRecords}
                        settings={paired.settings}
                        inputs={c.frozen ? inputsNow : null}
                        profileId={profileId}
                        entries={entries}
                      />
                    )}
                    {views.report(boundRecords, c)}
                  </>
                ))}
            </div>
          ))}
        </>
      )}
    </Shell>
  );
}

// ---------------------------------------------------------------- shared

/** The deciding measure, the models in rank order (best first) and every case by disagreement. */
function useDeciding(paired: PairedComparison) {
  const { records, metric, meta, lb, models } = paired;
  return useMemo(() => {
    const info = metricInfo(meta.key, meta.label, meta.higherIsBetter);
    const order = lb ? lb.rows.map((r) => r.id) : [...models];
    const rows = casesByDisagreement(metricMapsByModel(records, metric), order);
    return { info, order, names: displayNames(order), rows };
  }, [records, metric, meta, lb, models]);
}

function MeasureLabel({ info }: { info: MetricInfo }) {
  const key = info.key as CompareMetric;
  return isBuiltinMetric(key) ? <Term id={key} variant="short" /> : <>{info.plain}</>;
}

function direction(info: MetricInfo): string {
  return directionText(info.higherIsBetter ? 'higher' : 'lower');
}

/** Decimals for a per-case value, mean or difference: 3 for a score from 0 to 1 (Dice 0.871), as a difference elsewhere (HD95 7.4). */
function decimalsOf(info: MetricInfo): number {
  return info.range ? Math.max(3, info.decimals) : info.decimals;
}

function shownValue(v: number | undefined, info: MetricInfo): string {
  return v === undefined || !Number.isFinite(v) ? '—' : v.toFixed(decimalsOf(info));
}

// Stand-alone links: at least 24 px to hit (WCAG 2.5.8), with no change to how they look (#270).
const LINK = 'inline-flex min-h-6 items-center text-accent underline-offset-2 hover:underline';
/** A link inside a sentence: 24 px to click, while the line keeps its own height. */
const INLINE_LINK = '-my-1 inline-block rounded-sm py-1 text-accent underline-offset-2 hover:underline';
const H2 = 'text-title font-semibold text-fg';

// ---------------------------------------------------------------- Summary

function SummaryTab({
  paired,
  counted,
  onTab,
}: {
  paired: PairedComparison;
  /** What was left out, and which files' shared case ids are kept apart (said under the verdict). */
  counted: CountedResults;
  onTab(tab: ComparisonTab): void;
}) {
  const answer = useComparisonAnswer(paired, true);
  const { info, names, rows } = useDeciding(paired);
  const { models, lb, mode, meta, margin } = paired;
  const ranked = useMemo(() => (models.length >= 3 ? ranking(lb, mode, meta, margin) : null), [models.length, lb, mode, meta, margin]);
  const options = summarizeOptions(
    pairedOptions({
      metric: paired.metric,
      metricLabel: meta.label,
      defaultMetric: defaultCompareMetric(paired.records, { perCase: true }),
      mode,
      baseline: paired.base,
      adjust: paired.adjust,
      alpha: paired.alpha,
      margin,
    })
  );
  const worst = topDisagreements(rows);
  const headingId = useId();
  const noValue = useMemo(() => noValueCasesNote(paired.records), [paired.records]);

  return (
    <>
      {answer ? (
        <div className="space-y-2">
          <ComparisonAnswer answer={answer} />
          <p className="text-body text-fg" data-testid="verdict-meaning">
            {CHIP_MEANING[answer.verdict.chip]}
          </p>
          {counted.setAside > 0 && <InlineMessage>{setAsideText(counted.setAside, counted.fromOtherFile)}</InlineMessage>}
          {counted.splitFiles.length > 0 && <InlineMessage>{splitText(counted.splitFiles)}</InlineMessage>}
        </div>
      ) : (
        <EmptyState compact title="No verdict for these results">
          {paired.error ??
            'A verdict needs two models scored on the same cases with a measure per case. Statistics shows every test that can run.'}
        </EmptyState>
      )}
      <LabelListNote records={paired.records} />
      {noValue && (
        <InlineMessage tone="warning" role="note">
          {noValue}
        </InlineMessage>
      )}
      <p className="text-body-sm text-muted">
        Analysis: {options.summary}
        {options.isDefault ? ', the defaults.' : `; changed: ${options.changed.join(', ')}.`}{' '}
        <button type="button" className={INLINE_LINK} onClick={() => onTab('statistics')}>
          Change in Statistics
        </button>
      </p>

      {ranked && (
        <section aria-labelledby={`${headingId}-rank`} className="space-y-2">
          <h2 id={`${headingId}-rank`} className={H2}>
            Ranking
          </h2>
          <Table aria-label="Ranking">
            <THead>
              <tr>
                <Th numeric>Rank</Th>
                <Th>Model</Th>
                <Th numeric aria-sort={info.higherIsBetter ? 'descending' : 'ascending'} className="whitespace-normal">
                  {ranked.unit === 'patient' ? 'Mean of patient averages, ' : 'Mean '}
                  <MeasureLabel info={info} />
                  <span className="block font-normal text-muted">
                    {ranked.shared === null
                      ? direction(info)
                      : `On the ${ranked.shared} shared cases${ranked.patients !== null ? ` (${ranked.patients} patients)` : ''} · ${direction(info).toLowerCase()}`}
                  </span>
                </Th>
                <Th numeric>Cases</Th>
                <Th>Against #1</Th>
              </tr>
            </THead>
            <tbody>
              {ranked.rows.map((r) => (
                <Tr key={r.id}>
                  <Td numeric>{r.rank ?? <span title="Not ranked: too few cases or patients, or values missing, to place against #1.">—</span>}</Td>
                  <Td className="font-medium" title={r.id}>
                    {names(r.id)}
                  </Td>
                  <Td numeric>{shownValue(r.mean, info)}</Td>
                  <Td numeric>{r.n}</Td>
                  <Td>
                    <RankVerdictChip chip={r.chip} />
                  </Td>
                </Tr>
              ))}
            </tbody>
          </Table>
          {(ranked.contradicted || ranked.rows.some((r) => r.rank === null)) && (
            <p className="text-body-sm text-muted" data-testid="ranking-note">
              {ranked.contradicted &&
                `${names(ranked.rows.find((r) => r.chip === 'better')!.id)} is clearly better than #1 on the cases the two share, so no model is called best. `}
              {ranked.rows.some((r) => r.rank === null) &&
                'Not ranked (—): too few cases or patients, or too many values missing, to place against #1.'}
            </p>
          )}
        </section>
      )}

      {worst.length > 0 && (
        <section aria-labelledby={`${headingId}-disagree`} className="space-y-2">
          <h2 id={`${headingId}-disagree`} className={H2}>
            Where they disagree most
          </h2>
          <CaseTable rows={worst} paired={paired} label="Cases where the models disagree most" viewer />
        </section>
      )}

      <section aria-labelledby={`${headingId}-next`} className="space-y-1.5">
        <h2 id={`${headingId}-next`} className={H2}>
          Next steps
        </h2>
        <ul className="space-y-1 text-body">
          {nextSteps(answer?.verdict.chip ?? null).map(({ label, target }) => (
            <li key={label} className="flex items-center gap-1.5">
              <ChevronRight aria-hidden="true" className="h-3.5 w-3.5 text-subtle" />
              {'tab' in target ? (
                <button type="button" className={LINK} onClick={() => onTab(target.tab)}>
                  {label}
                </button>
              ) : (
                <a className={LINK} href={target.href}>
                  {label}
                </a>
              )}
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}

/** Cases with each model's value on the deciding measure and the gap between them. */
function CaseTable({
  rows,
  paired,
  label,
  viewer,
  selected,
  onSelect,
}: {
  rows: readonly CaseRow[];
  paired: PairedComparison;
  label: string;
  /** Each row links to the viewer (Summary). */
  viewer?: boolean;
  selected?: string | null;
  /** Each case selects its row (Cases). */
  onSelect?(caseId: string): void;
}) {
  const { info, order, names } = useDeciding(paired);
  const two = order.length === 2;
  return (
    <Table aria-label={label}>
      <THead>
        <tr>
          <Th>Case</Th>
          {order.map((id) => (
            // Whole names, wrapping only between words (#270).
            <Th key={id} numeric className="max-w-[18ch] whitespace-normal" title={id}>
              <ModelName name={names(id)} />
              <span className="block font-normal text-muted">
                <MeasureLabel info={info} />
              </span>
            </Th>
          ))}
          {/* A short header, so the table fits beside Details at 1024 px; the pair is in the title and the text above. */}
          <Th numeric title={two ? `${names(order[0]!)} − ${names(order[1]!)}` : undefined}>
            {two ? 'Difference' : 'Gap'}
            {two ? (
              <span className="sr-only"> ({`${names(order[0]!)} − ${names(order[1]!)}`})</span>
            ) : (
              <span className="block font-normal text-muted">Largest − smallest</span>
            )}
          </Th>
          {viewer && (
            <Th>
              <span className="sr-only">Viewer</span>
            </Th>
          )}
        </tr>
      </THead>
      <tbody>
        {rows.map((r) => {
          const diff = two ? (r.values[0] ?? NaN) - (r.values[1] ?? NaN) : r.gap;
          const isSelected = selected === r.caseId;
          return (
            <Tr key={r.caseId} aria-current={isSelected || undefined} className={cn(isSelected && 'bg-accent-soft')}>
              {/* The cell truncates, so the case link's focus ring is drawn inside it. */}
              <Td className="max-w-[18ch] truncate font-medium" title={r.caseId}>
                {onSelect ? (
                  <button type="button" data-case={r.caseId} className={cn(LINK, '-mx-1 max-w-full rounded-sm px-1 text-left focus-visible:-outline-offset-2')} onClick={() => onSelect(r.caseId)}>
                    <span className="truncate">{r.caseId}</span>
                  </button>
                ) : (
                  r.caseId
                )}
              </Td>
              {r.values.map((v, i) => (
                <Td key={order[i]} numeric>
                  {shownValue(v, info)}
                </Td>
              ))}
              <Td numeric>
                {!Number.isFinite(diff)
                  ? '—'
                  : `${two && diff > 0 ? '+' : ''}${diff < 0 ? '−' : ''}${Math.abs(diff).toFixed(decimalsOf(info))}`}
              </Td>
              {viewer && (
                <Td>
                  <OpenCase records={paired.records} caseId={r.caseId} />
                </Td>
              )}
            </Tr>
          );
        })}
      </tbody>
    </Table>
  );
}

// ---------------------------------------------------------------- Cases

function CasesTab({ paired }: { paired: PairedComparison }) {
  const { info, rows, order, names } = useDeciding(paired);
  const titleId = useId();
  const [selected, setSelected] = useState<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  // Closing Details returns focus to the case's button in the table.
  const close = () => {
    const id = selected;
    setSelected(null);
    requestAnimationFrame(() =>
      [...(list.current?.querySelectorAll<HTMLButtonElement>('button[data-case]') ?? [])].find((b) => b.dataset.case === id)?.focus()
    );
  };
  const at = selected === null ? -1 : rows.findIndex((r) => r.caseId === selected);
  const step = (by: number) => {
    const next = at < 0 ? (by > 0 ? 0 : rows.length - 1) : Math.min(rows.length - 1, Math.max(0, at + by));
    setSelected(rows[next]?.caseId ?? null);
  };

  return (
    <div className="flex items-start gap-4">
      <div
        ref={list}
        className="min-w-0 flex-1 space-y-2"
        onKeyDown={(e) => {
          if (e.key === 'Escape' && selected !== null) close();
        }}
      >
        <h2 id={titleId} className={H2}>
          Cases
        </h2>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-body text-muted">
            Each model's <MeasureLabel info={info} /> per case ({direction(info).toLowerCase()}), where they disagree most first.
            {order.length === 2 && ` Difference is ${names(order[0]!)} − ${names(order[1]!)}.`}
          </p>
          <div className="flex items-center gap-1" role="group" aria-label="Step through the cases">
            <Button size="xs" variant="ghost" onClick={() => step(-1)} disabled={at === 0}>
              <ChevronLeft /> Previous
            </Button>
            <span className="min-w-[9ch] text-center text-body-sm tabular-nums text-muted" aria-live="polite">
              {at < 0 ? count(rows.length, 'case') : `${at + 1} of ${rows.length}`}
            </span>
            <Button size="xs" variant="ghost" onClick={() => step(1)} disabled={at === rows.length - 1}>
              Next <ChevronRight />
            </Button>
          </div>
        </div>
        <CaseTable rows={rows} paired={paired} label="Cases" selected={selected} onSelect={setSelected} />
      </div>
      {selected !== null && <CaseDetails caseId={selected} paired={paired} onClose={close} />}
    </div>
  );
}

/** The selected case (spec §7.2): what it is, each headline measure per model, and the viewer. */
function CaseDetails({ caseId, paired, onClose }: { caseId: string; paired: PairedComparison; onClose(): void }) {
  const { order, names } = useDeciding(paired);
  const { records, metricOptions, metric } = paired;
  const measures = useMemo(
    () =>
      headlineMetrics(metricOptions, metric).map((m) => ({
        info: metricInfo(m.key, m.label, m.higherIsBetter),
        maps: metricMapsByModel(records, m.key),
      })),
    [records, metricOptions, metric]
  );
  // The case key, as the table keys it: "case001 · siteA.csv" when files share case ids.
  const ref = useMemo(() => {
    const keyOf = casePairing(records);
    return records.find((r) => keyOf(r, r.case.caseId) === caseId)?.case;
  }, [records, caseId]);
  const panel = useRef<HTMLElement>(null);
  // Focus moves into Details when it opens (not on Previous and Next, which keep it).
  useEffect(() => panel.current?.focus(), []);
  const facts: [ReactNode, ReactNode][] = [['Case', <span title={caseId}>{caseId}</span>]];
  if (ref?.imageName && ref.imageName !== caseId) facts.push(['Image', <span title={ref.imageName}>{ref.imageName}</span>]);
  if (ref?.referenceName) facts.push(['Reference', <span title={ref.referenceName}>{ref.referenceName}</span>]);
  if (ref?.patientId) facts.push(['Patient', ref.patientId]);

  return (
    <aside
      ref={panel}
      tabIndex={-1}
      aria-label="Details"
      className="sticky top-0 flex w-80 shrink-0 flex-col rounded-sm border border-line bg-panel outline-none focus-visible:ring-2 focus-visible:ring-accent"
      onKeyDown={(e) => {
        if (e.key === 'Escape') onClose();
      }}
    >
      <PanelHeader
        title="Details"
        actions={
          <Button size="icon-sm" variant="ghost" aria-label="Close details" title="Close details" onClick={onClose}>
            <X />
          </Button>
        }
      />
      <CollapsibleSection title="Case" defaultOpen>
        <KeyValue rows={facts} />
      </CollapsibleSection>
      {order.map((id) => (
        <CollapsibleSection key={id} title={names(id)} defaultOpen>
          <KeyValue
            rows={measures.map(({ info, maps }): [ReactNode, ReactNode] => [
              <MeasureLabel key={info.key} info={info} />,
              shownValue(maps.get(id)?.get(caseId), info),
            ])}
          />
        </CollapsibleSection>
      ))}
      <div className="space-y-0.5 p-3">
        <OpenCase records={records} caseId={caseId} variant="details" />
      </div>
    </aside>
  );
}
