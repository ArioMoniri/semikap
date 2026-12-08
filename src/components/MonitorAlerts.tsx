/**
 * Monitor › Alerts (UX spec §3.4, §8.1, §12): the stop rules as one list, a
 * "Create stop rule" side sheet with example chips, the history of firings
 * with the decisions, and the audit log they are kept in. With no records
 * the page leads with the empty state, the built-in rules fold into one line,
 * and a rule with nothing to check says so instead of reading OK.
 */

import { Fragment, useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode, type RefObject } from 'react';
import { ChevronDown, ChevronRight, Plus, Trash2 } from 'lucide-react';
import {
  RULE_METRICS,
  RULE_METRIC_LABELS,
  RULE_PRESETS,
  newFiringsAnnouncement,
  RULE_STATUS_LABELS,
  SUGGESTED_RULE,
  defaultRuleName,
  ruleCondition,
  periodRangeText,
  DEFAULT_RULE_MIN_N,
  ruleDraftErrors,
  type ConditionPart,
  type CustomRule,
  type HistoryGroup,
  type RuleDraft,
  type RuleMetric,
  type RuleRow,
  type RuleStatus,
} from '../lib/monitor/alert-rules';
import type { PeriodUnit } from '../lib/monitor/concordance';
import { clearAlertsFocus, onAlertsFocus, peekAlertsFocus } from '../lib/monitor/focus-firing';
import { cn } from '../lib/ui/cn';
import { Button } from './ui/Button';
import { Sheet } from './ui/Sheet';
import { StatusDot, Tag, type Status } from './ui/Tag';
import { Term } from './ui/Term';
import { StopRuleHistory, type FiringActions, type OnDecide } from './MonitoringAudit';

const FIELD = 'h-7 rounded-sm border border-line-control bg-raised px-2 text-body-sm text-fg hover:border-muted';

const STATUS_DOT: Record<RuleStatus, Status> = { ok: 'success', fired: 'danger', paused: 'warning', 'no-data': 'neutral' };

/** The value a rule would read now (Agreement's per-period estimate), for the sheet. */
export type LatestValue = (metric: RuleMetric, unit: PeriodUnit, minN: number) => { period: string; estimate: number; x: number; n: number } | null;

/** A condition in plain words, each technical name once as a Term that explains itself. */
function ConditionText({ parts }: { parts: readonly ConditionPart[] }) {
  return (
    <>
      {parts.map((p, i) =>
        typeof p === 'string' ? (
          <Fragment key={i}>{p}</Fragment>
        ) : (
          <Term key={i} id={p.term}>
            {p.text}
          </Term>
        )
      )}
    </>
  );
}

type Watch = RuleMetric | 'input-change';

/**
 * The rules. Remove asks first, in place, on a line below the rule, so the
 * columns keep their width (no browser dialog). Focus moves in and back.
 */
