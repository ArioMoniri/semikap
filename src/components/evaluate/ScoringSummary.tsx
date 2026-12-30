/**
 * A scored endpoint's plan fields in words (#288 E1): what is scored, the
 * antibody clone, platform, tissue, global or hot-spot scoring, the
 * guideline and its year, the scale, the cut-offs and the scoring region.
 * Shown in the plan form before the lock and with the locked plan after
 * it. Plan values only: no data, no counts.
 */
import { scoringWords, type ScoringPlan } from '../../lib/plan/scoring';

export function ScoringSummary({ scoring, testId = 'plan-scoring' }: { scoring: ScoringPlan; testId?: string }) {
  return (
    <section className="space-y-1" aria-label="Scored endpoint" data-testid={testId}>
      <h3 className="text-body font-medium text-fg">Scored endpoint</h3>
      <dl className="grid gap-x-6 gap-y-1 text-body-sm sm:grid-cols-[auto_1fr]">
        {scoringWords(scoring).map((w) => (
          <div key={w.label} className="contents" data-field={w.label}>
            <dt className="text-muted">{w.label}</dt>
            <dd className="break-words text-fg">{w.text}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
