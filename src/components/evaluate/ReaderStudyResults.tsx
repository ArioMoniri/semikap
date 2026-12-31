import { maxOf, minOf } from '../../lib/stats/extent';
import type { Interval } from '../../lib/stats/proportions';
import type { ReaderStudyDesign } from '../../lib/pathology/reader-study/design';
import type { ReaderStudyResults as Results } from '../../lib/pathology/reader-study/analysis';
import { Table, THead, Td, Th, Tr } from '../ui/Table';

const f = (v: number, d = 3) => (Number.isFinite(v) ? v.toFixed(d) : 'n/a');
const ci = (i: Pick<Interval, 'low' | 'high'>, d = 3) => (Number.isFinite(i.low) && Number.isFinite(i.high) ? `${f(i.low, d)} to ${f(i.high, d)}` : 'n/a');
const sec = (ms: number) => (Number.isFinite(ms) ? `${(ms / 1000).toFixed(1)} s` : 'n/a');
const signed = (v: number) => (Number.isFinite(v) ? `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(3)}` : 'n/a');

/** The results of a reader study: agreement, accuracy, aided against unaided, the AI, and time. */
export function ReaderStudyResults({ design, results }: { design: ReaderStudyDesign; results: Results }) {
  const numeric = design.question.kind === 'numeric';
  return (
    <div className="space-y-4" data-testid="reader-study-results">
      <section>
        <h3 className="mb-1.5 text-body font-medium">Agreement between the readers</h3>
        <Table aria-label="Agreement between the readers">
          <THead>
            <Tr>
              <Th>Session</Th>
              <Th>Readers who finished</Th>
              <Th numeric>Fleiss&apos; kappa (95% CI)</Th>
              {numeric ? <Th numeric>ICC(2,1) (95% CI)</Th> : null}
              {numeric ? <Th numeric>ICC(3,1) (95% CI)</Th> : null}
            </Tr>
          </THead>
          <tbody>
            {results.sessions.map((s) => (
              <Tr key={s.session} data-testid={`agreement-session-${s.session}`}>
                <Td>{s.session === 1 ? 'Unaided' : 'Aided'}</Td>
                <Td>{s.complete.length} of {s.readers.length}</Td>
                <Td numeric>{s.kappa ? `${f(s.kappa.coefficient)} (${ci(s.kappa)})` : 'n/a'}{s.kappa?.undefinedReason ? ` ${s.kappa.undefinedReason}` : ''}</Td>
                {numeric ? <Td numeric>{s.icc ? `${f(s.icc.icc21.icc)} (${ci(s.icc.icc21)})` : 'n/a'}</Td> : null}
                {numeric ? <Td numeric>{s.icc ? `${f(s.icc.icc31.icc)} (${ci(s.icc.icc31)})` : 'n/a'}</Td> : null}
              </Tr>
            ))}
          </tbody>
        </Table>
        {numeric && design.question.kind === 'numeric' && design.question.cutoff !== null ? (
          <p className="mt-1 text-caption text-muted">Kappa on the reads at the cut-off ({design.question.cutoff} {design.question.unit}).</p>
        ) : null}
      </section>

      <section>
        <h3 className="mb-1.5 text-body font-medium">Each reader against the reference</h3>
        <Table aria-label="Each reader against the reference">
          <THead>
            <Tr>
              <Th>Reader</Th>
              <Th>Session</Th>
              <Th numeric>Sensitivity (95% Wilson CI)</Th>
              <Th numeric>Specificity (95% Wilson CI)</Th>
            </Tr>
          </THead>
          <tbody>
            {results.sessions.flatMap((s) =>
              s.accuracy.map((a) => (
                <Tr key={`${s.session}-${a.reader}`} data-testid="reader-accuracy">
                  <Td>{a.reader}</Td>
                  <Td>{s.session === 1 ? 'Unaided' : 'Aided'}</Td>
                  <Td numeric>{a.sensitivity.n ? `${a.sensitivity.x}/${a.sensitivity.n} = ${f(a.sensitivity.estimate)} (${ci(a.sensitivity)})` : 'n/a'}</Td>
                  <Td numeric>{a.specificity.n ? `${a.specificity.x}/${a.specificity.n} = ${f(a.specificity.estimate)} (${ci(a.specificity)})` : 'n/a'}</Td>
                </Tr>
              ))
            )}
          </tbody>
        </Table>
      </section>

      {results.aided.length ? (
        <section>
          <h3 className="mb-1.5 text-body font-medium">Aided minus unaided, on the same cases</h3>
          <Table aria-label="Aided minus unaided">
            <THead>
              <Tr>
                <Th>Reader</Th>
                <Th numeric>Sensitivity (95% CI)</Th>
                <Th numeric>Specificity (95% CI)</Th>
                <Th numeric>Median time per case</Th>
              </Tr>
            </THead>
            <tbody>
              {results.aided.map((a) => (
                <Tr key={a.reader} data-testid="aided-effect">
                  <Td>{a.reader}</Td>
                  <Td numeric>{signed(a.sensitivity.estimate)} ({ci(a.sensitivity)})</Td>
                  <Td numeric>{signed(a.specificity.estimate)} ({ci(a.specificity)})</Td>
                  <Td numeric>{Number.isFinite(a.medianMs) ? `${a.medianMs > 0 ? '+' : a.medianMs < 0 ? '−' : ''}${sec(Math.abs(a.medianMs))}` : 'n/a'}</Td>
                </Tr>
              ))}
            </tbody>
          </Table>
          {results.meanAided ? (
            <p className="mt-1 text-caption text-muted">
              Mean over the readers: sensitivity {signed(results.meanAided.sensitivity)}, specificity {signed(results.meanAided.specificity)}. Intervals are Newcombe&apos;s for paired proportions, per reader; these readers only, not a multi-reader multi-case analysis.
            </p>
          ) : null}
        </section>
      ) : null}

      {results.sessions.some((s) => s.vsAi) ? (
        <section>
          <h3 className="mb-1.5 text-body font-medium">Readers against {design.aiName}</h3>
          <Table aria-label="Readers against the AI">
            <THead>
              <Tr>
                <Th>Session</Th>
                <Th numeric>AI agreement</Th>
                <Th numeric>Readers&apos; agreement (range)</Th>
                <Th numeric>AI minus readers (95% CI)</Th>
              </Tr>
            </THead>
            <tbody>
              {results.sessions.map((s) =>
                s.vsAi ? (
                  <Tr key={s.session} data-testid="readers-vs-ai">
                    <Td>{s.session === 1 ? 'Unaided' : 'Aided'}</Td>
                    <Td numeric>{f(s.vsAi.ai.agreement)}</Td>
                    <Td numeric>
                      {s.vsAi.readers.length
                        ? `${f(s.vsAi.readers.reduce((a, r) => a + r.agreement, 0) / s.vsAi.readers.length)} (${f(minOf(s.vsAi.readers.map((r) => r.agreement)))} to ${f(maxOf(s.vsAi.readers.map((r) => r.agreement)))})`
                        : 'n/a'}
                    </Td>
                    <Td numeric>{s.vsAi.difference ? `${signed(s.vsAi.difference.mean)} (${ci(s.vsAi.difference)})` : 'n/a'}</Td>
                  </Tr>
                ) : null
              )}
            </tbody>
          </Table>
        </section>
      ) : null}

      <section>
        <h3 className="mb-1.5 text-body font-medium">Reading time</h3>
        <Table aria-label="Reading time">
          <THead>
            <Tr>
              <Th>Reader</Th>
              <Th>Session</Th>
              <Th numeric>Reads</Th>
              <Th numeric>Median per case</Th>
              <Th numeric>Mean per case</Th>
              <Th numeric>Total</Th>
            </Tr>
          </THead>
          <tbody>
            {results.timing.map((t) => (
              <Tr key={`${t.reader}-${t.session}`} data-testid="reader-timing">
                <Td>{t.reader}</Td>
                <Td>{t.session === 1 ? 'Unaided' : 'Aided'}</Td>
                <Td numeric>{t.reads}</Td>
                <Td numeric>{sec(t.medianMs)}</Td>
                <Td numeric>{sec(t.meanMs)}</Td>
                <Td numeric>{sec(t.totalMs)}</Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      </section>
    </div>
  );
}
