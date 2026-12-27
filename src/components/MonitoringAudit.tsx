/**
 * Monitor › Alerts parts for the audit log: the history of stop-rule firings
 * (each waits for a person's decision; each names the period it covers and
 * offers up to 3 next steps) and the audit log, collapsed to its status, with
 * its head hash, export, a check against a head hash written down earlier and
 * a check of an exported audit log file behind one disclosure.
 */

import { useEffect, useId, useRef, useState, type RefObject } from 'react';
import { AlertTriangle, CheckCircle2, ChevronDown, ChevronRight, Copy, Download, ShieldCheck } from 'lucide-react';
import {
  decisionTargets,
  firingEvidence,
  firingPeriod,
  firingMethods,
  firingTitle,
  nextSteps,
  type HistoryGroup,
  type NextStepId,
  type PeriodEstimate,
} from '../lib/monitor/alert-rules';
import { recordNumber, type AuditRecord, type AuditVerification } from '../lib/monitor/audit-log';
import { checkAuditAnchor, verifyAuditFile, type AuditFileCheck } from '../lib/monitor/audit-check';
import { ReasonNeedsConfirmation, STOP_DECISIONS, decisionLabel, type StopDecision, type StopRuleEntry } from '../lib/monitor/stop-rules';
import type { PhiWarning } from '../lib/benchmark/network-log';
import { IDENTIFIER_CHECK_NOTE, NO_IDENTIFIERS_HINT, identifierKinds } from '../lib/ui/identifiers';
import { count, formatLocalMinute } from '../lib/ui/format';
import { Button } from './ui/Button';
import { FilePicker } from './ui/FilePicker';
import { Tag } from './ui/Tag';
import { Term } from './ui/Term';

const FIELD =
  'rounded-sm border border-line-control bg-raised px-2 text-body-sm text-fg hover:border-muted';

/** When it happened, in local time, the same way as Home's alert card. */
const minute = formatLocalMinute;

/** A full SHA-256 the user can select or copy, to write down or compare. */
function HashWithCopy({ hash, testId }: { hash: string; testId: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <code data-testid={testId} className="select-all break-all font-mono">
        {hash}
      </code>
      <Button
        size="sm"
        variant="ghost"
        onClick={() =>
          void navigator.clipboard
            ?.writeText(hash)
            .then(() => setCopied(true))
            .catch(() => undefined)
        }
      >
        <Copy className="h-3 w-3" aria-hidden />
        {copied ? 'Copied' : 'Copy'}
      </Button>
    </div>
  );
}

/** What to do after a firing (UX spec §8.2), handled by the panel that holds the records. */
export interface FiringActions {
  /** Open the exams behind it (Agreement, that period only), or Inputs. */
  onStep(step: Exclude<NextStepId, 'compare-before'>, entry: StopRuleEntry): void;
  /** The firing's periods next to as many periods just before, or null when there are none to compare. */
  compare(entry: StopRuleEntry): { metric: string; before: PeriodEstimate; fired: PeriodEstimate } | null;
  /** Exam records are loaded: the steps that read them can be offered. */
  records: boolean;
}

const f3 = (n: number) => (Number.isFinite(n) ? n.toFixed(3) : 'n/a');
const estimateText = (e: PeriodEstimate) => `${e.label}: ${f3(e.estimate)} (${f3(e.low)}–${f3(e.high)}), ${e.x} of ${e.n}`;

/** Record one decision for each firing in `rules` (one audit record each). */
export type OnDecide = (rules: StopRuleEntry[], decision: StopDecision, reason: string, identifiersConfirmed?: boolean) => Promise<void>;

/**
 * The decision form: one decision and one reason, for one firing or for every
 * waiting firing of a rule ("Decide all 4"). Nothing is chosen at first: for a
 * stop rule, carrying on is a choice the person makes, not a default. The
 * reason is checked for identifiers once before anything is logged.
 */
