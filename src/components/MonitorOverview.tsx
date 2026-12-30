/**
 * Monitor › Overview (UX spec §3.4): one row per monitored model with its
 * status (OK, Watch, Alert) and the latest 30 days of its data. Everything is
 * read from what the Agreement and Alerts pages already hold.
 *
 * Sensitivity and specificity against the reference (PPA, NPA) lead, each with
 * its Wilson 95% CI and n; overall agreement comes second, because it is
 * dominated by the negatives and can hide misses (#263).
 */

import { MODEL_STATUS_LABELS, RECENT_DAYS, type ModelOverview, type ModelStatus } from '../lib/monitor/alert-rules';
import type { Proportion, ReferenceKind } from '../lib/monitor/concordance';
import { dateSpan } from '../lib/monitor/input-verdict';
import { Button } from './ui/Button';
import { StatusDot, type Status } from './ui/Tag';

const DOT: Record<ModelStatus, Status> = { ok: 'success', watch: 'warning', alert: 'danger' };

/** As Agreement shows it: "0.655 (0.473–0.801)", the Wilson 95% CI, then x of n. */
const proportionText = (a: Proportion, of: string) => `${a.estimate.toFixed(3)} (${a.low.toFixed(3)}–${a.high.toFixed(3)}), ${a.x} of ${a.n} ${of}`;
const orNone = (a: Proportion, of: string, none: string) => (a.n > 0 ? proportionText(a, of) : none);

export function MonitorOverview({
  models,
  reference,
  onAlerts,
  onAgreement,
}: {
  models: ModelOverview[];
  reference: ReferenceKind;
  onAlerts(): void;
  onAgreement(): void;
}) {
  const ref = reference === 'read' ? 'read' : 'truth';
  return (
    <ul data-testid="monitor-overview" className="divide-y divide-line rounded-sm border border-line bg-panel">
      {models.map((m) => (
        <li key={m.model} data-testid="monitor-overview-row" className="flex flex-wrap items-start gap-x-6 gap-y-2 px-4 py-3">
          <div className="min-w-[12rem] flex-1">
            <div className="text-title font-semibold text-fg">{m.model}</div>
            <div className="text-body-sm text-muted">Version {m.versions.join(', ')}</div>
          </div>
          <div className="min-w-[14rem] flex-1">
            <StatusDot status={DOT[m.status]} className="text-body font-medium text-fg">
              <span data-testid="monitor-status">{MODEL_STATUS_LABELS[m.status]}</span>
            </StatusDot>
            <div className="text-body-sm text-muted">{m.reasons.length ? m.reasons.join('; ') : 'No alerts and no drift warnings.'}</div>
          </div>
          <dl className="grid min-w-[14rem] flex-[2] grid-cols-[auto_1fr] gap-x-3 text-body-sm">
            <dt className="text-muted">Latest {RECENT_DAYS} days of data</dt>
            <dd className="text-fg">
              <span className="whitespace-nowrap" data-testid="monitor-last30">
                {dateSpan(m.last30.from, m.last30.to)}
              </span>
            </dd>
            <dt className="text-muted">Exams</dt>
            <dd className="tabular-nums text-fg">{m.last30.exams}</dd>
            <dt className="text-muted">Sensitivity vs {ref} (PPA, 95% CI)</dt>
            <dd data-testid="monitor-ppa" className="tabular-nums text-fg">
              {orNone(m.last30.ppa, `${ref}-positive exams`, `no ${ref}-positive exams`)}
            </dd>
            <dt className="text-muted">Specificity vs {ref} (NPA, 95% CI)</dt>
            <dd data-testid="monitor-npa" className="tabular-nums text-fg">
              {orNone(m.last30.npa, `${ref}-negative exams`, `no ${ref}-negative exams`)}
            </dd>
            <dt className="text-muted">Overall agreement (95% CI)</dt>
            <dd data-testid="monitor-agreement" className="tabular-nums text-fg">
              {orNone(m.last30.agreement, 'exams', `no exams with a ${ref}`)}
            </dd>
            <dt className="text-muted">Failed AI outputs</dt>
            <dd data-testid="monitor-failed" className="tabular-nums text-fg">
              {m.last30.failed === 0 ? 'none' : `${m.last30.failed}, counted as negative (a miss if positive)`}
            </dd>
          </dl>
          <div className="flex shrink-0 gap-2 self-center">
            {m.status === 'alert' ? (
              <Button variant="outline" size="sm" onClick={onAlerts}>
                Review alerts
              </Button>
            ) : (
              <Button variant="ghost" size="sm" onClick={onAgreement}>
                See agreement
              </Button>
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}
