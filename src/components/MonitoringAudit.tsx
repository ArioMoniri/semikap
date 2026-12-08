/**
 * Monitor › Alerts parts for the audit log: the history of stop-rule firings
 * (each waits for a person's decision) and the audit log summary with its
 * head hash, export, a check against a head hash written down earlier and a
 * check of an exported audit log file.
 */

import { useEffect, useId, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Copy, Download, ShieldCheck } from 'lucide-react';
import { recordNumber, type AuditRecord, type AuditVerification } from '../lib/monitor/audit-log';
import { checkAuditAnchor, verifyAuditFile, type AuditFileCheck } from '../lib/monitor/audit-check';
import { ReasonNeedsConfirmation, STOP_DECISIONS, comparedText, decisionLabel, type StopDecision, type StopRuleEntry } from '../lib/monitor/stop-rules';
import type { PhiWarning } from '../lib/benchmark/network-log';
import { IDENTIFIER_CHECK_NOTE, NO_IDENTIFIERS_HINT, identifierKinds } from '../lib/ui/identifiers';
import { count } from '../lib/ui/format';
import { Button } from './ui/Button';
import { FilePicker } from './ui/FilePicker';

const FIELD =
  'rounded-sm border border-line-control bg-raised px-2 text-body-sm text-fg hover:border-muted';

function day(s: string | undefined): string {
  return s ? s.slice(0, 10) : '?';
}

function minute(s: string): string {
  return s.slice(0, 16).replace('T', ' ');
}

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

type OnDecide = (rule: StopRuleEntry, decision: StopDecision, reason: string, identifiersConfirmed?: boolean) => Promise<void>;

