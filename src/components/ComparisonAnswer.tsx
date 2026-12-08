/**
 * Level 0 of a model comparison (UX spec §5): the verdict chip, one sentence,
 * the headline measures and one action, above the detailed statistics. It
 * reads the paired comparison the details below compute (usePairedComparison)
 * and changes with its options. Wording: src/lib/benchmark/verdict.ts.
 */

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { PairedComparison } from './usePairedComparison';
import { comparisonAnswer } from '../lib/benchmark/answer';
import { ciLabel, decimalsFor, signed, type MetricVerdict } from '../lib/benchmark/verdict';
import { isBuiltinMetric, type CompareMetric } from '../lib/eval/compare-records';
import { directionText } from '../lib/ui/glossary';
import { count } from '../lib/ui/format';
import { Table, THead, Td, Th, Tr } from './ui/Table';
import { Term } from './ui/Term';
import { VerdictChip } from './ui/VerdictChip';

/** Element id of the answer, so loading an example can move focus to it. */
export const ANSWER_ANCHOR = 'comparison-answer';

/**
 * The text to announce: empty on first render, then `text` whenever it
 * changes, so a screen reader hears the sentence after the user changes an
 * option but not on page load.
 */
function useChangeAnnouncement(text: string): string {
  const [announced, setAnnounced] = useState('');
  const previous = useRef(text);
  useEffect(() => {
    if (previous.current === text) return;
    previous.current = text;
    setAnnounced(text);
  }, [text]);
  return announced;
}

function MeasureName({ v }: { v: MetricVerdict }) {
  const key = v.metric.key as CompareMetric;
  const name = isBuiltinMetric(key) ? <Term id={key} variant="short" /> : v.metric.plain;
  return (
    <>
      <div className="text-fg">{name}</div>
      <div className="text-caption text-muted">{directionText(v.metric.higherIsBetter ? 'higher' : 'lower')}</div>
    </>
  );
}

function MeasureRow({ v }: { v: MetricVerdict }) {
  const e = v.evidence;
  const ok = e.n >= 2 && [e.meanDiff, e.ciLow, e.ciHigh].every(Number.isFinite);
  const excludesZero = e.ciLow > 0 || e.ciHigh < 0;
  const d = ok ? decimalsFor(e.metric.decimals, e.ciLow, e.ciHigh, excludesZero) : e.metric.decimals;
  const unit = e.metric.unit ? ` ${e.metric.unit}` : '';
  const mean = (x: number, isBetter: boolean): ReactNode =>
    Number.isFinite(x) ? (
      <span className={isBetter ? 'font-semibold' : undefined}>
        {x.toFixed(d)}
        {isBetter && (
          <>
            <span aria-hidden="true" className="ml-1 inline-block h-1.5 w-1.5 rounded-full bg-success align-middle" />
            <span className="sr-only"> (better)</span>
          </>
        )}
      </span>
    ) : (
      '—'
    );
  return (
    <Tr>
      <Td className="py-1.5">
        <MeasureName v={v} />
      </Td>
      <Td numeric>{mean(e.meanA, v.chip === 'clear' && v.better === e.a)}</Td>
      <Td numeric>{mean(e.meanB, v.chip === 'clear' && v.better === e.b)}</Td>
      <Td numeric className="py-1.5">
        {ok ? (
          <>
            <div>
              {signed(e.meanDiff, d)}
              {unit}
            </div>
            <div className="text-caption text-muted">
              {ciLabel(e.ciLevel)} {signed(e.ciLow, d)} to {signed(e.ciHigh, d)}
            </div>
          </>
        ) : (
          '—'
        )}
      </Td>
      <Td>
        <VerdictChip chip={v.chip} />
      </Td>
    </Tr>
  );
}

/**
 * The answer block. Renders nothing until two models share a per-case metric
 * (the details below explain why). `action` is the page's one primary action.
 */
export function ComparisonAnswer({ paired, action }: { paired: PairedComparison; action?: ReactNode }) {
  const { records, lb, metric, metricOptions, models, mode, base, adjust, alpha, margin, clusterOf } = paired;
  const answer = useMemo(
    () =>
      lb
        ? comparisonAnswer({
            records,
            lb,
            metric,
            metricOptions,
            models,
            mode,
            baseline: base,
            adjust,
            alpha,
            margin,
            clusterOf,
          })
        : null,
    [records, lb, metric, metricOptions, models, mode, base, adjust, alpha, margin, clusterOf],
  );
  const sentence = answer?.verdict.sentence ?? '';
  const announced = useChangeAnnouncement(sentence);
  if (!answer) return null;
  const { verdict, names } = answer;
  const primary = verdict.perMetric[0]!.evidence;
  const context =
    answer.models > 2
      ? mode === 'vs-baseline'
        ? `Best-ranked of ${count(answer.models, 'model')} against the baseline; the ranking is below.`
        : `Top two of ${count(answer.models, 'model')}; the ranking is below.`
      : `${names.a} vs ${names.b} · ${count(primary.n, 'paired case')}`;

  return (
    <section
      id={ANSWER_ANCHOR}
      tabIndex={-1}
      aria-label="Answer"
      data-testid="comparison-answer"
      className="rounded-sm border border-line bg-panel outline-none"
    >
      <div className="flex flex-wrap items-start justify-between gap-3 p-3">
        <div className="min-w-0 max-w-[72ch] space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <VerdictChip chip={verdict.chip} />
            <span className="text-body-sm text-muted">{context}</span>
          </div>
          <h2 className="text-title font-semibold text-fg" data-testid="verdict-sentence">
            {sentence}
          </h2>
          <p className="text-body-sm text-muted">
            <span className="text-fg">How we decided:</span> {verdict.detail}
          </p>
        </div>
        {action && <div className="flex shrink-0 items-center gap-1">{action}</div>}
      </div>
      <div className="px-3 pb-3">
        <Table aria-label="Headline measures">
          <THead>
            <tr>
              <Th>Measure</Th>
              <Th numeric className="max-w-[16ch] truncate" title={answer.pair.a}>
                {names.a}
              </Th>
              <Th numeric className="max-w-[16ch] truncate" title={answer.pair.b}>
                {names.b}
              </Th>
              <Th numeric>Difference</Th>
              <Th>Verdict</Th>
            </tr>
          </THead>
          <tbody>
            {verdict.perMetric.map((v) => (
              <MeasureRow key={v.metric.key} v={v} />
            ))}
          </tbody>
        </Table>
      </div>
      <p role="status" aria-live="polite" className="sr-only">
        {announced}
      </p>
    </section>
  );
}
