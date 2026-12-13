/**
 * Monitor › Overview (UX spec §3.4): one row per monitored model with its
 * status (OK, Watch, Alert) and the latest 30 days of its data. Everything is
 * read from what the Agreement and Alerts pages already hold.
 */

import { MODEL_STATUS_LABELS, RECENT_DAYS, type ModelOverview, type ModelStatus } from '../lib/monitor/alert-rules';
import type { Proportion } from '../lib/monitor/concordance';
import { dateSpan } from '../lib/monitor/input-verdict';
import { Button } from './ui/Button';
import { StatusDot, type Status } from './ui/Tag';

const DOT: Record<ModelStatus, Status> = { ok: 'success', watch: 'warning', alert: 'danger' };

/** As Agreement shows it: "0.655 (0.473–0.801)", the 95% range by Wilson, then x of n. */
const agreementText = (a: Proportion) => `${a.estimate.toFixed(3)} (${a.low.toFixed(3)}–${a.high.toFixed(3)}), ${a.x} of ${a.n} exams`;

export function MonitorOverview({
  models,
  onAlerts,
  onAgreement,
}: {
  models: ModelOverview[];
  onAlerts(): void;
  onAgreement(): void;
}) {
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
          <dl className="grid min-w-[14rem] flex-1 grid-cols-[auto_1fr] gap-x-3 text-body-sm">
            <dt className="text-muted">Latest {RECENT_DAYS} days of data</dt>
            <dd className="text-fg">
              <span className="whitespace-nowrap" data-testid="monitor-last30">
                {dateSpan(m.last30.from, m.last30.to)}
              </span>
            </dd>
            <dt className="text-muted">Exams</dt>
            <dd className="tabular-nums text-fg">{m.last30.exams}</dd>
            <dt className="text-muted">Agreement (95% range)</dt>
            <dd data-testid="monitor-agreement" className="tabular-nums text-fg">
              {m.last30.agreement.n > 0 ? agreementText(m.last30.agreement) : 'no exams with a read'}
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