function DecisionForm({
  targets,
  name,
  submitLabel,
  decidedBy,
  onDecide,
  onDone,
}: {
  targets: StopRuleEntry[];
  /** What is being decided, for the fields' accessible names. */
  name: string;
  submitLabel: string;
  decidedBy: string;
  onDecide: OnDecide;
  onDone: () => void;
}) {
  const [decision, setDecision] = useState<StopDecision | ''>('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  /** The reason looked like it holds an identifier: shown until confirmed or edited. */
  const [flagged, setFlagged] = useState<PhiWarning[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const hintId = useId();
  // The form opens from a button that goes away: focus moves into it.
  const first = useRef<HTMLSelectElement>(null);
  useEffect(() => first.current?.focus(), []);

  async function submit(identifiersConfirmed: boolean) {
    if (!decision || !reason.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onDecide(targets, decision, reason, identifiersConfirmed);
      setReason('');
      setFlagged(null);
      onDone();
    } catch (e) {
      if (e instanceof ReasonNeedsConfirmation) setFlagged(e.warnings);
      else setError(`Could not record the decision: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      className="mt-1 space-y-1 border-l border-line pl-2"
      onSubmit={(e) => {
        e.preventDefault();
        void submit(false);
      }}
    >
      <div className="flex flex-wrap items-center gap-2">
        <label className="inline-flex items-center gap-1">
          Decision
          <select
            ref={first}
            aria-label={`Decision for ${name}`}
            value={decision}
            required
            onChange={(e) => setDecision(e.target.value as StopDecision | '')}
            className={`${FIELD} h-7`}
          >
            <option value="" disabled>
              Choose…
            </option>
            {STOP_DECISIONS.map((d) => (
              <option key={d.value} value={d.value}>
                {d.label}
              </option>
            ))}
          </select>
        </label>
        <span className="text-subtle">Decided by {decidedBy}</span>
      </div>
      <textarea
        aria-label={`Reason for ${name}`}
        placeholder="Reason (required): what you checked and why"
        value={reason}
        onChange={(e) => {
          setReason(e.target.value);
          setFlagged(null);
        }}
        rows={2}
        aria-describedby={hintId}
        className={`${FIELD} block w-full py-1`}
      />
      <div id={hintId} className="text-subtle">
        {NO_IDENTIFIERS_HINT} The reason goes into the audit log. Changes to it can be detected. {IDENTIFIER_CHECK_NOTE}
      </div>
      {flagged && (
        <div role="alert" className="space-y-1 text-warning">
          <div>
            The reason looks like it contains {identifierKinds(flagged)} (for example {flagged.map((w) => w.sample).slice(0, 3).join(', ')}).
            Edit it, or record it as it is.
          </div>
          <Button size="sm" variant="outline" disabled={!decision || busy} onClick={() => void submit(true)}>
            Record anyway
          </Button>
        </div>
      )}
      {error && (
        <div role="alert" className="text-danger">
          {error}
        </div>
      )}
      <div className="flex gap-2">
        <Button size="sm" variant="outline" type="submit" disabled={!decision || !reason.trim() || busy}>
          {submitLabel}
        </Button>
        <Button size="sm" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/** Return focus to `ref` once `open` goes from true to false. */
function useFocusBack(open: boolean, ref: RefObject<HTMLElement | null>, fallback?: RefObject<HTMLElement | null>) {
  const opened = useRef(false);
  useEffect(() => {
    if (open) opened.current = true;
    else if (opened.current) {
      opened.current = false;
      (ref.current ?? fallback?.current)?.focus();
    }
  }, [open, ref, fallback]);
}

/**
 * What a firing is based on, always shown under its heading: the evidence
 * (each period with x/n, or the check's line), the rule or test it crossed and
 * the dates of the exams, kept apart from when TAMIAS noticed it.
 */
function FiringEvidenceList({ rule }: { rule: StopRuleEntry }) {
  const e = firingEvidence(rule.trigger);
  const methods = firingMethods(rule.trigger);
  return (
    <dl data-testid="firing-evidence" className="grid grid-cols-[auto_1fr] gap-x-2 text-caption">
      {methods.length > 0 && (
        <>
          <dt className="text-subtle">Method</dt>
          <dd className="break-words text-muted">
            {methods.map((m, i) => (
              <span key={m.term}>
                {i > 0 && ', '}
                <Term id={m.term}>{m.text}</Term>
              </span>
            ))}
          </dd>
        </>
      )}
      <dt className="text-subtle">Evidence</dt>
      <dd className="break-words tabular-nums text-fg">{e.evidence}</dd>
      <dt className="text-subtle">{e.limitLabel}</dt>
      <dd className="break-words tabular-nums text-muted">{e.limit}</dd>
      <dt className="text-subtle">Data</dt>
      <dd className="break-words tabular-nums text-muted">{e.data}</dd>
    </dl>
  );
}

/**
 * One firing: status, what fired and when TAMIAS detected it, then what it is
 * based on. The model and every decision sit behind a disclosure.
 */
function FiringItem({ rule, decidedBy, onDecide, actions }: { rule: StopRuleEntry; decidedBy: string; onDecide: OnDecide; actions: FiringActions }) {
  const [open, setOpen] = useState(false);
  const [comparing, setComparing] = useState(false);
  const compareId = useId();
  const detailsId = useId();
  const [deciding, setDeciding] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  useFocusBack(deciding, toggle);
  const t = rule.trigger;
  const pending = rule.status === 'pending';
  const title = firingTitle(t);
  const period = firingPeriod(t);
  const steps = nextSteps(t, { records: actions.records });
  const compared = comparing ? actions.compare(rule) : null;
  return (
    <li className="border-t border-line py-1.5" data-testid="stop-rule">
      <div className="flex flex-wrap items-start gap-x-2 gap-y-1">
        <div className="min-w-0 flex-1">
          {/* The same disclosure as the rule groups: a chevron button. */}
          <Button
            variant="ghost"
            size="xs"
            aria-expanded={open}
            aria-controls={detailsId}
            onClick={() => setOpen((o) => !o)}
            className="-ml-1.5 h-auto min-h-6 whitespace-normal py-0.5 text-left"
          >
            {open ? <ChevronDown aria-hidden /> : <ChevronRight aria-hidden />}
            <span>
              <span className={pending ? 'font-medium text-danger' : 'font-medium text-fg'}>{decisionLabel(rule.status)}</span>{' '}
              <span className="ml-1 font-normal text-fg">{title}</span>{' '}
              {t.severity === 'warning' && <Tag className="ml-0.5 align-middle">Early warning</Tag>}{' '}
              <span className="ml-1 font-normal text-subtle">
                {period ? `${period}, ` : ''}found {minute(rule.raisedAt)}
              </span>
            </span>
          </Button>
          <div className="mt-0.5 pl-6">
            <FiringEvidenceList rule={rule} />
          </div>
          <div id={detailsId} hidden={!open} className="mt-1 space-y-0.5 pl-6">
            {steps.length > 0 && (
              <div className="flex flex-wrap items-center gap-x-1 gap-y-0.5">
                <span className="text-subtle">Next:</span>
                {steps.map((step) =>
                  step.id === 'compare-before' ? (
                    <Button
                      key={step.id}
                      size="xs"
                      variant="ghost"
                      aria-expanded={comparing}
                      aria-controls={comparing ? compareId : undefined}
                      onClick={() => setComparing((v) => !v)}
                    >
                      {step.label}
                    </Button>
                  ) : (
                    <Button key={step.id} size="xs" variant="ghost" onClick={() => actions.onStep(step.id as Exclude<NextStepId, 'compare-before'>, rule)}>
                      {step.label}
                    </Button>
                  )
                )}
              </div>
            )}
            {comparing && (
              <p id={compareId} data-testid="firing-compare" className="break-words tabular-nums text-fg">
                {compared
                  ? `${compared.metric}, ${estimateText(compared.before)}; ${estimateText(compared.fired)}. Pooled over each period, with the 95% range.`
                  : 'No exams in the periods just before, so there is nothing to compare.'}
              </p>
            )}
            <div className="text-subtle">
              Model {t.models.map((m) => `${m.model} ${m.swVersion}`).join(', ') || 'unknown'}
              {t.encoder ? `; computed with ${t.encoder.model} ${t.encoder.swVersion}` : ''}.
            </div>
            {rule.decisions.length > 0 && (
              <ul className="space-y-0.5">
                {rule.decisions.map((d) => (
                  <li key={d.seq} className="break-words">
                    <span className="font-medium">{decisionLabel(d.decision)}</span> by {d.decidedBy}, {minute(d.at)}: {d.reason}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
        {!deciding && (
          <Button ref={toggle} size="xs" variant="ghost" onClick={() => setDeciding(true)} aria-label={`${pending ? 'Record decision' : 'Change decision'}: ${title}`}>
            {pending ? 'Record decision' : 'Change decision'}
          </Button>
        )}
      </div>
      {/* The latest decision stays readable without opening the details. */}
      {!pending && rule.decisions.length > 0 && (
        <div className="break-words pl-4 text-subtle">
          {decisionLabel(rule.decisions.at(-1)!.decision)} by {rule.decisions.at(-1)!.decidedBy}: {rule.decisions.at(-1)!.reason}
        </div>
      )}
      {deciding && (
        <DecisionForm
          targets={[rule]}
          name={`stop rule ${rule.seq}`}
          submitLabel="Record decision"
          decidedBy={decidedBy}
          onDecide={onDecide}
          onDone={() => setDeciding(false)}
        />
      )}
    </li>
  );
}

/**
 * One rule's firings: a header line ("AI output drift · 4 waiting · newest
 * …"), "Decide all 4" for the waiting ones, and the firings behind a toggle.
 */
function HistoryGroupItem({
  group,
  decidedBy,
  onDecide,
  actions,
  decideNow,
}: {
  group: HistoryGroup;
  decidedBy: string;
  onDecide: OnDecide;
  actions: FiringActions;
  /** Home's Decide asked for this group (a new number each time): open it with its decision form in focus. */
  decideNow: number | null;
}) {
  const [open, setOpen] = useState(false);
  const itemRef = useRef<HTMLLIElement>(null);
  const [deciding, setDeciding] = useState(false);
  const decideRef = useRef<HTMLButtonElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  // After "Decide all" the button is gone: focus goes to the group's toggle.
  useFocusBack(deciding, decideRef, toggleRef);
  const listId = useId();
  const waiting = group.entries.filter((e) => e.status === 'pending');
  const n = group.entries.length;
  const decideLabel = waiting.length === 1 ? 'Record decision' : `Decide all ${waiting.length}`;
  // The firings shown when the form opened: one that arrives meanwhile is not decided unseen.
  const [snapshot, setSnapshot] = useState<StopRuleEntry[]>([]);
  const targets = decisionTargets(snapshot, group.entries);
  const submitLabel = snapshot.length === 1 ? 'Record decision' : `Decide all ${snapshot.length}`;
  const newestPeriod = firingPeriod(group.entries[0]!.trigger);
  useEffect(() => {
    if (decideNow === null) return;
    setOpen(true);
    const waitingNow = group.entries.filter((e) => e.status === 'pending');
    if (waitingNow.length) {
      // The form focuses its decision on mount.
      setSnapshot(waitingNow);
      setDeciding(true);
    } else toggleRef.current?.focus();
    itemRef.current?.scrollIntoView?.({ block: 'center' });
    // Once, when Home's request arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [decideNow]);
  return (
    <li ref={itemRef} data-testid="stop-rule-group" data-group={group.id} className="border-t border-line py-2">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <Button
          ref={toggleRef}
          variant="ghost"
          size="xs"
          aria-expanded={open}
          aria-controls={listId}
          onClick={() => setOpen((o) => !o)}
          className="-ml-1.5"
        >
          {open ? <ChevronDown aria-hidden /> : <ChevronRight aria-hidden />}
          <span className="font-medium text-fg">{group.name}</span>
          {group.removed && <span className="text-subtle">(rule removed)</span>}
        </Button>
        <span className="text-body-sm text-muted">
          {waiting.length > 0 ? <span className="text-danger">{waiting.length} waiting</span> : 'all decided'}
          {' · '}
          {count(n, 'firing')} · newest {newestPeriod ? `${newestPeriod}, ` : ''}found {minute(group.entries[0]!.raisedAt)}
        </span>
        {waiting.length > 0 && !deciding && (
          <Button
            ref={decideRef}
            size="sm"
            variant="outline"
            className="ml-auto"
            onClick={() => {
              setSnapshot(waiting);
              setDeciding(true);
              // What each firing is based on is listed below the form.
              setOpen(true);
            }}
          >
            {decideLabel}
          </Button>
        )}
      </div>
      {deciding && (
        <DecisionForm
          targets={targets}
          name={`${group.name}, ${count(snapshot.length, 'waiting firing')}`}
          submitLabel={submitLabel}
          decidedBy={decidedBy}
          onDecide={onDecide}
          onDone={() => setDeciding(false)}
        />
      )}
      <ul id={listId} hidden={!open} className="mt-1">
        {group.entries.map((r) => (
          <FiringItem key={r.seq} rule={r} decidedBy={decidedBy} onDecide={onDecide} actions={actions} />
        ))}
      </ul>
    </li>
  );
}

/**
 * Every stop-rule firing, grouped by the rule that opened it, the group with
 * the newest firing first. A group decides all its waiting firings at once
 * (one audit record each, same reason) or one at a time.
 */
export function StopRuleHistory({
  groups,
  decidedBy,
  onDecide,
  actions,
  decideGroup,
}: {
  groups: HistoryGroup[];
  decidedBy: string;
  onDecide: OnDecide;
  actions: FiringActions;
  /** The group Home's Decide asked for, with the request's number. */
  decideGroup: { id: string; request: number } | null;
}) {
  const total = groups.reduce((n, g) => n + g.entries.length, 0);
  const pending = groups.reduce((n, g) => n + g.pending, 0);
  const id = useId();
  return (
    <section data-testid="monitoring-stop-rules" aria-labelledby={id} className="space-y-1 text-caption">
      <h2 id={id} className="text-title font-semibold text-fg">
        History
      </h2>
      <p data-testid="stop-rules-count" className="text-body-sm text-muted">
        {count(total, 'firing')}, {pending} waiting for a decision. The decision, its reason and who decided go into the audit log.
      </p>
      {groups.length === 0 ? (
        <div className="text-body-sm text-subtle">No stop rule has fired.</div>
      ) : (
        <ul className="text-body-sm">
          {groups.map((g) => (
            <HistoryGroupItem key={g.id} group={g} decidedBy={decidedBy} onDecide={onDecide} actions={actions} decideNow={decideGroup?.id === g.id ? decideGroup.request : null} />
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * The audit log, collapsed to its status line ("57 records, hash chain
 * intact"); the head hash, export and the checks sit behind one disclosure.
 * Hidden until the log has a record. Settings › Activity log links here.
 */
export function AuditLogSection({
  log,
  verification,
  persistent,
  onExport,
  open,
  onOpenChange,
  headingRef,
}: {
  log: AuditRecord[] | null;
  verification: AuditVerification | null;
  persistent: boolean;
  onExport: () => void;
  /** The details are shown; kept by the panel so they stay open across tabs. */
  open: boolean;
  onOpenChange(open: boolean): void;
  headingRef?: RefObject<HTMLHeadingElement>;
}) {
  const [anchorText, setAnchorText] = useState('');
  const [anchorResult, setAnchorResult] = useState<string | null>(null);
  const head = verification?.head ?? null;
  const detailsId = useId();

  const [fileCheck, setFileCheck] = useState<(AuditFileCheck & { name: string }) | null>(null);

  async function checkAnchor() {
    if (!log) return;
    setAnchorResult(await checkAuditAnchor(log, anchorText));
  }

  async function checkFile(file: File | undefined) {
    setFileCheck(null);
    if (!file) return;
    try {
      setFileCheck({ name: file.name, ...(await verifyAuditFile(await file.text())) });
    } catch (e) {
      setFileCheck({ name: file.name, ok: false, message: `Could not read the file: ${(e as Error).message}.` });
    }
  }

  // Nothing to show until there is a record (UX spec §8.1).
  if (!log || log.length === 0 || !verification) return null;
  return (
    <section data-testid="monitoring-audit" aria-labelledby="monitor-audit-title" className="space-y-1 text-caption">
      <h2 id="monitor-audit-title" ref={headingRef} tabIndex={-1} className="text-title font-semibold text-fg outline-none">
        Audit log
      </h2>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <div className="flex items-start gap-1">
          {verification.ok ? (
            <CheckCircle2 className="mt-0.5 h-3 w-3 shrink-0 text-success" aria-hidden />
          ) : (
            <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0 text-danger" aria-hidden />
          )}
          <span data-testid="audit-status" className={verification.ok ? '' : 'text-danger'}>
            {verification.ok
              ? `${count(log.length, 'record')}, hash chain intact.`
              : `Hash chain broken at record ${recordNumber(verification.broken?.index ?? 0)}: ${verification.broken?.message}.`}
          </span>
        </div>
        <Button size="xs" variant="ghost" aria-expanded={open} aria-controls={detailsId} onClick={() => onOpenChange(!open)}>
          {open ? <ChevronDown aria-hidden /> : <ChevronRight aria-hidden />}
          Export and verify
        </Button>
      </div>
      {!persistent && <div className="text-warning">This window cannot keep data: the audit log lasts until it is closed.</div>}
      <div id={detailsId} hidden={!open} className="space-y-1 pl-1">
          {head && (
            <div className="space-y-0.5">
              <div className="text-subtle">
                Head (record {recordNumber(head.seq)}). Write this down or sign it outside TAMIAS: a local chain shows edits in the middle,
                but someone who can write this browser's storage could rewrite the whole chain.
              </div>
              <HashWithCopy hash={head.hash} testId="audit-head-hash" />
            </div>
          )}
          <div>
            <Button
              size="sm"
              variant="outline"
              onClick={onExport}
              title="Saves the log as a file, one record per line (NDJSON)"
            >
              <Download className="h-3 w-3" aria-hidden />
              Export audit log
            </Button>
          </div>
          <details data-testid="audit-check" className="pt-1">
            <summary className="cursor-pointer text-body-sm text-muted">Check a recorded head or an exported log</summary>
            <div className="mt-1 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <input
                  aria-label="Recorded head hash"
                  placeholder="Recorded head hash"
                  value={anchorText}
                  onChange={(e) => {
                    setAnchorText(e.target.value);
                    setAnchorResult(null);
                  }}
                  className={`${FIELD} h-7 w-72 font-mono`}
                />
                <Button size="sm" variant="ghost" disabled={!anchorText.trim()} onClick={() => void checkAnchor()}>
                  <ShieldCheck className="h-3 w-3" aria-hidden />
                  Check
                </Button>
              </div>
              {anchorResult && <div data-testid="audit-anchor-result">{anchorResult}</div>}
              <FilePicker
                label="Verify an exported audit log file"
                help="Checks the file's hash chain on this device; nothing is imported."
                accept=".ndjson,.jsonl,.json,.txt,application/x-ndjson"
                onFiles={(f) => void checkFile(f[0])}
                testId="audit-file-input"
                className="pt-1"
              />
              {fileCheck && (
                <div role="status" data-testid="audit-file-result" className="flex items-start gap-1">
                  {fileCheck.ok ? (
                    <CheckCircle2 className="mt-0.5 h-3 w-3 shrink-0 text-success" aria-hidden />
                  ) : (
                    <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0 text-danger" aria-hidden />
                  )}
                  <div className="min-w-0 space-y-0.5">
                    <div className={fileCheck.ok ? '' : 'text-danger'}>
                      {fileCheck.name}: {fileCheck.message}
                    </div>
                    {fileCheck.headHash && <HashWithCopy hash={fileCheck.headHash} testId="audit-file-head-hash" />}
                  </div>
                </div>
              )}
            </div>
          </details>
      </div>
    </section>
  );
}
