/**
 * Monitor › Alerts (UX spec §3.4, §12): the stop rules as one list, a
 * "Create stop rule" side sheet with example chips, the history of firings
 * with the decisions, and the audit log they are kept in.
 */

import { useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import {
  RULE_METRICS,
  RULE_METRIC_LABELS,
  RULE_PRESETS,
  RULE_STATUS_LABELS,
  SUGGESTED_RULE,
  defaultRuleName,
  ruleCondition,
  ruleDraftErrors,
  type CustomRule,
  type RuleDraft,
  type RuleMetric,
  type RuleRow,
  type RuleStatus,
} from '../lib/monitor/alert-rules';
import type { PeriodUnit } from '../lib/monitor/concordance';
import type { StopDecision, StopRuleEntry } from '../lib/monitor/stop-rules';
import { cn } from '../lib/ui/cn';
import { Button } from './ui/Button';
import { Sheet } from './ui/Sheet';
import { StatusDot, Tag, type Status } from './ui/Tag';
import { StopRuleList } from './MonitoringAudit';

const FIELD = 'h-7 rounded-sm border border-line-control bg-raised px-2 text-body-sm text-fg hover:border-muted';

const STATUS_DOT: Record<RuleStatus, Status> = { ok: 'success', fired: 'danger', paused: 'warning' };

type Watch = RuleMetric | 'input-change';

function RuleTable({ rows, onRemove }: { rows: RuleRow[]; onRemove(rule: CustomRule): void }) {
  return (
    <table data-testid="stop-rule-list" className="w-full table-fixed border-collapse text-left text-body-sm">
      <colgroup>
        <col className="w-[24%]" />
        <col className="w-[24%]" />
        <col />
        <col className="w-[20%]" />
        <col className="w-10" />
      </colgroup>
      <thead>
        <tr className="text-caption text-muted">
          <th className="py-1 pr-2 font-medium">Rule</th>
          <th className="py-1 pr-2 font-medium">Watches</th>
          <th className="py-1 pr-2 font-medium">Fires when</th>
          <th className="py-1 pr-2 font-medium">Status</th>
          <th className="py-1">
            <span className="sr-only">Actions</span>
          </th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.id} data-rule={r.id} className="border-t border-line align-top">
            <td className="break-words py-1.5 pr-2 text-fg">
              {r.name}
              {r.builtIn && <Tag className="ml-1.5 align-middle">Built in</Tag>}
            </td>
            <td className="break-words py-1.5 pr-2 text-muted">{r.watches}</td>
            <td className="break-words py-1.5 pr-2 text-muted">{r.condition}</td>
            <td className="py-1.5 pr-2">
              <StatusDot status={STATUS_DOT[r.status]} className="text-fg">
                {RULE_STATUS_LABELS[r.status]}
              </StatusDot>
              {r.firings > 0 && <div className="text-caption text-subtle">{r.firings === 1 ? 'Fired once' : `Fired ${r.firings} times`}</div>}
            </td>
            <td className="py-1 text-right">
              {r.rule && (
                <Button variant="ghost" size="xs" aria-label={`Remove rule ${r.name}`} title="Remove rule" onClick={() => onRemove(r.rule!)}>
                  <Trash2 />
                </Button>
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** One labelled field in the sheet. */
function Field({ label, htmlFor, hint, children }: { label: string; htmlFor: string; hint?: string; children: ReactNode }) {
  return (
    <div className="space-y-1">
      <label htmlFor={htmlFor} className="block text-body-sm font-medium text-fg">
        {label}
      </label>
      {children}
      {hint && <p className="text-caption text-subtle">{hint}</p>}
    </div>
  );
}

const BLANK: RuleDraft = { ...SUGGESTED_RULE.draft };

/** The Create stop rule sheet: example chips prefill the form; the preview says when it fires. */
function CreateRuleSheet({ unit, onClose, onCreate }: { unit: PeriodUnit; onClose(): void; onCreate(d: RuleDraft): Promise<void> }) {
  const ids = { watch: useId(), dir: useId(), threshold: useId(), periods: useId(), unit: useId(), name: useId(), preview: useId() };
  const [draft, setDraft] = useState<RuleDraft>(() => (BLANK.kind === 'metric' ? { ...BLANK, unit } : BLANK));
  const [preset, setPreset] = useState<string | null>(SUGGESTED_RULE.id);
  const [thresholdText, setThresholdText] = useState(draft.kind === 'metric' ? String(draft.threshold) : '0.85');
  const [shown, setShown] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const chipsRef = useRef<HTMLDivElement>(null);
  const errors = ruleDraftErrors(draft);

  const watch: Watch = draft.kind === 'metric' ? draft.metric : 'input-change';

  function choose(id: string) {
    const p = RULE_PRESETS.find((x) => x.id === id)!;
    const d: RuleDraft = { ...p.draft };
    setDraft({ ...d, name: draft.name });
    if (d.kind === 'metric') setThresholdText(String(d.threshold));
    setPreset(id);
    setShown([]);
  }

  function setWatch(w: Watch) {
    setPreset(null);
    if (w === 'input-change') setDraft({ kind: 'input-change', name: draft.name });
    else
      setDraft(
        draft.kind === 'metric'
          ? { ...draft, metric: w }
          : { kind: 'metric', name: draft.name, metric: w, direction: 'below', threshold: Number(thresholdText) || 0.85, periods: 2, unit }
      );
  }

  function patch(p: Partial<Extract<RuleDraft, { kind: 'metric' }>>) {
    setPreset(null);
    if (draft.kind === 'metric') setDraft({ ...draft, ...p });
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (errors.length) {
      setShown(errors);
      return;
    }
    setBusy(true);
    try {
      await onCreate(draft);
    } catch (err) {
      setShown([(err as Error).message]);
      setBusy(false);
    }
  }

  const formId = useId();
  return (
    <Sheet
      title="Create stop rule"
      description="When the rule is met it opens an alert that waits for a decision."
      onClose={onClose}
      initialFocus={() => chipsRef.current?.querySelector('button')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form={formId} disabled={busy}>
            Create rule
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={(e) => void submit(e)} className="space-y-4" noValidate>
        <div className="space-y-1">
          <div id={`${formId}-chips`} className="text-body-sm font-medium text-fg">
            Start from an example
          </div>
          <div ref={chipsRef} role="group" aria-labelledby={`${formId}-chips`} className="flex flex-wrap gap-1.5">
            {RULE_PRESETS.map((p) => (
              <button
                key={p.id}
                type="button"
                aria-pressed={preset === p.id}
                onClick={() => choose(p.id)}
                className={cn(
                  'h-7 rounded-full border px-2.5 text-body-sm transition-colors motion-reduce:transition-none',
                  preset === p.id
                    ? 'border-accent bg-accent-soft text-fg forced-colors:border-[Highlight]'
                    : 'border-line-control text-muted hover:border-muted hover:text-fg'
                )}
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>

        <Field label="Watch" htmlFor={ids.watch}>
          <select id={ids.watch} value={watch} onChange={(e) => setWatch(e.target.value as Watch)} className={`${FIELD} w-full`}>
            {RULE_METRICS.map((m) => (
              <option key={m} value={m}>
                {RULE_METRIC_LABELS[m]}
              </option>
            ))}
            <option value="input-change">Input change</option>
          </select>
        </Field>

        {draft.kind === 'metric' ? (
          <div className="grid grid-cols-2 gap-3">
            <Field label="Fires when it is" htmlFor={ids.dir}>
              <select
                id={ids.dir}
                value={draft.direction}
                onChange={(e) => patch({ direction: e.target.value as 'below' | 'above' })}
                className={`${FIELD} w-full`}
              >
                <option value="below">below</option>
                <option value="above">above</option>
              </select>
            </Field>
            <Field label="Threshold (0 to 1)" htmlFor={ids.threshold}>
              <input
                id={ids.threshold}
                inputMode="decimal"
                value={thresholdText}
                aria-invalid={!(draft.threshold > 0 && draft.threshold < 1)}
                onChange={(e) => {
                  setThresholdText(e.target.value);
                  patch({ threshold: e.target.value.trim() === '' ? NaN : Number(e.target.value) });
                }}
                className={`${FIELD} w-full tabular-nums`}
              />
            </Field>
            <Field label="For" htmlFor={ids.periods}>
              <input
                id={ids.periods}
                type="number"
                min={1}
                max={12}
                value={Number.isFinite(draft.periods) ? draft.periods : ''}
                onChange={(e) => patch({ periods: e.target.value === '' ? NaN : Number(e.target.value) })}
                className={`${FIELD} w-full tabular-nums`}
              />
            </Field>
            <Field label="Periods" htmlFor={ids.unit}>
              <select id={ids.unit} value={draft.unit} onChange={(e) => patch({ unit: e.target.value as PeriodUnit })} className={`${FIELD} w-full`}>
                <option value="month">months in a row</option>
                <option value="week">weeks in a row</option>
              </select>
            </Field>
          </div>
        ) : (
          <p className="text-body-sm text-muted">
            Fires on early warnings of the scanner and protocol checks and the image check. Alarms open a stop rule on their own.
          </p>
        )}

        <Field label="Name (optional)" htmlFor={ids.name} hint="Shown in the list and in the audit log. Don't type patient names or IDs.">
          <input
            id={ids.name}
            value={draft.name}
            placeholder={errors.length ? '' : defaultRuleName(draft)}
            onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            className={`${FIELD} w-full`}
          />
        </Field>

        <p id={ids.preview} role="status" className="rounded-sm border border-line bg-raised px-2 py-1.5 text-body-sm text-fg">
          {errors.length ? 'Finish the fields above.' : `Fires when: ${ruleCondition(draft).toLowerCase()}.`}
        </p>
        {shown.length > 0 && (
          <ul role="alert" className="space-y-0.5 text-body-sm text-danger">
            {shown.map((m) => (
              <li key={m}>{m}</li>
            ))}
          </ul>
        )}
      </form>
    </Sheet>
  );
}

export function MonitorAlerts({
  rows,
  entries,
  decidedBy,
  unit,
  onDecide,
  onAddRule,
  onRemoveRule,
  audit,
}: {
  rows: RuleRow[];
  entries: StopRuleEntry[];
  decidedBy: string;
  /** Months or weeks, as Agreement groups the exams; a new rule starts with it. */
  unit: PeriodUnit;
  onDecide(rule: StopRuleEntry, decision: StopDecision, reason: string, identifiersConfirmed?: boolean): Promise<void>;
  onAddRule(d: RuleDraft): Promise<void>;
  onRemoveRule(rule: CustomRule): Promise<void>;
  /** The audit log section, below the history. */
  audit: ReactNode;
}) {
  const [creating, setCreating] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const own = useMemo(() => rows.filter((r) => !r.builtIn), [rows]);
  const s = SUGGESTED_RULE.draft;
  const suggested: RuleDraft = s.kind === 'metric' ? { ...s, unit } : s;
  const titleId = useId();

  async function create(d: RuleDraft) {
    await onAddRule(d);
    setCreating(false);
    setNotice('Rule created. It is checked whenever the records or settings change.');
  }

  async function remove(rule: CustomRule) {
    const sure =
      typeof window.confirm !== 'function' ||
      window.confirm(`Remove the rule "${rule.name}"? Its past firings and decisions stay in the history and the audit log.`);
    if (!sure) return;
    await onRemoveRule(rule);
    setNotice(`Removed "${rule.name}".`);
  }

  async function addSuggested() {
    await onAddRule(suggested);
    setNotice('Rule created. It is checked whenever the records or settings change.');
  }

  return (
    <div className="space-y-6">
      <section aria-labelledby={titleId} className="space-y-2">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 id={titleId} className="text-title font-semibold text-fg">
              Stop rules
            </h2>
            <p className="text-body-sm text-muted">A rule fires when its condition is met. Each firing waits for a decision.</p>
          </div>
          <Button variant="primary" onClick={() => setCreating(true)}>
            <Plus aria-hidden /> Create stop rule
          </Button>
        </div>
        <RuleTable rows={rows} onRemove={(r) => void remove(r)} />
        {own.length === 0 && (
          <div className="flex flex-wrap items-center gap-2 text-body-sm text-muted">
            <span>No rules of your own yet.</span>
            <Button variant="outline" size="sm" onClick={() => void addSuggested()}>
              Add the suggested rule: {defaultRuleName(suggested).toLowerCase()}
            </Button>
          </div>
        )}
        <p role="status" className={cn('text-body-sm text-muted', !notice && 'sr-only')}>
          {notice ?? ''}
        </p>
      </section>

      <StopRuleList rules={entries} decidedBy={decidedBy} onDecide={onDecide} />

      {audit}

      {creating && <CreateRuleSheet unit={unit} onClose={() => setCreating(false)} onCreate={create} />}
    </div>
  );
}
