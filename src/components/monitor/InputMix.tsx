/**
 * Monitor › Inputs, scanner and protocol mix (UX spec PR 16): the verdict
 * first, then one table per DICOM field (value, share in the reference
 * period, share since, change) with the test behind it under "How we
 * decided", and a chart of the main values per period with the reference
 * period shaded. Fields with nothing to report fold under "N fields
 * unchanged". The display range changes the charts only; the data comes
 * from `inputsView` (lib/monitor/input-verdict.ts).
 */

import { useId } from 'react';
import { periodKey } from '../../lib/monitor/concordance';
import { DRIFT_DEFAULTS, type DriftParameters, type FieldShares } from '../../lib/monitor/drift';
import { INPUT_RANGES, longDate, splitFields, type FieldMix, type InputRange, type InputsView, type Verdict } from '../../lib/monitor/input-verdict';
import { count, formatP } from '../../lib/ui/format';
import { cn } from '../../lib/ui/cn';
import { LineChart, type SeriesColor } from '../plots/Plots';
import { StatusDot, Tag, type Status } from '../ui/Tag';
import { Term } from '../ui/Term';

const TONE: Record<Verdict['tone'], Status> = { changed: 'danger', watch: 'warning', none: 'success', 'too-few': 'neutral' };

/** The verdict sentence that opens a check. */
export function VerdictLine({ verdict, testId }: { verdict: Verdict; testId?: string }) {
  return (
    <p data-testid={testId} className="flex items-start gap-2 text-body font-medium text-fg">
      <StatusDot status={TONE[verdict.tone]} className="mt-1.5" />
      <span>{verdict.text}.</span>
    </p>
  );
}

/** 30 days · 90 days · All: which exams the charts show. */
export function RangeControl({ value, onChange }: { value: InputRange; onChange(r: InputRange): void }) {
  return (
    <div role="group" aria-label="Charts show" className="inline-flex rounded-sm border border-line-control">
      {INPUT_RANGES.map((r) => (
        <button
          key={r.id}
          type="button"
          aria-pressed={value === r.id}
          onClick={() => onChange(r.id)}
          className={cn(
            'h-7 px-2.5 text-body-sm first:rounded-l-sm last:rounded-r-sm',
            value === r.id
              ? 'bg-accent-fill text-accent-contrast forced-colors:border-2 forced-colors:border-[color:Highlight]'
              : 'text-muted hover:text-fg',
          )}
        >
          {r.label}
        </button>
      ))}
    </div>
  );
}

const pct = (v: number) => `${(100 * v).toFixed(v > 0 && v < 0.01 ? 1 : 0)}%`;
const points = (v: number) => {
  const n = Math.abs(100 * v).toFixed(0);
  return `${v > 0 && n !== '0' ? '+' : v < 0 && n !== '0' ? '−' : ''}${n} ${n === '1' ? 'point' : 'points'}`;
};

const STATUS_TEXT: Record<FieldMix['status'], string> = {
  alarm: 'Changed',
  warning: 'Small change',
  none: 'No clear change',
  'too-few': 'Too few exams',
};

const STATUS_DOT: Record<FieldMix['status'], Status> = { alarm: 'danger', warning: 'warning', none: 'success', 'too-few': 'neutral' };

/** "1 Jan to 22 Feb 2024" */
function span(from: string, to: string): string {
  const a = longDate(from).split(' ');
  const b = longDate(to).split(' ');
  const short = (p: string[]) => `${p[0]} ${p[1]!.slice(0, 3)}`;
  return a[2] === b[2] ? `${short(a)} to ${short(b)} ${b[2]}` : `${short(a)} ${a[2]} to ${short(b)} ${b[2]}`;
}

