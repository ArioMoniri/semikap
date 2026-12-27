/**
 * Evaluate › Product evaluation, after the data checks (#258 P2): the
 * analysis plan, its lock, the results gate and amendments.
 *
 * - Draft: the plan form and the pre-lock integrity view (the data checks,
 *   what is still missing, and the data fingerprint). The lock button shows
 *   only when nothing is missing; until then a checklist says what is.
 * - Locked: the versions with their hashes, "Open results" (records
 *   `results.opened` the first time), "Amend the plan" (a new version with a
 *   written reason), and the study's audit chain.
 * - No result component renders before the results are opened
 *   (`resultsVisible`); the results themselves come from the results engine
 *   (#258 S2), which is not in this build: a placeholder stands in.
 *
 * Every change goes through the profile's study store, so a reload keeps it.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Copy, Lock } from 'lucide-react';
import type { AuditRecord } from '../../lib/monitor/audit-log';
import { importFingerprint, planProductsFromImport } from '../../lib/plan/from-import';
import { dataSha256, type DataFingerprint } from '../../lib/plan/fingerprint';
import { preLockChecklist, resultsView, resultsVisible, studyPhase } from '../../lib/plan/gate';
import { MIN_REASON_LENGTH, NewStudyRequiredError } from '../../lib/plan/lock';
import { draftPlan, type AnalysisPlan } from '../../lib/plan/plan';
import { BuildChangedError, headVersion, versionStatus, type Study, type StudyContext } from '../../lib/plan/study';
import { loadStudyChecks, saveStudyChecks, type StudyChecks } from '../../lib/state/study-checks';
import { studyStore } from '../../lib/state/study-store';
import { STATS_MODULE_VERSION } from '../../lib/stats/version';
import type { SameExamsReport, StudyFileHash } from '../../lib/study/import';
import { count, formatLocalMinute } from '../../lib/ui/format';
import { getProfile } from '../../lib/workspace/profiles';
import { Button } from '../ui/Button';
import { ConfirmDialog } from '../ui/Dialog';
import { Field } from '../ui/Input';
import { InlineMessage } from '../ui/Panel';
import { Table, Td, Th, THead, Tr } from '../ui/Table';
import { PlanEditor } from './PlanEditor';
import { StudyResults } from './results/StudyResults';
import { StudyBlock } from './StudyBlock';

/** The import the page holds now: file hashes and the same-exams report. */
export interface LiveImport {
  files: StudyFileHash[];
  report: SameExamsReport;
}

const KIND_WORDS: Record<string, string> = {
  'plan.created': 'Study started',
  'plan.locked': 'Plan locked',
  'results.opened': 'Results opened',
  'plan.amended': 'Plan amended',
  'study.superseded': 'A following study was started',
  'study.tombstoned': 'Study set aside',
  'review.decided': 'Review decision',
  export: 'Exported',
};

function context(profileId: string): StudyContext {
  return { actor: getProfile(profileId)?.name ?? 'Local profile', appVersion: __APP_VERSION__, statsVersion: STATS_MODULE_VERSION };
}

function HashLine({ label, hash, testId }: { label: string; hash: string; testId: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex flex-wrap items-center gap-2 text-body-sm">
      <span className="text-muted">{label}</span>
      <code data-testid={testId} className="select-all break-all font-mono text-caption text-fg">
        {hash}
      </code>
      <Button
        size="xs"
        variant="ghost"
        aria-label={`Copy ${label.toLowerCase()}`}
        onClick={() =>
          void navigator.clipboard
            ?.writeText(hash)
            .then(() => setCopied(true))
            .catch(() => undefined)
        }
      >
        <Copy /> {copied ? 'Copied' : 'Copy'}
      </Button>
    </div>
  );
}

