/**
 * The plan's slide-QC section in words (#288 E7): the QC products under
 * test, the flag classes, slide or tile flags, the QC reference and how the
 * main endpoint treats flagged slides. Shown in the plan form before the
 * lock and with the locked plan after it. Plan values only: no data, no counts.
 */
import type { SlideQcPlan } from '../../lib/plan/plan';
import { slideQcPlanWords } from '../../lib/results/format-slide-qc';

export function SlideQcSummary({ qc, testId = 'plan-slide-qc' }: { qc: SlideQcPlan; testId?: string }) {
  return (
    <section className="space-y-1" aria-label="Slide QC" data-testid={testId}>
      <h3 className="text-body font-medium text-fg">Slide QC</h3>
      <dl className="grid gap-x-6 gap-y-1 text-body-sm sm:grid-cols-[auto_1fr]">
        {slideQcPlanWords(qc).map((w) => (
          <div key={w.label} className="contents" data-field={w.label}>
            <dt className="text-muted">{w.label}</dt>
            <dd className="break-words text-fg">{w.text}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