function RuleTable({
  rows,
  onRemove,
  onAsk,
  tableRef,
}: {
  rows: RuleRow[];
  onRemove(rule: CustomRule): Promise<void>;
  /** Remove was asked about (the question opened). */
  onAsk(): void;
  tableRef: RefObject<HTMLTableElement>;
}) {
  const [asking, setAsking] = useState<string | null>(null);
  const trash = useRef(new Map<string, HTMLButtonElement>());
  const confirm = useRef<HTMLButtonElement>(null);
  const asked = useRef<string | null>(null);
  const confirmId = useId();
  useEffect(() => {
    if (asking) {
      asked.current = asking;
      confirm.current?.focus();
    } else if (asked.current) {
      // Gone after Remove: the panel moves focus on its own.
      trash.current.get(asked.current)?.focus();
      asked.current = null;
    }
  }, [asking]);
  return (
    <table ref={tableRef} data-testid="stop-rule-list" className="w-full table-fixed border-collapse text-left text-body-sm">
      <colgroup>
        <col className="w-[26%]" />
        <col className="w-[22%]" />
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
          <Fragment key={r.id}>
            {/* A rule of one's own can take focus: it gets it once added. */}
            <tr data-rule={r.id} tabIndex={r.rule ? -1 : undefined} className="border-t border-line align-top">
              <td className="break-words py-1.5 pr-2 text-fg">
                {r.name}
                {r.builtIn && <Tag className="ml-1.5 align-middle">Built in</Tag>}
              </td>
              <td className="break-words py-1.5 pr-2 text-muted">{r.watches}</td>
              <td className="break-words py-1.5 pr-2 text-muted">{r.parts ? <ConditionText parts={r.parts} /> : r.condition}</td>
              <td className="py-1.5 pr-2">
                <StatusDot status={STATUS_DOT[r.status]} className="text-fg">
                  {RULE_STATUS_LABELS[r.status]}
                </StatusDot>
                {r.unchecked && <div className="text-caption text-subtle">{r.unchecked}</div>}
                {r.firings > 0 && <div className="text-caption text-subtle">{r.firings === 1 ? 'Fired once' : `Fired ${r.firings} times`}</div>}
              </td>
              <td className="py-1 text-right">
                {r.rule && (
                  <Button
                    ref={(el) => {
                      if (el) trash.current.set(r.id, el);
                      else trash.current.delete(r.id);
                    }}
                    variant="ghost"
                    size="xs"
                    aria-label={`Remove rule ${r.name}`}
                    aria-expanded={asking === r.id}
                    aria-controls={asking === r.id ? confirmId : undefined}
                    title="Remove rule"
                    onClick={() => {
                      if (asking !== r.id) onAsk();
                      setAsking((cur) => (cur === r.id ? null : r.id));
                    }}
                  >
                    <Trash2 />
                  </Button>
                )}
              </td>
            </tr>
            {r.rule && asking === r.id && (
              <tr data-rule-confirm={r.id}>
                <td colSpan={5} className="pb-1.5">
                  <div
                    id={confirmId}
                    role="group"
                    aria-label={`Remove rule ${r.name}?`}
                    className="flex flex-wrap items-center justify-end gap-2 text-caption text-muted"
                  >
                    <span>Remove it? Its firings stay in the history.</span>
                    <Button ref={confirm} size="xs" variant="outline" onClick={() => void onRemove(r.rule!).then(() => setAsking(null))}>
                      Remove
                    </Button>
                    <Button size="xs" variant="ghost" onClick={() => setAsking(null)}>
                      Keep
                    </Button>
                  </div>
                </td>
              </tr>
            )}
          </Fragment>
        ))}
      </tbody>
    </table>
  );
}

/** One labelled field in the sheet, with its error (the field points at it with aria-describedby). */
function Field({
  label,
  htmlFor,
  hint,
  error,
  errorId,
  children,
}: {
  label: string;
  htmlFor: string;
  hint?: string;
  error?: string;
  errorId?: string;
  children: ReactNode;
}) {
  return (
    <div className="space-y-1">
      <label htmlFor={htmlFor} className="block text-body-sm font-medium text-fg">
        {label}
      </label>
      {children}
      {error && (
        <p id={errorId} className="text-caption text-danger">
          {error}
        </p>
      )}
      {hint && <p className="text-caption text-subtle">{hint}</p>}
    </div>
  );
}

/** The metric's latest value beside the threshold: "Latest month: 0.733 (2024-05, 22 of 30 exams)". */
function latestText(latest: LatestValue, d: Extract<RuleDraft, { kind: 'metric' }>, hasRecords: boolean): string {
  if (!hasRecords) return 'No exam records yet, so there is no latest value to compare.';
  const v = latest(d.metric, d.unit, d.minN);
  if (!v) return `No ${d.unit} with ${d.minN} exams yet.`;
  return `Latest ${d.unit}: ${v.estimate.toFixed(3)} (${v.period}, ${v.x} of ${v.n} exams)`;
}

/** The draft's error for one field, matched by the words ruleDraftErrors uses. */
const fieldError = (errors: string[], word: string) => errors.find((e) => e.includes(word));

const BLANK: RuleDraft = { ...SUGGESTED_RULE.draft };

