/**
 * A saved Readers vs AI comparison (UX spec §12 "Reader studies", issue #98;
 * the Midjourney pattern of one value on a range): the AI's agreement with
 * the reference as a dot on the range of the readers' agreement with it, a
 * chip and one sentence; which reference each was scored against; each
 * reader's row ("Reader N" only) beside the AI's; and, folded, the
 * statistics: reader-pair agreement, the paired difference with its
 * interval, and Fleiss' kappa, Gwet's AC1 and Krippendorff's alpha between
 * the readers. A fixed line says it is not an MRMC analysis.
 *
 * Method, in plain words: a reader or the AI "agrees" on a case when its
 * read equals the reference read. With no reference column, the reference
 * for reader j is the other readers' majority (leave-one-out), and the AI is
 * scored against that same majority on the same cases; a tie leaves the
 * case out for both. The AI's dot is its mean agreement over those
 * majorities, and the difference is the mean over readers of the AI minus
 * reader j, with a BCa case bootstrap interval (lib/agreement/reader-band.ts).
 * With a reference column, everyone against it. Limits: these readers and
 * cases only, categories only, no reader variance model (that is MRMC, a
 * follow-up).
 */

import { useMemo } from 'react';
import { Download } from 'lucide-react';
import type { Comparison } from '../../lib/benchmark/comparisons';
import type { ReadersVsAi } from '../../lib/agreement/reader-band';
import { caseAgreement } from '../../lib/agreement/case-reads';
import { readsExportCsv, type ReadsTable } from '../../lib/benchmark/reads';
import { readersMeta, readersVerdict, READERS_CHIP_STATUS, READERS_MRMC_LINE, type ReadersVerdict } from '../../lib/benchmark/readers-verdict';
import { useBenchmarkStore } from '../../lib/state/benchmarkStore';
import { downloadText } from '../../lib/ui/download';
import { count } from '../../lib/ui/format';
import { Button } from '../ui/Button';
import { CollapsibleSection } from '../ui/Collapsible';
import { EmptyState } from '../ui/EmptyState';
import { KeyValue } from '../ui/Panel';
import { StatusDot } from '../ui/Tag';
import { Table, THead, Th, Td, Tr } from '../ui/Table';
import { Term } from '../ui/Term';
import type { TermId } from '../../lib/ui/glossary';
import { useReads } from './useReads';
import { useStatsJob, type StatsJobState } from '../useStatsJob';

const pct = (x: number) => (Number.isFinite(x) ? `${(x * 100).toFixed(1)}%` : '—');
const signedPts = (x: number) => `${x >= 0 ? '+' : '−'}${Math.abs(x * 100).toFixed(1)} points`;
const coef = (x: number) => (Number.isFinite(x) ? x.toFixed(2) : 'n/a');
const coefCi = (lo: number, hi: number) =>
  Number.isFinite(lo) && Number.isFinite(hi) ? ` (95% CI ${Math.max(-1, lo).toFixed(2)} to ${Math.min(1, hi).toFixed(2)})` : '';

// The fixed line, verbatim, with its term explained.
const MRMC_TERM = 'multi-reader multi-case (MRMC)';
const [MRMC_BEFORE, MRMC_AFTER] = READERS_MRMC_LINE.split(MRMC_TERM) as [string, string];

/** The readers' range as a band, each reader a tick, the AI a dot (0 to 100% agreement). */
function RangeDot({ r, v, aiName }: { r: ReadersVsAi; v: ReadersVerdict; aiName: string }) {
  const x = (p: number) => `${Math.min(100, Math.max(0, p * 100))}%`;
  const label = v.range
    ? `Readers agree with the reference ${pct(v.range.min)} to ${pct(v.range.max)}; ${aiName} ${pct(r.ai.agreement)}.`
    : `${aiName} ${pct(r.ai.agreement)}.`;
  return (
    <div className="space-y-1">
      <div role="img" aria-label={label} className="relative h-8" data-testid="readers-range">
        <div className="absolute inset-x-0 top-1/2 h-px bg-line forced-colors:bg-[CanvasText]" />
        {v.range && (
          <div
            className="absolute top-1/2 h-3 -translate-y-1/2 rounded-sm bg-accent/20 forced-colors:border forced-colors:border-[CanvasText]"
            style={{ left: x(v.range.min), width: `calc(${x(v.range.max)} - ${x(v.range.min)})`, minWidth: 2 }}
          />
        )}
        {r.readers
          .filter((s) => Number.isFinite(s.agreement))
          .map((s) => (
            <div key={s.reader} className="absolute top-1/2 h-4 w-px -translate-y-1/2 bg-muted" style={{ left: x(s.agreement) }} title={`${s.reader}: ${pct(s.agreement)}`} />
          ))}
        {Number.isFinite(r.ai.agreement) && (
          <div
            className="absolute top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-panel bg-accent-fill forced-colors:[background-color:Highlight] forced-colors:[forced-color-adjust:none]"
            style={{ left: x(r.ai.agreement) }}
            title={`${aiName}: ${pct(r.ai.agreement)}`}
          />
        )}
      </div>
      <div className="flex justify-between text-caption text-subtle" aria-hidden="true">
        <span>0%</span>
        <span>Agreement with the reference</span>
        <span>100%</span>
      </div>
    </div>
  );
}