/** The statistic behind a field, with every name explained. */
function HowWeDecided({ mix, params }: { mix: FieldMix; params: DriftParameters }) {
  const t = mix.test;
  return (
    <details className="text-caption text-muted">
      <summary className="cursor-pointer">How we decided</summary>
      <ul className="mt-1 space-y-0.5 pl-3">
        <li>
          Compared {count(mix.nReference, 'exam')} in the reference period with {count(mix.nSince, 'exam')} since.
        </li>
        {t && (
          <li>
            {t.kind === 'ks' ? <Term id="ks" /> : <Term id="chi-square" />}: {t.kind === 'ks' ? `D ${t.statistic.toFixed(3)}` : `${t.statistic.toFixed(2)}, df ${t.df}`}, p {formatP(t.p)}; after{' '}
            <Term id="holm" /> p {formatP(t.pAdjusted)}. A change when below {params.alpha}.
          </li>
        )}
        {Number.isFinite(mix.psi) && (
          <li>
            <Term id="psi" />: {mix.psi.toFixed(2)}. A change at {params.psiAlarm} or more, a small change at {params.psiWarning}.
          </li>
        )}
        {mix.rows.some((r) => r.isNew) && <li>A new value is a change when seen on {params.minNewCategory} exams or more.</li>}
        {t?.kind === 'ks' && <li>A number: compared by its spread, not checked for new values.</li>}
        {mix.sparse && <li>Some values are too rare to test reliably, so this field can only show a small change.</li>}
      </ul>
    </details>
  );
}

const COLORS: SeriesColor[] = [1, 2, 3, 4, 5, 6];