/**
 * The Create stop rule sheet: example chips prefill the form; the preview
 * says when it fires and how far one period can be off by chance at the
 * fewest exams a period needs (under More options; 30 unless changed).
 * Clicking outside does not throw away a draft that was changed.
 */
function CreateRuleSheet({
  unit,
  latest,
  hasRecords,
  onClose,
  onCreate,
}: {
  unit: PeriodUnit;
  latest: LatestValue;
  hasRecords: boolean;
  onClose(): void;
  onCreate(d: RuleDraft): Promise<void>;
}) {
  const ids = {
    watch: useId(),
    dir: useId(),
    threshold: useId(),
    periods: useId(),
    unit: useId(),
    minN: useId(),
    name: useId(),
    preview: useId(),
    errors: useId(),
  };
  const [draft, setDraft] = useState<RuleDraft>(() => (BLANK.kind === 'metric' ? { ...BLANK, unit } : BLANK));
  const [preset, setPreset] = useState<string | null>(SUGGESTED_RULE.id);
  const [thresholdText, setThresholdText] = useState(draft.kind === 'metric' ? String(draft.threshold) : '0.85');
  const [shown, setShown] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  /** Anything changed since the sheet opened. */
  const [dirty, setDirty] = useState(false);
  const chipsRef = useRef<HTMLDivElement>(null);
  const errors = ruleDraftErrors(draft);
  const metricMinN = draft.kind === 'metric' ? draft.minN : DEFAULT_RULE_MIN_N;

  const watch: Watch = draft.kind === 'metric' ? draft.metric : 'input-change';

  function update(next: RuleDraft) {
    setDraft(next);
    setDirty(true);
  }

  function choose(id: string) {
    const p = RULE_PRESETS.find((x) => x.id === id)!;
    const d: RuleDraft = { ...p.draft };
    update(d.kind === 'metric' ? { ...d, name: draft.name, minN: metricMinN } : { ...d, name: draft.name });
    if (d.kind === 'metric') setThresholdText(String(d.threshold));
    setPreset(id);
    setShown([]);
  }

  function setWatch(w: Watch) {
    setPreset(null);
    if (w === 'input-change') update({ kind: 'input-change', name: draft.name });
    else
      update(
        draft.kind === 'metric'
          ? { ...draft, metric: w }
          : {
              kind: 'metric',
              name: draft.name,
              metric: w,
              direction: 'below',
              threshold: Number(thresholdText) || 0.85,
              periods: 2,
              unit,
              minN: metricMinN,
            }
      );
  }

  function patch(p: Partial<Extract<RuleDraft, { kind: 'metric' }>>) {
    setPreset(null);
    if (draft.kind === 'metric') update({ ...draft, ...p });
  }

  const thresholdError = fieldError(errors, 'threshold');
  const periodsError = fieldError(errors, 'number of periods');
  const minNError = fieldError(errors, 'minimum number of exams');
  // More options is the person's to open and close; an error in it opens it, and it never closes on its own.
  const [moreOpen, setMoreOpen] = useState(false);
  useEffect(() => {
    if (minNError) setMoreOpen(true);
  }, [minNError]);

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
      keepOnOutsideClick={dirty}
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
            <Field label="Threshold (0 to 1)" htmlFor={ids.threshold} error={thresholdError} errorId={`${ids.threshold}-error`}>
              <input
                id={ids.threshold}
                inputMode="decimal"
                value={thresholdText}
                aria-invalid={!!thresholdError}
                aria-describedby={thresholdError ? `${ids.threshold}-error` : undefined}
                onChange={(e) => {
                  setThresholdText(e.target.value);
                  patch({ threshold: e.target.value.trim() === '' ? NaN : Number(e.target.value) });
                }}
                className={`${FIELD} w-full tabular-nums`}
              />
            </Field>
            <Field label="For" htmlFor={ids.periods} error={periodsError} errorId={`${ids.periods}-error`}>
              <input
                id={ids.periods}
                type="number"
                min={1}
                max={12}
                aria-invalid={!!periodsError}
                aria-describedby={periodsError ? `${ids.periods}-error` : undefined}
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
            <details className="col-span-2" open={moreOpen} onToggle={(e) => setMoreOpen(e.currentTarget.open)}>
              <summary className="cursor-pointer text-body-sm text-muted">More options</summary>
              <div className="mt-2">
                <Field
                  label="Fewest exams per period"
                  htmlFor={ids.minN}
                  error={minNError}
                  errorId={`${ids.minN}-error`}
                  hint="A period with fewer exams, or none, breaks the run. The latest period is left out until it has this many."
                >
                  <input
                    id={ids.minN}
                    type="number"
                    min={1}
                    value={Number.isFinite(draft.minN) ? draft.minN : ''}
                    aria-invalid={!!minNError}
                    aria-describedby={minNError ? `${ids.minN}-error` : undefined}
                    onChange={(e) => patch({ minN: e.target.value === '' ? NaN : Number(e.target.value) })}
                    className={`${FIELD} w-24 tabular-nums`}
                  />
                </Field>
              </div>
            </details>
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
            onChange={(e) => update({ ...draft, name: e.target.value })}
            className={`${FIELD} w-full`}
          />
        </Field>

        <div className="space-y-0.5 rounded-sm border border-line bg-raised px-2 py-1.5">
          <p id={ids.preview} role="status" className="text-body-sm text-fg">
            {errors.length ? errors[0] : `Fires when: ${ruleCondition(draft).toLowerCase()}.`}
          </p>
          {draft.kind === 'metric' && !errors.length && (
            <p data-testid="rule-range" className="text-caption text-muted">
              {periodRangeText(draft)}
              {draft.unit === 'week' && ` A weekly rule needs ${draft.minN} exams every week: high-volume sites only.`}
            </p>
          )}
          {draft.kind === 'metric' && !errors.length && (
            <p data-testid="rule-latest" className="text-caption text-fg">
              {latestText(latest, draft, hasRecords)}
            </p>
          )}
        </div>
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
  groups,
  loaded,
  empty,
  decidedBy,
  unit,
  latest,
  actions,
  onDecide,
  onAddRule,
  onRemoveRule,
  audit,
  headingRef,
}: {
  rows: RuleRow[];
  /** The history, grouped by rule. */
  groups: HistoryGroup[];
  /** The audit log has been read, so `groups` is complete. */
  loaded: boolean;
  /** The §8.1 empty state, when there are no exam records; the built-in rules then fold into one line. */
  empty?: ReactNode;
  decidedBy: string;
  /** Months or weeks, as Agreement groups the exams; a new rule starts with it. */
  unit: PeriodUnit;
  latest: LatestValue;
  /** Next steps after a firing. */
  actions: FiringActions;
  onDecide: OnDecide;
  onAddRule(d: RuleDraft): Promise<void>;
  onRemoveRule(rule: CustomRule): Promise<void>;
  /** The audit log section, below the history; null until it has records. */
  audit: ReactNode;
  /** The "Stop rules" heading: focus lands here after the sample records load. */
  headingRef?: RefObject<HTMLHeadingElement>;
}) {
  const [creating, setCreating] = useState(false);
  const [showBuiltIn, setShowBuiltIn] = useState(false);
  const builtInId = useId();
  /** The history group Home asked to decide on (focus-firing.ts). */
  const [decideGroup, setDecideGroup] = useState<{ id: string; request: number } | null>(null);
  // Monitor can stay mounted while Home is shown: a new request arrives as a tick.
  const [requests, setRequests] = useState(0);
  useEffect(() => onAlertsFocus(() => setRequests((n) => n + 1)), []);
  useEffect(() => {
    const req = peekAlertsFocus();
    if (req?.kind !== 'firing') return;
    const g = groups.find((x) => x.entries.some((e) => e.key === req.key));
    if (g) {
      clearAlertsFocus();
      setDecideGroup({ id: g.id, request: requests });
    } else if (loaded) clearAlertsFocus();
  }, [groups, loaded, requests]);
  // One polite line when new firings arrive (not one per firing, and not on the first read).
  const waiting = groups.reduce((n, g) => n + g.pending, 0);
  const [arrivals, setArrivals] = useState<{ before: number | null; text: string | null }>({ before: null, text: null });
  useEffect(() => {
    if (!loaded) return;
    setArrivals((a) => (a.before === waiting ? a : { before: waiting, text: newFiringsAnnouncement(a.before, waiting) }));
  }, [loaded, waiting]);
  const [notice, setNotice] = useState<string | null>(null);
  const own = useMemo(() => rows.filter((r) => !r.builtIn), [rows]);
  const s = SUGGESTED_RULE.draft;
  const suggested: RuleDraft = s.kind === 'metric' ? { ...s, unit } : s;
  const titleId = useId();
  const createRef = useRef<HTMLButtonElement>(null);
  const tableRef = useRef<HTMLTableElement>(null);
  /** The ids of one's own rules before the suggested rule was added: the new one gets focus. */
  const focusNew = useRef<Set<string> | null>(null);
  useEffect(() => {
    const before = focusNew.current;
    const added = before && own.find((r) => !before.has(r.id));
    if (!added) return;
    focusNew.current = null;
    tableRef.current?.querySelector<HTMLElement>(`tr[data-rule="${CSS.escape(added.id)}"]`)?.focus();
  }, [own]);

  async function create(d: RuleDraft) {
    await onAddRule(d);
    setCreating(false);
    setNotice('Rule created. It is checked whenever the records or settings change.');
  }

  /** A decision clears the last notice, so it does not read as about the decision. */
  const decide: OnDecide = async (...args) => {
    setNotice(null);
    await onDecide(...args);
  };

  async function remove(rule: CustomRule) {
    await onRemoveRule(rule);
    // The row and its buttons are gone: focus goes to the list's main action.
    createRef.current?.focus();
    setNotice(`Removed "${rule.name}".`);
  }

  async function addSuggested() {
    // The button goes away once the rule is listed: focus moves to the new rule's row.
    focusNew.current = new Set(own.map((r) => r.id));
    try {
      await onAddRule(suggested);
    } catch (e) {
      focusNew.current = null;
      throw e;
    }
    setNotice('Rule created. It is checked whenever the records or settings change.');
  }

  const builtIn = rows.filter((r) => r.builtIn);
  const folded = !!empty && !showBuiltIn;
  const listed = folded ? own : rows;
  return (
    <div className="space-y-6">
      {empty}
      <section aria-labelledby={titleId} className="space-y-2">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 id={titleId} ref={headingRef} tabIndex={-1} className="text-title font-semibold text-fg outline-none">
              Stop rules
            </h2>
            <p className="text-body-sm text-muted">A rule fires when its condition is met. Each firing waits for a decision.</p>
          </div>
          <Button
            ref={createRef}
            variant="primary"
            onClick={() => {
              setNotice(null);
              setCreating(true);
            }}
          >
            <Plus aria-hidden /> Create stop rule
          </Button>
        </div>
        {empty && (
          <Button
            variant="ghost"
            size="xs"
            aria-expanded={showBuiltIn}
            aria-controls={showBuiltIn ? builtInId : undefined}
            onClick={() => setShowBuiltIn((v) => !v)}
            className="-ml-1.5"
          >
            {showBuiltIn ? <ChevronDown aria-hidden /> : <ChevronRight aria-hidden />}
            {builtIn.length} built-in rules are ready
          </Button>
        )}
        {listed.length > 0 && (
          <div id={builtInId}>
            <RuleTable rows={listed} onRemove={remove} onAsk={() => setNotice(null)} tableRef={tableRef} />
          </div>
        )}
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

      <p role="status" className="sr-only" data-testid="alerts-arrivals">
        {arrivals.text ?? ''}
      </p>
      {groups.length > 0 && (
        <StopRuleHistory groups={groups} decidedBy={decidedBy} onDecide={decide} actions={actions} decideGroup={decideGroup} />
      )}

      {audit}

      {creating && (
        <CreateRuleSheet unit={unit} latest={latest} hasRecords={!empty} onClose={() => setCreating(false)} onCreate={create} />
      )}
    </div>
  );
}