/** The data checks as saved: counts only. */
function ChecksSummary({ report, checkedAt, live }: { report: SameExamsReport; checkedAt: string; live: boolean }) {
  return (
    <dl className="grid gap-x-6 gap-y-1 text-body-sm sm:grid-cols-[auto_1fr]" data-testid="plan-integrity">
      <dt className="text-muted">Data</dt>
      <dd className="text-fg tabular-nums">
        {count(report.exams, 'exam')}, {count(report.patients, 'patient')}; {report.sameExams} of {report.exams} with an output from every product
      </dd>
      <dt className="text-muted">Reference</dt>
      <dd className="text-fg tabular-nums">
        {report.reference.positive} positive, {report.reference.negative} negative, {report.reference.notKnown} not known
      </dd>
      <dt className="text-muted">Checked</dt>
      <dd className="text-fg">{live ? 'Now, from the files above' : `${formatLocalMinute(checkedAt)}, files not loaded again`}</dd>
    </dl>
  );
}

function AuditChain({ records }: { records: readonly AuditRecord[] }) {
  return (
    <details className="rounded-sm border border-line" data-testid="study-audit">
      <summary className="cursor-pointer px-3 py-2 text-body-sm text-fg">Audit chain ({count(records.length, 'record')})</summary>
      <div className="border-t border-line p-3">
        <Table aria-label="Audit chain">
          <THead>
            <Tr>
              <Th numeric>#</Th>
              <Th>Event</Th>
              <Th>When</Th>
              <Th>By</Th>
              <Th>Record hash</Th>
            </Tr>
          </THead>
          <tbody>
            {records.map((r) => (
              <Tr key={r.seq} data-kind={r.kind}>
                <Td numeric>{r.seq + 1}</Td>
                <Td>
                  {KIND_WORDS[r.kind] ?? r.kind}
                  {typeof r.data.version === 'number' ? ` (version ${r.data.version})` : ''} <code className="font-mono text-caption text-subtle">{r.kind}</code>
                </Td>
                <Td>{formatLocalMinute(r.ts)}</Td>
                <Td>{r.actor}</Td>
                <Td className="font-mono text-caption">{r.hash.slice(0, 16)}</Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      </div>
    </details>
  );
}

/** Lines of the version list: what each version is, in decision 1's words. */
function Versions({ study }: { study: Study }) {
  const status = versionStatus(study);
  return (
    <ol className="space-y-2" data-testid="plan-versions">
      {study.versions.map((v, i) => {
        const s = status[i]!;
        return (
          <li key={v.version} className="rounded-sm border border-line bg-raised p-2 text-body-sm" data-version={v.version}>
            <div className="flex flex-wrap items-baseline gap-x-3">
              <span className="font-medium text-fg">Version {v.version}</span>
              <span className={s.amendedAfterResultsOpened ? 'text-danger' : 'text-muted'}>
                {s.amendedAfterResultsOpened ? 'Amended after results were seen' : v.version === 1 ? 'Locked' : 'Amended before results were seen'}
                {v.classification === 'administrative' ? ' (administrative: no analysis setting changed)' : ''}
              </span>
              <span className="text-subtle">{formatLocalMinute(v.lockedAt)}</span>
              {s.primary && <span className="text-fg">Primary</span>}
            </div>
            {v.reason && <p className="text-muted">Reason: {v.reason}</p>}
            {v.changedFields.length > 0 && <p className="text-subtle">Changed: {v.changedFields.join(', ')}</p>}
            <p className="break-all font-mono text-caption text-subtle">Lock {v.lockSha256}</p>
          </li>
        );
      })}
    </ol>
  );
}

/** The amendment form: the plan as locked, a reason, and the refusal when the change needs a new study. */
function Amendment({
  study,
  profileId,
  onDone,
  onCancel,
}: {
  study: Study;
  profileId: string;
  onDone(s: Study): void;
  onCancel(): void;
}) {
  const head = headVersion(study)!;
  const [plan, setPlan] = useState<AnalysisPlan>(() => structuredClone(head.plan));
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [newStudy, setNewStudy] = useState(false);
  const [busy, setBusy] = useState(false);
  const after = studyPhase(study) === 'results-open';

  async function save() {
    setBusy(true);
    setError(null);
    setNewStudy(false);
    try {
      onDone(await studyStore().amend(profileId, study.id, { plan, reason }, context(profileId)));
    } catch (e) {
      setError((e as Error).message);
      setNewStudy(e instanceof NewStudyRequiredError);
    } finally {
      setBusy(false);
    }
  }

  async function follow() {
    setBusy(true);
    try {
      const draft: AnalysisPlan = { ...plan, appVersion: null, statsVersion: null, dataSha256: null };
      const { next } = await studyStore().startFollowing(profileId, study.id, draft, { actor: context(profileId).actor });
      onDone(next);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3 rounded-sm border border-line p-3" data-testid="plan-amendment">
      <h3 className="text-body font-medium text-fg">Amend the plan (version {head.version + 1})</h3>
      {after && (
        <InlineMessage tone="danger" role="note">
          Results were already opened. This amendment will be shown under a red banner, and the version locked when results
          were opened stays primary.
        </InlineMessage>
      )}
      <PlanEditor plan={plan} onChange={setPlan} idPrefix="amend" />
      <Field label="Reason for the amendment" help={`At least ${MIN_REASON_LENGTH} characters. It is kept with the version.`}>
        <textarea
          className="min-h-16 w-full rounded-sm border border-line-control bg-raised px-2 py-1 text-body text-fg hover:border-muted focus:border-muted"
          value={reason}
          maxLength={1000}
          onChange={(e) => setReason(e.target.value)}
        />
      </Field>
      {error && <InlineMessage tone="danger">{error}</InlineMessage>}
      <div className="flex flex-wrap gap-2">
        {newStudy ? (
          <Button variant="primary" onClick={() => void follow()} disabled={busy}>
            Start a new study that follows this one
          </Button>
        ) : (
          <Button variant="primary" onClick={() => void save()} disabled={busy}>
            Save amendment
          </Button>
        )}
        <Button variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

/** A draft plan: the form, the pre-lock integrity view and the lock. */
function Draft({ study, profileId, live, onStudy }: { study: Study; profileId: string; live: LiveImport | null; onStudy(s: Study): void }) {
  const [plan, setPlan] = useState<AnalysisPlan>(() => study.draft!);
  const [saved, setSaved] = useState<StudyChecks | null>(null);
  const [fingerprint, setFingerprint] = useState<{ fp: DataFingerprint; sha: string } | { error: string } | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef<Promise<unknown>>(Promise.resolve());
  const timer = useRef<number | null>(null);
  /** The edit the timer will save, so it can be saved at once when the page goes away. */
  const unsaved = useRef<AnalysisPlan | null>(null);

  // The saved checks of this study, for a draft opened again after a reload.
  useEffect(() => {
    let alive = true;
    void loadStudyChecks(profileId, study.id).then((c) => alive && setSaved(c));
    return () => {
      alive = false;
    };
  }, [profileId, study.id]);

  const persist = useCallback(
    (next: AnalysisPlan) => {
      pending.current = pending.current
        .then(() => studyStore().saveDraft(profileId, study.id, next))
        .catch((e: unknown) => setError((e as Error).message));
      return pending.current;
    },
    [profileId, study.id]
  );

  const change = useCallback(
    (next: AnalysisPlan) => {
      setPlan(next);
      unsaved.current = next;
      if (timer.current !== null) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => {
        timer.current = null;
        unsaved.current = null;
        void persist(next);
      }, 300);
    },
    [persist]
  );

  // A reload, a closed tab or leaving the page within the 300 ms after typing
  // must not lose the last edit: save it at once instead of waiting.
  useEffect(() => {
    const flush = () => {
      const next = unsaved.current;
      if (next === null) return;
      if (timer.current !== null) window.clearTimeout(timer.current);
      timer.current = null;
      unsaved.current = null;
      void persist(next);
    };
    const onHidden = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', onHidden);
    return () => {
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', onHidden);
      flush();
    };
  }, [persist]);

  // A new import: keep its checks, and its products in the plan.
  useEffect(() => {
    if (!live) return;
    const checks: StudyChecks = { studyId: study.id, checkedAt: new Date().toISOString(), files: live.files, report: live.report };
    setSaved(checks);
    void saveStudyChecks(profileId, checks).catch((e: unknown) => setError((e as Error).message));
    setPlan((p) => {
      const products = planProductsFromImport(p.products, live.report.products);
      if (JSON.stringify(products) === JSON.stringify(p.products)) return p;
      const ids = new Set(products.map((x) => x.id));
      const put = ids.has(p.productUnderTest) ? p.productUnderTest : products[0]?.id ?? p.productUnderTest;
      const move = <T extends { productId: string }>(e: T): T => (ids.has(e.productId) ? e : { ...e, productId: put });
      const next: AnalysisPlan = {
        ...p,
        products,
        productUnderTest: put,
        endpoints: { primary: move(p.endpoints.primary), secondary: p.endpoints.secondary.map(move) },
        thresholds: p.thresholds.filter((t) => ids.has(t.productId)),
      };
      void persist(next);
      return next;
    });
  }, [live, profileId, study.id, persist]);

  const checks = useMemo(() => (live ? { files: live.files, report: live.report, checkedAt: '' } : saved), [live, saved]);

  // The data fingerprint the lock would record.
  useEffect(() => {
    let alive = true;
    if (!checks) {
      setFingerprint(null);
      return;
    }
    try {
      const fp = importFingerprint(checks.files, plan.products);
      void dataSha256(fp).then((sha) => alive && setFingerprint({ fp, sha }));
    } catch (e) {
      setFingerprint({ error: (e as Error).message });
    }
    return () => {
      alive = false;
    };
  }, [checks?.files, plan.products]); // eslint-disable-line react-hooks/exhaustive-deps

  const todo = useMemo(
    () =>
      preLockChecklist({
        plan,
        dataBlocking: [...(checks?.report.blocking ?? []), ...(fingerprint && 'error' in fingerprint ? [fingerprint.error] : [])],
        hasData: !!checks,
      }),
    [plan, checks, fingerprint]
  );

  async function lock() {
    setConfirm(false);
    setError(null);
    if (!fingerprint || 'error' in fingerprint) return;
    try {
      if (timer.current !== null) {
        window.clearTimeout(timer.current);
        timer.current = null;
      }
      await persist(plan);
      await pending.current;
      onStudy(await studyStore().lock(profileId, study.id, fingerprint.fp, context(profileId)));
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <StudyBlock title="Analysis plan" description="Set every analysis setting before any result is computed. The draft is saved as you type." testId="study-plan">
      <PlanEditor plan={plan} onChange={change} />
      <div className="space-y-2 border-t border-line pt-3" data-testid="pre-lock">
        <h3 className="text-body font-medium text-fg">Before the lock</h3>
        {checks && <ChecksSummary report={checks.report} checkedAt={checks.checkedAt} live={!!live} />}
        {fingerprint && 'sha' in fingerprint && <HashLine label="Data fingerprint" hash={fingerprint.sha} testId="data-sha" />}
        {todo.length > 0 ? (
          <ul className="list-disc space-y-0.5 pl-5 text-body-sm text-muted" data-testid="lock-checklist">
            {todo.map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
        ) : (
          <>
            <p className="text-body-sm text-muted">
              Locking records this plan and the data fingerprint as version 1. After that the plan changes only by an amendment
              with a written reason, and every change is kept.
            </p>
            <Button variant="primary" onClick={() => setConfirm(true)}>
              <Lock /> Lock the plan
            </Button>
          </>
        )}
        {error && <InlineMessage tone="danger">{error}</InlineMessage>}
      </div>
      {confirm && (
        <ConfirmDialog
          title="Lock the analysis plan?"
          description="Version 1 is recorded with its data fingerprint. Later changes are amendments with a written reason."
          confirmLabel="Lock plan"
          onConfirm={() => void lock()}
          onClose={() => setConfirm(false)}
          questionId="lock-plan"
        />
      )}
    </StudyBlock>
  );
}

/** A locked study: versions, the results gate, amendments and the audit chain. */
function Locked({ study, profileId, onStudy }: { study: Study; profileId: string; onStudy(s: Study): void }) {
  const [amending, setAmending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [buildChanged, setBuildChanged] = useState<string | null>(null);
  const [checks, setChecks] = useState<StudyChecks | null>(null);
  const head = headVersion(study)!;

  useEffect(() => {
    let alive = true;
    void loadStudyChecks(profileId, study.id).then((c) => alive && setChecks(c));
    return () => {
      alive = false;
    };
  }, [profileId, study.id]);

  async function open(acceptBuildChange = false) {
    setError(null);
    setBuildChanged(null);
    try {
      const r = await studyStore().openResults(profileId, study.id, { ...context(profileId), acceptBuildChange });
      onStudy(r.study);
    } catch (e) {
      if (e instanceof BuildChangedError) setBuildChanged(e.message);
      else setError((e as Error).message);
    }
  }

  const shown = resultsVisible(study);
  const auditHead = study.audit[study.audit.length - 1];

  return (
    <>
      <StudyBlock
        title="Analysis plan"
        description={`${head.plan.title}: locked, ${count(study.versions.length, 'version')}.`}
        testId="study-plan"
      >
        <Versions study={study} />
        <HashLine label="Lock hash" hash={head.lockSha256} testId="lock-sha" />
        {auditHead && <HashLine label="Audit head" hash={auditHead.hash} testId="audit-head" />}
        <p className="text-body-sm text-muted">Record these hashes outside TAMIAS, for example in the protocol. A later change to this study can then be detected.</p>
        {checks && <ChecksSummary report={checks.report} checkedAt={checks.checkedAt} live={false} />}
        {buildChanged && (
          <div className="space-y-1">
            <InlineMessage tone="warning">{buildChanged}</InlineMessage>
            <Button size="xs" onClick={() => void open(true)}>
              Open results anyway
            </Button>
          </div>
        )}
        {error && <InlineMessage tone="danger">{error}</InlineMessage>}
        {!amending && (
          <div className="flex flex-wrap gap-2">
            {!shown && (
              <Button variant="primary" onClick={() => void open()}>
                Open results
              </Button>
            )}
            <Button onClick={() => setAmending(true)}>Amend the plan</Button>
          </div>
        )}
        {amending && (
          <Amendment
            study={study}
            profileId={profileId}
            onCancel={() => setAmending(false)}
            onDone={(s) => {
              setAmending(false);
              onStudy(s);
            }}
          />
        )}
        <AuditChain records={study.audit} />
      </StudyBlock>
      {shown && (
        <StudyBlock title="Results" description="Computed from the locked plan only. The version locked when results were first opened is shown first.">
          <StudyResults view={resultsView(study)} />
        </StudyBlock>
      )}
    </>
  );
}

/**
 * The plan part of the page. `live` is the import the page holds now (null
 * until the files are read). With no study yet, a button starts one.
 */
export function StudyPlan({
  profileId,
  study,
  live,
  onStudy,
}: {
  profileId: string;
  study: Study | null;
  live: LiveImport | null;
  onStudy(s: Study): void;
}) {
  const [error, setError] = useState<string | null>(null);

  async function start() {
    if (!live) return;
    setError(null);
    try {
      const draft = draftPlan({
        title: '',
        domain: 'radiology',
        intendedUse: '',
        population: { description: '', sites: [] },
        products: planProductsFromImport([], live.report.products),
        productUnderTest: 'A',
      });
      onStudy(await studyStore().create(profileId, draft, { actor: context(profileId).actor }));
    } catch (e) {
      setError((e as Error).message);
    }
  }

  if (!study) {
    if (!live) return null;
    return (
      <StudyBlock title="Analysis plan" description="Next, write down how the study will be analysed, before any result is computed." testId="study-plan">
        <Button variant="primary" onClick={() => void start()}>
          Start the analysis plan
        </Button>
        {error && <InlineMessage tone="danger">{error}</InlineMessage>}
      </StudyBlock>
    );
  }
  if (study.versions.length === 0) return <Draft key={study.id} study={study} profileId={profileId} live={live} onStudy={onStudy} />;
  return <Locked key={study.id} study={study} profileId={profileId} onStudy={onStudy} />;
}