/** The comparison as a stats job: it runs in the stats worker, off the page (issue #161). */
const readersJob = (reads: ReadsTable) =>
  ({ kind: 'readersVsAi', input: { readers: reads.readers, values: reads.values, ai: reads.ai.values, reference: reads.reference } }) as const;

/** While the comparison is worked out: what is happening, how far it is, and Cancel; after a cancel, start it again. */
function Working({ job }: { job: Exclude<StatsJobState<unknown>, { status: 'done' }> }) {
  return (
    <section aria-label="Summary" className="space-y-2 rounded-sm border border-line bg-panel p-4" data-testid="readers-working">
      {job.status === 'working' ? (
        <>
          <div className="flex flex-wrap items-center gap-3">
            <p className="text-body text-muted" role="status">
              Working out the interval…
            </p>
            <Button size="xs" variant="ghost" onClick={job.cancel}>
              Cancel
            </Button>
          </div>
          <progress className="h-1 w-full max-w-[320px] accent-accent" aria-label="Working out the interval" max={1} value={job.progress} />
        </>
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-body text-muted" role={job.status === 'error' ? 'alert' : 'status'}>
            {job.status === 'error' ? `The interval could not be worked out: ${job.message}` : 'The interval was not worked out.'}
          </p>
          <Button size="xs" variant="secondary" onClick={job.retry}>
            Work it out
          </Button>
        </div>
      )}
    </section>
  );
}