function DecisionForm({
  rule,
  decidedBy,
  onDecide,
  onCancel,
}: {
  rule: StopRuleEntry;
  decidedBy: string;
  onDecide: OnDecide;
  onCancel: () => void;
}) {
  const [decision, setDecision] = useState<StopDecision>('continue');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  /** The reason looked like it holds an identifier: shown until confirmed or edited. */
  const [flagged, setFlagged] = useState<PhiWarning[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The form opens from a button that goes away: focus moves into it.
  const first = useRef<HTMLSelectElement>(null);
  useEffect(() => first.current?.focus(), []);

  async function submit(identifiersConfirmed: boolean) {
    if (!reason.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onDecide(rule, decision, reason, identifiersConfirmed);
      setReason('');
      setFlagged(null);
      onCancel();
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
            aria-label={`Decision for stop rule ${rule.seq}`}
            value={decision}
            onChange={(e) => setDecision(e.target.value as StopDecision)}
            className={`${FIELD} h-7`}
          >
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
        aria-label={`Reason for stop rule ${rule.seq}`}
        placeholder="Reason (required): what you checked and why"
        value={reason}
        onChange={(e) => {
          setReason(e.target.value);
          setFlagged(null);
        }}
        rows={2}
        aria-describedby={`stop-rule-${rule.seq}-hint`}
        className={`${FIELD} block w-full py-1`}
      />
      <div id={`stop-rule-${rule.seq}-hint`} className="text-subtle">
        {NO_IDENTIFIERS_HINT} The reason goes into the audit log, which cannot be edited. {IDENTIFIER_CHECK_NOTE}
      </div>
      {flagged && (
        <div role="alert" className="space-y-1 text-warning">
          <div>
            The reason looks like it contains {identifierKinds(flagged)} (for example {flagged.map((w) => w.sample).slice(0, 3).join(', ')}).
            Edit it, or record it as it is.
          </div>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void submit(true)}>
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
        <Button size="sm" variant="outline" type="submit" disabled={!reason.trim() || busy}>
          Record decision
        </Button>
        <Button size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function StopRuleItem({ rule, decidedBy, onDecide }: { rule: StopRuleEntry; decidedBy: string; onDecide: OnDecide }) {
  const [deciding, setDeciding] = useState(false);
  // When the form closes, focus goes back to the button that opened it.
  const toggle = useRef<HTMLButtonElement>(null);
  const opened = useRef(false);
  useEffect(() => {
    if (deciding) opened.current = true;
    else if (opened.current) toggle.current?.focus();
  }, [deciding]);
  const t = rule.trigger;
  const where = [t.field, t.stratum, t.direction].filter(Boolean).join(', ');
  const w = t.window;
  const pending = rule.status === 'pending';
  // A rule a person added compares with a threshold, not with a baseline window.
  const baseline = w.baseline.n > 0 ? `Baseline ${count(w.baseline.n, 'exam')} (${day(w.baseline.from)} to ${day(w.baseline.to)}), monitoring` : 'Exams';
  return (
    <li className="border-t border-line py-2" data-testid="stop-rule">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <span className={pending ? 'font-medium text-danger' : 'font-medium text-fg'}>{decisionLabel(rule.status)}</span>
        <span className="font-medium text-fg">
          {t.ruleLabel} ({t.layer}
          {where ? `: ${where}` : ''})
        </span>
        <span className="text-subtle">fired {minute(rule.raisedAt)}</span>
      </div>
      <div className="text-subtle">
        {comparedText(t)}
        {t.onsetAt ? `, onset ${day(t.onsetAt)}` : ''}. {baseline} {count(w.monitoring.n, 'exam')} ({day(w.monitoring.from)} to{' '}
        {day(w.monitoring.to)}). Model {t.models.map((m) => `${m.model} ${m.swVersion}`).join(', ') || 'unknown'}
        {t.encoder ? `; computed with ${t.encoder.model} ${t.encoder.swVersion}` : ''}.
      </div>
      <div className="break-words">{t.message}</div>
      {rule.decisions.length > 0 && (
        <ul className="mt-0.5 space-y-0.5">
          {rule.decisions.map((d) => (
            <li key={d.seq} className="break-words">
              <span className="font-medium">{decisionLabel(d.decision)}</span> by {d.decidedBy}, {minute(d.at)}: {d.reason}
            </li>
          ))}
        </ul>
      )}
      {deciding ? (
        <DecisionForm rule={rule} decidedBy={decidedBy} onDecide={onDecide} onCancel={() => setDeciding(false)} />
      ) : (
        <Button ref={toggle} size="sm" variant={pending ? 'outline' : 'ghost'} className="mt-1" onClick={() => setDeciding(true)}>
          {pending ? 'Record decision' : 'Change decision'}
        </Button>
      )}
    </li>
  );
}

/**
 * Every stop-rule firing, newest first. Each one waiting for a decision has
 * a "Record decision" button that opens its form in place, one row at a time
 * rather than a stack of forms.
 */
export function StopRuleList({ rules, decidedBy, onDecide }: { rules: StopRuleEntry[]; decidedBy: string; onDecide: OnDecide }) {
  const pending = rules.filter((r) => r.status === 'pending').length;
  const id = useId();
  return (
    <section data-testid="monitoring-stop-rules" aria-labelledby={id} className="space-y-1 text-caption">
      <h2 id={id} className="text-title font-semibold text-fg">
        History
      </h2>
      <p data-testid="stop-rules-count" className="text-body-sm text-muted">
        {count(rules.length, 'firing')}, {pending} waiting for a decision. The decision, its reason and who decided go into the audit
        log.
      </p>
      {rules.length === 0 ? (
        <div className="text-body-sm text-subtle">No stop rule has fired.</div>
      ) : (
        <ul>
          {[...rules].reverse().map((r) => (
            <StopRuleItem key={r.seq} rule={r} decidedBy={decidedBy} onDecide={onDecide} />
          ))}
        </ul>
      )}
    </section>
  );
}

/** Audit log summary: chain status, head hash, export, and a check against a recorded head. */
export function AuditLogSection({
  log,
  verification,
  persistent,
  onExport,
}: {
  log: AuditRecord[] | null;
  verification: AuditVerification | null;
  persistent: boolean;
  onExport: () => void;
}) {
  const [anchorText, setAnchorText] = useState('');
  const [anchorResult, setAnchorResult] = useState<string | null>(null);
  const head = verification?.head ?? null;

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

  return (
    <section data-testid="monitoring-audit" aria-labelledby="monitor-audit-title" className="space-y-1 text-caption">
      <h2 id="monitor-audit-title" className="text-title font-semibold text-fg">
        Audit log
      </h2>
      {!log || !verification ? (
        <div className="text-subtle">Reading the audit log…</div>
      ) : (
        <>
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
          {head && (
            <div className="space-y-0.5">
              <div className="text-subtle">
                Head (record {recordNumber(head.seq)}). Write this down or sign it outside TAMIAS: a local chain shows edits in the middle,
                but someone who can write this browser's storage could rewrite the whole chain.
              </div>
              <HashWithCopy hash={head.hash} testId="audit-head-hash" />
            </div>
          )}
          {!persistent && <div className="text-warning">This window cannot keep data: the audit log lasts until it is closed.</div>}
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="outline" onClick={onExport}>
              <Download className="h-3 w-3" aria-hidden />
              Export audit log (NDJSON)
            </Button>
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
        </>
      )}
    </section>
  );
}
