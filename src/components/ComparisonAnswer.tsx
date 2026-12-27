/**
 * Level 0 of a model comparison (UX spec §5): the verdict chip, one sentence,
 * the headline measures and one action, above the detailed statistics. The
 * answer comes from useComparisonAnswer, which reads the same paired comparison
 * the details below compute. Wording: src/lib/benchmark/verdict.ts.
 */

import { Fragment, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import { meanWord, type Answer } from '../lib/benchmark/answer';
import { ciLabel, decimalsFor, signed, type MetricVerdict } from '../lib/benchmark/verdict';
import { isBuiltinMetric, type CompareMetric } from '../lib/eval/compare-records';
import { directionText } from '../lib/ui/glossary';
import { count } from '../lib/ui/format';
import { cn } from '../lib/ui/cn';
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
    // Empty while the page is away: clear the region, and returning to the same sentence is not a change.
    if (text === '') {
      setAnnounced('');
      return;
    }
    if (previous.current === text) return;
    previous.current = text;
    setAnnounced(text);
  }, [text]);
  return announced;
}

/** A model name that wraps only at its spaces: "UNet-baseline" never breaks after the hyphen. */
export function ModelName({ name }: { name: string }) {
  const words = name.split(' ');
  return (
    <bdi data-model-name="">
      {words.map((w, i) => (
        // The space sits between the pieces, where the line may break.
        <Fragment key={i}>
          {i > 0 && ' '}
          <span className="whitespace-nowrap">{w}</span>
        </Fragment>
      ))}
    </bdi>
  );
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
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
  const ok = e.units >= 2 && [e.meanDiff, e.ciLow, e.ciHigh].every(Number.isFinite);
  const excludesZero = e.ciLow > 0 || e.ciHigh < 0;
  const d = ok ? decimalsFor(e.metric.decimals, e.ciLow, e.ciHigh, excludesZero) : e.metric.decimals;
  const unit = e.metric.unit ? ` ${e.metric.unit}` : '';
  // A simultaneous interval over the family: "95% CI …", then "adjusted for 3 comparisons".
  const adjusted = e.simultaneous && e.family > 1;
  const eq = v.role === 'primary' && e.equivalence && !e.equivalence.beyondRange ? e.equivalence : undefined;
  const winner = v.chip === 'clear' || (v.chip === 'equivalent' && v.betterId !== undefined) ? v.betterId : undefined;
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
    <Tr className={v.role === 'context' ? 'text-muted' : undefined}>
      <Td className="min-w-[9rem] py-1.5 [&_button]:text-left">
        <MeasureName v={v} />
      </Td>
      <Td numeric>{mean(e.meanA, winner === e.aId)}</Td>
      <Td numeric>{mean(e.meanB, winner === e.bId)}</Td>
      <Td numeric className="py-1.5">
        {ok ? (
          <>
            <div>
              {signed(e.meanDiff, d)}
              {unit}
            </div>
            <div className="text-caption text-muted">
              {adjusted ? ciLabel(1 - (1 - e.ciLevel) * e.family) : ciLabel(e.ciLevel, e.simultaneous)} {signed(e.ciLow, d)} to{' '}
              {signed(e.ciHigh, d)}
            </div>
            {/* On its own line, so the Measure column keeps its width at 1024 px. */}
            {adjusted && (
              <div className="text-caption text-muted">{`adjusted for ${e.family} comparisons`}</div>
            )}
            {eq && Number.isFinite(eq.ciLow) && (
              <div className="text-caption text-muted">
                {ciLabel(eq.ciLevel)} {signed(eq.ciLow, d)} to {signed(eq.ciHigh, d)} (margin ±{eq.margin})
              </div>
            )}
          </>
        ) : (
          '—'
        )}
      </Td>
      <Td className="py-1.5">
        <VerdictChip chip={v.chip} muted={v.role === 'context'} />
        <div className="text-caption text-muted">{v.role === 'primary' ? 'Decides the verdict' : 'Context'}</div>
      </Td>
    </Tr>
  );
}

/** "How we decided" (or "Why no verdict"): one line, the rest behind a Details button. */
function HowWeDecided({
  label,
  line,
  caveats,
  notes,
}: {
  label: string;
  line: string;
  caveats: readonly string[];
  notes: readonly string[];
}) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  return (
    <div className="text-body-sm text-muted">
      <p>
        <span className="text-fg">{label}:</span> {line}
      </p>
      {caveats.map((c) => (
        <p key={c} className="text-fg" data-testid="verdict-caveat">
          {c}
        </p>
      ))}
      {notes.length > 0 && (
        <>
          <button
            type="button"
            aria-expanded={open}
            aria-controls={listId}
            onClick={() => setOpen(!open)}
            className="mt-0.5 inline-flex min-h-6 items-center gap-1 rounded-sm text-body-sm text-accent hover:underline"
          >
            <ChevronRight aria-hidden="true" className={cn('h-3.5 w-3.5 transition-transform', open && 'rotate-90')} />
            Details
          </button>
          <ul id={listId} hidden={!open} className="ml-5 mt-0.5 list-disc space-y-0.5">
            {notes.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

/**
 * The answer block. Renders nothing without an answer (fewer than two models
 * sharing a per-case metric; the details below explain why). `action` is the
 * page's one primary action.
 */
export function ComparisonAnswer({ answer, action }: { answer: Answer | null; action?: ReactNode }) {
  const sentence = answer?.verdict.sentence ?? '';
  const announced = useChangeAnnouncement(sentence);
  if (!answer) return null;
  const { verdict, names } = answer;
  const primary = verdict.perMetric[0]!.evidence;
  const who =
    answer.context ??
    `${names.a} vs ${names.b} · ${
      primary.unit === 'patient'
        ? `${count(primary.units, 'patient')}, ${count(primary.n, 'case')}`
        : count(primary.n, 'paired case')
    }`;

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
            <span className="text-body-sm text-muted">{who}</span>
          </div>
          <h2 className="text-title font-semibold text-fg" data-testid="verdict-sentence">
            {sentence}
          </h2>
          <HowWeDecided label={verdict.detailLabel} line={verdict.detail} caveats={verdict.caveats} notes={verdict.notes} />
        </div>
        {action && <div className="flex shrink-0 items-center gap-1">{action}</div>}
      </div>
      <div className="px-3 pb-3">
        <Table aria-label="Headline measures">
          <THead>
            <tr>
              <Th>Measure</Th>
              {/* Whole names, wrapping only between words: never cut, never split at a hyphen (#270). */}
              <Th numeric className="max-w-[18ch] whitespace-normal" title={answer.pair.a}>
                <ModelName name={names.a} />
                <span className="block font-normal text-muted">{capitalize(meanWord(answer))}</span>
              </Th>
              <Th numeric className="max-w-[18ch] whitespace-normal" title={answer.pair.b}>
                <ModelName name={names.b} />
                <span className="block font-normal text-muted">{capitalize(meanWord(answer))}</span>
              </Th>
              {/* The pair on its own line, so the Verdict column fits at 1024 px. */}
              <Th numeric data-testid="difference-header">
                Difference{' '}
                <span className={cn('block font-normal', names.a.length + names.b.length <= 28 ? 'whitespace-nowrap' : 'whitespace-normal')}>
                  (<ModelName name={names.a} /> − <ModelName name={names.b} />)
                </span>
              </Th>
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