export function ReadersResultLoaded({ reads, name }: { reads: ReadsTable; name: string }) {
  const job = useStatsJob(reads, readersJob);
  const between = useMemo(
    () => caseAgreement({ readers: reads.readers, caseIds: reads.cases, values: reads.values }, 'categories'),
    [reads]
  );
  if (job.status !== 'done') return <Working job={job} />;
  const r = job.result;
  const v = readersVerdict(r);
  const stats = between.kind === 'categories' ? between : null;

  return (
    <div className="space-y-4">
      <section aria-label="Summary" className="space-y-3 rounded-sm border border-line bg-panel p-4">
        <div className="flex flex-wrap items-center gap-2 text-body-sm text-muted" data-testid="readers-meta">
          <span data-chip={v.chip}>
            <StatusDot status={READERS_CHIP_STATUS[v.chip]}>{v.label}</StatusDot>
          </span>
          {readersMeta(reads.readers.length, r.sharedCases, !!reads.example).map((part, i) => (
            <span key={part} className={i > 0 ? 'text-subtle' : undefined}>
              {' · '}
              {part}
            </span>
          ))}
        </div>
        <p className="text-title font-semibold text-fg" data-testid="readers-sentence">
          {v.sentence}
        </p>
        <RangeDot r={r} v={v} aiName={reads.ai.name} />
        <p className="text-body-sm text-muted" data-testid="readers-reference">
          {v.referenceTerm ? <TermIn text={v.reference} words={v.referenceTerm} id="leave-one-out" /> : v.reference} {v.point}
        </p>
        <p className="text-body-sm text-muted" data-testid="readers-mrmc">
          {MRMC_BEFORE}
          <Term id="mrmc">{MRMC_TERM}</Term>
          {MRMC_AFTER}
        </p>
      </section>

      <section aria-label="Each reader and the AI" className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-body font-semibold text-fg">Each reader and the AI</h2>
          <Button
            size="xs"
            variant="ghost"
            onClick={() => downloadText('tamias-readers-vs-ai.csv', readsExportCsv(reads, r), 'text/csv')}
          >
            <Download /> Export (CSV)
          </Button>
        </div>
        <Table aria-label="Agreement with the reference">
          <THead>
            <tr>
              <Th>Who</Th>
              <Th numeric>Agrees with the reference</Th>
              <Th numeric>{name} on the same cases</Th>
              <Th numeric>Cases</Th>
            </tr>
          </THead>
          <tbody>
            {r.readers.map((s) => (
              <Tr key={s.reader}>
                <Td>{s.reader}</Td>
                <Td numeric>{pct(s.agreement)}</Td>
                <Td numeric>{pct(s.ai)}</Td>
                <Td numeric>{s.cases}</Td>
              </Tr>
            ))}
            <Tr>
              <Td className="font-medium">{name}</Td>
              <Td numeric className="font-medium">
                {pct(r.ai.agreement)}
              </Td>
              <Td numeric className="text-subtle">
                Mean of the column
              </Td>
              <Td numeric>{r.ai.cases}</Td>
            </Tr>
          </tbody>
        </Table>
      </section>

      <div className="rounded-sm border border-line bg-panel">
        <CollapsibleSection title="Statistics" className="border-b-0" contentClassName="px-3 pb-3">
          <KeyValue
            className="max-w-[640px]"
            rows={[
              [
                'Reader pairs agree',
                r.pairs ? `${pct(r.pairs.min)} to ${pct(r.pairs.max)}, mean ${pct(r.pairs.mean)} (${count(r.pairs.pairs, 'pair')})` : '—',
              ],
              [
                r.reference === 'consensus' ? 'AI minus each reader, averaged' : 'AI minus readers, per case',
                r.difference
                  ? `${signedPts(r.difference.mean)}${
                      Number.isFinite(r.difference.low) ? ` (95% CI ${signedPts(r.difference.low)} to ${signedPts(r.difference.high)})` : ''
                    }, ${count(r.difference.n, 'case')}`
                  : '—',
              ],
              [<Term id="fleiss-kappa">Fleiss' kappa</Term>, stats ? `${coef(stats.fleiss.coefficient)}${coefCi(stats.fleiss.low, stats.fleiss.high)}` : '—'],
              [<Term id="gwet-ac1">Gwet's AC1</Term>, stats ? `${coef(stats.ac1.coefficient)}${coefCi(stats.ac1.low, stats.ac1.high)}` : '—'],
              [<Term id="krippendorff-alpha">Krippendorff's alpha</Term>, stats ? coef(stats.alpha.alpha) : '—'],
              [<Term id="icc">ICC</Term>, 'For measurements; these reads are categories'],
            ]}
          />
          <p className="pt-2 text-body-sm text-muted">
            Kappa, AC1 and alpha are between the readers only.{' '}
            {r.reference === 'consensus'
              ? 'The difference is, for each reader, the AI’s agreement minus theirs on the cases they share against the other readers’ majority, averaged over the readers. Its 95% interval (BCa) resamples the cases 2,000 times with a fixed seed.'
              : 'The difference is the AI right or wrong on a case minus the share of the readers with a read there who are right, with a t interval.'}
          </p>
        </CollapsibleSection>
      </div>
    </div>
  );
}

export function ReadersResult({ comparison: c }: { comparison: Comparison }) {
  const profileId = useBenchmarkStore((s) => s.currentProfileId);
  const list = useReads(profileId);
  const id = c.results.store === 'reads' ? c.results.readsId : null;
  const reads = list?.find((t) => t.id === id) ?? null;
  if (list === null) {
    return (
      <p className="text-body text-muted" role="status">
        Reading the reads…
      </p>
    );
  }
  if (!reads) {
    return <EmptyState title="This comparison's reads are no longer kept">Import the table again and set up a new comparison.</EmptyState>;
  }
  return <ReadersResultLoaded reads={reads} name={c.models[0]?.name ?? reads.ai.name} />;
}

/** `text` with a Term on `words`, so a long sentence wraps as text and only a short phrase is the Term. */
function TermIn({ text, words, id }: { text: string; words: string; id: TermId }) {
  const at = text.indexOf(words);
  if (at < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, at)}
      <Term id={id}>{words}</Term>
      {text.slice(at + words.length)}
    </>
  );
}