function MixChart({ shares, label, periodWord }: { shares: FieldShares; label: string; periodWord: string }) {
  const { periods, values, reference } = shares;
  if (periods.length < 2) {
    return <p className="text-caption text-subtle">Too few periods in this range to draw a chart.</p>;
  }
  const last = periods.length - 1;
  const keys = periods.map((p) => p.key);
  // The reference period as period indices, when it overlaps the range shown.
  const firstRef = reference ? keys.findIndex((k) => k >= periodOf(reference.from, keys)) : -1;
  const lastRef = reference ? keys.reduce((acc, k, i) => (k <= periodOf(reference.to, keys) ? i : acc), -1) : -1;
  const band = reference && firstRef >= 0 && lastRef >= firstRef ? { from: firstRef - 0.5, to: lastRef + 0.5, label: 'Reference period' } : undefined;
  const step = Math.max(1, Math.ceil(periods.length / 8));
  return (
    <figure className="space-y-1">
      <figcaption className="text-caption text-muted">
        <span className="font-medium text-fg">Share of exams by {label.toLowerCase()}</span>
        <span className="block" data-testid="chart-reference">
          {reference
            ? `Reference: ${span(reference.from, reference.to)}, ${count(reference.n, 'exam')}${band ? ' (shaded)' : ', before the range shown'}.`
            : 'No reference period yet.'}
        </span>
      </figcaption>
      <LineChart
        width={480}
        height={220}
        xLabel={periodWord}
        yLabel="Share of exams"
        xDomain={[0, last]}
        xTicks={keys.map((_, i) => i).filter((i) => i % step === 0)}
        xTickLabel={(v) => (Number.isInteger(v) ? (keys[v] ?? '') : '')}
        band={band}
        legend
        series={values.map((v, j) => ({
          label: v,
          color: v === 'Other values' ? 'ref' : COLORS[j % COLORS.length]!,
          dash: v === 'Other values',
          points: periods.flatMap((p, i) => (p.n > 0 ? [{ x: i, y: p.shares[j]! }] : [])),
        }))}
      />
      <details className="text-caption text-muted" data-testid="chart-values">
        <summary className="cursor-pointer">Values by period</summary>
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left">
            <thead>
              <tr>
                <th className="py-0.5 pr-2 font-medium">Period</th>
                <th className="py-0.5 pr-2 text-right font-medium">Exams</th>
                {values.map((v) => (
                  <th key={v} className="py-0.5 pr-2 text-right font-medium">
                    {v}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {periods.map((p) => (
                <tr key={p.key} className="border-t border-line">
                  <td className="py-0.5 pr-2">{p.key}</td>
                  <td className="py-0.5 pr-2 text-right tabular-nums">{p.n}</td>
                  {p.shares.map((v, j) => (
                    <td key={values[j]} className="py-0.5 pr-2 text-right tabular-nums">
                      {pct(v)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </figure>
  );
}

/** The period key of a date, in the keys' own unit (YYYY-MM or YYYY-Www). */
function periodOf(iso: string, keys: string[]): string {
  return periodKey(iso, keys[0]?.includes('-W') ? 'week' : 'month');
}

function FieldBlock({ mix, shares, params, periodWord }: { mix: FieldMix; shares: FieldShares | undefined; params: DriftParameters; periodWord: string }) {
  const id = useId();
  return (
    <section aria-labelledby={id} data-testid="input-field" className="space-y-2 border-t border-line pt-2 first:border-t-0 first:pt-0">
      <div className="flex flex-wrap items-center gap-2">
        <h3 id={id} className="font-medium text-fg">
          {mix.label}
        </h3>
        <StatusDot status={STATUS_DOT[mix.status]}>{STATUS_TEXT[mix.status]}</StatusDot>
      </div>
      {/* Side by side only when the chart can keep its natural size (its ticks stay legible). */}
      <div className="grid gap-3 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div className="min-w-0 space-y-1">
          <table data-testid="share-table" className="w-full border-collapse text-left text-caption">
            <thead>
              <tr className="text-muted">
                <th className="py-1 pr-2 font-medium">Value</th>
                <th className="py-1 pr-2 text-right font-medium">Reference period</th>
                <th className="py-1 pr-2 text-right font-medium">Since</th>
                <th className="py-1 text-right font-medium">Change</th>
              </tr>
            </thead>
            <tbody>
              {mix.rows.map((r) => (
                <tr key={r.value} className="border-t border-line">
                  <td className="break-words py-0.5 pr-2 text-fg">
                    {r.value} {r.isNew && <Tag className="ml-1">New</Tag>}
                  </td>
                  <td className="py-0.5 pr-2 text-right tabular-nums">{pct(r.reference)}</td>
                  <td className="py-0.5 pr-2 text-right tabular-nums">{pct(r.since)}</td>
                  <td className={cn('py-0.5 text-right tabular-nums', Math.abs(r.change) >= 0.1 ? 'text-fg' : 'text-muted')}>{points(r.change)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <HowWeDecided mix={mix} params={params} />
        </div>
        {shares && <MixChart shares={shares} label={mix.label} periodWord={periodWord} />}
      </div>
    </section>
  );
}

export function InputMix({ view, params, periodWord }: { view: InputsView; params: DriftParameters | null; periodWord: string }) {
  const p = params ?? { ...DRIFT_DEFAULTS };
  const shareOf = (f: FieldMix) => view.shares.find((s) => s.field === f.field);
  const { changed: loud, unchanged: quiet, untested } = splitFields(view.fields);
  return (
    <div className="space-y-3" data-testid="input-mix">
      {loud.map((f) => (
        <FieldBlock key={f.field} mix={f} shares={shareOf(f)} params={p} periodWord={periodWord} />
      ))}
      {untested.length > 0 && (
        <details data-testid="input-fields-untested">
          <summary className="cursor-pointer text-muted">
            {untested.length === 1 ? '1 field not tested yet' : `${untested.length} fields not tested yet`} (too few exams):{' '}
            {untested.map((f) => f.label).join(', ')}
          </summary>
          <div className="space-y-3 pt-2">
            {untested.map((f) => (
              <FieldBlock key={f.field} mix={f} shares={shareOf(f)} params={p} periodWord={periodWord} />
            ))}
          </div>
        </details>
      )}
      {quiet.length > 0 && (
        <details data-testid="input-fields-unchanged">
          <summary className="cursor-pointer text-muted">
            {quiet.length === 1 ? '1 field unchanged' : `${quiet.length} fields unchanged`}: {quiet.map((f) => f.label).join(', ')}
          </summary>
          <div className="space-y-3 pt-2">
            {quiet.map((f) => (
              <FieldBlock key={f.field} mix={f} shares={shareOf(f)} params={p} periodWord={periodWord} />
            ))}
          </div>
        </details>
      )}
    </div>
  );
}
