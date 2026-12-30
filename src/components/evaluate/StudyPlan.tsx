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
 *   (`resultsVisible`); the results page (results/StudyResults.tsx, #258 S3)
 *   computes them with the results engine (#258 S2).
 *
 * Every change goes through the profile's study store, so a reload keeps it.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Lock } from 'lucide-react';
import type { AuditRecord } from '../../lib/monitor/audit-log';
import { importFingerprint, planProductsFromImport, subgroupFields, type SubgroupField } from '../../lib/plan/from-import';
import { dataSha256, type DataFingerprint } from '../../lib/plan/fingerprint';
import { preLockChecklist, resultsView, resultsVisible, studyPhase } from '../../lib/plan/gate';
import { MIN_REASON_LENGTH, NewStudyRequiredError } from '../../lib/plan/lock';
import { draftPlan, type AnalysisPlan } from '../../lib/plan/plan';
import { BuildChangedError, headVersion, versionStatus, type Study, type StudyContext } from '../../lib/plan/study';
import { clearDraftScratch, readDraftScratch, writeDraftScratch } from '../../lib/state/plan-draft-scratch';
import { loadStudyChecks, saveStudyChecks, type StudyChecks } from '../../lib/state/study-checks';
import { studyStore } from '../../lib/state/study-store';
import { STATS_MODULE_VERSION } from '../../lib/stats/version';
import type { EvalUnit } from '../../lib/study/eval-unit';
import type { SameExamsReport, StudyFileHash } from '../../lib/study/import';
import { count, formatLocalMinute } from '../../lib/ui/format';
import { getProfile } from '../../lib/workspace/profiles';
import { Button } from '../ui/Button';
import { ConfirmDialog } from '../ui/Dialog';
import { Field } from '../ui/Input';
import { InlineMessage } from '../ui/Panel';
import { Table, Td, Th, THead, Tr } from '../ui/Table';
import { HashLine } from './HashLine';
import { PlanEditor } from './PlanEditor';
import { ScoringSummary } from './ScoringSummary';
import { SlideQcSummary } from './SlideQcSummary';
import { StudyResults } from './results/StudyResults';
import { StudyBlock } from './StudyBlock';
import { LoadPlanFile, SavePlanFile } from './PlanFile';
import { SlideFiles, type SlideData } from './SlideFiles';

/** The import the page holds now: file hashes, the same-exams report, and the joined units (kept in memory only). */
export interface LiveImport {
  files: StudyFileHash[];
  report: SameExamsReport;
  units: EvalUnit[];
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

/**
 * The data checks as saved: counts only. `when` says where they come from:
 * the files on screen, the checks saved with a draft whose files were not
 * loaded again, or the checks the lock recorded (UI test 2, finding 18).
 */
function ChecksSummary({ report, checkedAt, when }: { report: SameExamsReport; checkedAt: string; when: 'live' | 'saved' | 'locked' }) {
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
      <dd className="text-fg">
        {when === 'live' ? 'Now, from the files above' : when === 'locked' ? `${formatLocalMinute(checkedAt)}, the checks this lock records` : `${formatLocalMinute(checkedAt)}, files not loaded again`}
      </dd>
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
            {/* The head version's lock hash is the "Lock hash" line below, with its copy button; not shown twice. */}
            {i < study.versions.length - 1 && <p className="break-all font-mono text-caption text-subtle">Lock {v.lockSha256}</p>}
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
  fields,
  onDone,
  onCancel,
}: {
  study: Study;
  profileId: string;
  fields: SubgroupField[] | null;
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
      <PlanEditor plan={plan} onChange={setPlan} idPrefix="amend" subgroupFields={fields} />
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
  // An edit the store did not get before the page went away (a reload right after typing).
  const [restored] = useState(() => readDraftScratch(profileId, study.id));
  const [plan, setPlan] = useState<AnalysisPlan>(() => restored?.plan ?? study.draft!);
  const [saveState, setSaveState] = useState<'saved' | 'saving' | 'failed'>(restored ? 'saving' : 'saved');
  const [saved, setSaved] = useState<StudyChecks | null>(null);
  const [fingerprint, setFingerprint] = useState<{ fp: DataFingerprint; sha: string } | { error: string } | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A pathology draft's slide files, read in this session (#258 D2).
  const [slideData, setSlideData] = useState<SlideData | null>(null);
  // A loaded plan file gives the form new values: its boxes are made again.
  const [formKey, setFormKey] = useState(0);
  const pathology = plan.domain === 'pathology';
  const pending = useRef<Promise<boolean>>(Promise.resolve(true));
  const timer = useRef<number | null>(null);
  /** Revision of the latest edit or write; "Saved" shows only once that one is in the store. */
  const rev = useRef(restored?.rev ?? 0);
  /** The edit the timer will save, so an unmount can save it at once. */
  const unsaved = useRef<{ plan: AnalysisPlan; rev: number } | null>(null);
  const nextRev = () => (rev.current = Math.max(Date.now(), rev.current + 1));

  // The saved checks of this study, for a draft opened again after a reload.
  useEffect(() => {
    let alive = true;
    void loadStudyChecks(profileId, study.id).then((c) => alive && setSaved(c));
    return () => {
      alive = false;
    };
  }, [profileId, study.id]);

  /** Queue one write to the store; `r` is its revision. */
  const write = useCallback(
    (r: number, run: () => Promise<unknown>, after?: () => void) => {
      setSaveState('saving');
      pending.current = pending.current
        .then(run)
        .then(() => {
          after?.();
          if (r === rev.current) setSaveState('saved');
          return true;
        })
        .catch((e: unknown) => {
          setError((e as Error).message);
          setSaveState('failed');
          return false;
        });
      return pending.current;
    },
    []
  );

  /** Save a draft to the store, then drop its scratch copy. */
  const persist = useCallback(
    (next: AnalysisPlan, r: number) =>
      write(
        r,
        () => studyStore().saveDraft(profileId, study.id, next),
        () => clearDraftScratch(profileId, study.id, r)
      ),
    [profileId, study.id, write]
  );

  // Each edit is kept at once in a synchronous scratch copy (a reload or a
  // closed tab can come before the store's asynchronous write starts), and
  // saved to the store shortly after typing stops.
  const domain = useRef(plan.domain);
  const change = useCallback(
    (next: AnalysisPlan) => {
      setPlan(next);
      // The page shows the radiology import steps for a radiology draft only: tell it the domain changed.
      if (next.domain !== domain.current) {
        domain.current = next.domain;
        onStudy({ ...study, draft: next });
      }
      const r = nextRev();
      writeDraftScratch(profileId, study.id, next, r);
      unsaved.current = { plan: next, rev: r };
      setSaveState('saving');
      if (timer.current !== null) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => {
        timer.current = null;
        unsaved.current = null;
        void persist(next, r);
      }, 300);
    },
    [persist, profileId, study, onStudy]
  );

  // An edit restored from the scratch copy goes to the store now.
  useEffect(() => {
    if (restored) void persist(restored.plan, restored.rev);
  }, [restored, persist]);

  // Leaving the draft (another study, the lock) saves a waiting edit at once.
  useEffect(
    () => () => {
      const u = unsaved.current;
      if (!u) return;
      if (timer.current !== null) window.clearTimeout(timer.current);
      timer.current = null;
      unsaved.current = null;
      void persist(u.plan, u.rev);
    },
    [persist]
  );

  // A new import: keep its checks, and its products in the plan.
  useEffect(() => {
    if (!live) return;
    const checks: StudyChecks = { studyId: study.id, checkedAt: new Date().toISOString(), files: live.files, report: live.report };
    setSaved(checks);
    void write(nextRev(), () => saveStudyChecks(profileId, checks));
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
        vendorPairs: p.vendorPairs.filter((v) => ids.has(v.a) && ids.has(v.b)),
      };
      const r = nextRev();
      writeDraftScratch(profileId, study.id, next, r);
      void persist(next, r);
      return next;
    });
  }, [live, profileId, study.id, persist, write]);

  const checks = useMemo(() => (live ? { files: live.files, report: live.report, checkedAt: '' } : saved), [live, saved]);
  const fields = useMemo(() => (live ? subgroupFields(live.units) : null), [live]);

  // The data fingerprint the lock would record.
  useEffect(() => {
    let alive = true;
    if (pathology) {
      const fp = slideData?.study?.fingerprint ?? null;
      if (!fp) setFingerprint(null);
      else void dataSha256(fp).then((sha) => alive && setFingerprint({ fp, sha }));
      return () => {
        alive = false;
      };
    }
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
  }, [checks?.files, plan.products, pathology, slideData]); // eslint-disable-line react-hooks/exhaustive-deps

  const todo = useMemo(
    () =>
      preLockChecklist({
        plan,
        dataBlocking: pathology
          ? [...(slideData && slideData.missing.length > 0 ? [`Load the ${slideData.missing.map((m) => (/^[A-Z][a-z]/.test(m) ? m.charAt(0).toLowerCase() + m.slice(1) : m)).join(', ')}.`] : []), ...(slideData?.problems ?? [])]
          : [...(checks?.report.blocking ?? []), ...(fingerprint && 'error' in fingerprint ? [fingerprint.error] : [])],
        // A pathology draft names each file still to load (above).
        hasData: pathology ? slideData !== null : !!checks,
      }),
    [plan, checks, fingerprint, pathology, slideData]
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
      unsaved.current = null;
      // The lock reads the stored draft: it must hold what is on screen.
      if (!(await persist(plan, nextRev()))) return;
      onStudy(await studyStore().lock(profileId, study.id, fingerprint.fp, context(profileId)));
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <StudyBlock title="Analysis plan" description="Set every analysis setting before any result is computed. The draft is saved as you type." testId="study-plan">
      <p className="text-caption text-subtle" role="status" data-testid="draft-status" data-state={saveState}>
        {saveState === 'saved' ? 'Draft saved.' : saveState === 'saving' ? 'Saving the draft…' : 'The draft could not be saved.'}
      </p>
      <div className="flex flex-wrap items-start gap-2" data-testid="plan-file">
        <SavePlanFile plan={plan} />
        <LoadPlanFile
          replaces
          onPlan={(p) => {
            setFormKey((k) => k + 1);
            change(p);
          }}
        />
      </div>
      <PlanEditor key={formKey} plan={plan} onChange={change} subgroupFields={fields} canChangeDomain editProducts={pathology} />
      {pathology && (
        <div className="space-y-2 border-t border-line pt-3" data-testid="plan-data">
          <h3 className="text-body font-medium text-fg">Data</h3>
          <SlideFiles plan={plan} profileId={profileId} onData={setSlideData} />
        </div>
      )}
      <div className="space-y-2 border-t border-line pt-3" data-testid="pre-lock">
        <h3 className="text-body font-medium text-fg">Before the lock</h3>
        {!pathology && checks && <ChecksSummary report={checks.report} checkedAt={checks.checkedAt} when={live ? 'live' : 'saved'} />}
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
          confirmVariant="primary"
          onConfirm={() => void lock()}
          onClose={() => setConfirm(false)}
          questionId="lock-plan"
        />
      )}
    </StudyBlock>
  );
}

/** A locked study: versions, the results gate, amendments and the audit chain. */
function Locked({ study, profileId, live, onStudy }: { study: Study; profileId: string; live: LiveImport | null; onStudy(s: Study): void }) {
  const [amending, setAmending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [buildChanged, setBuildChanged] = useState<string | null>(null);
  const [checks, setChecks] = useState<StudyChecks | null>(null);
  const head = headVersion(study)!;
  const fields = useMemo(() => (live ? subgroupFields(live.units) : null), [live]);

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
        {head.plan.scoring && <ScoringSummary scoring={head.plan.scoring} />}
        {head.plan.slideQc && <SlideQcSummary qc={head.plan.slideQc} />}
        <HashLine label="Lock hash" hash={head.lockSha256} testId="lock-sha" />
        {auditHead && <HashLine label="Audit head" hash={auditHead.hash} testId="audit-head" />}
        <p className="text-body-sm text-muted">Record these hashes outside TAMIAS, for example in the protocol. A later change to this study can then be detected.</p>
        {checks && <ChecksSummary report={checks.report} checkedAt={checks.checkedAt} when="locked" />}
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
            <SavePlanFile plan={head.plan} />
          </div>
        )}
        {amending && (
          <Amendment
            study={study}
            profileId={profileId}
            fields={fields}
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
          <StudyResults study={study} view={resultsView(study)} profileId={profileId} ctx={context(profileId)} live={live} onStudy={onStudy} />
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

  async function create(draft: AnalysisPlan) {
    setError(null);
    try {
      onStudy(await studyStore().create(profileId, draft, { actor: context(profileId).actor }));
    } catch (e) {
      setError((e as Error).message);
    }
  }

  const blank = (domain: AnalysisPlan['domain']) =>
    draftPlan({
      title: '',
      domain,
      intendedUse: '',
      population: { description: '', sites: [] },
      products: live ? planProductsFromImport([], live.report.products) : [{ id: 'A', name: 'Product A', version: '' }],
      productUnderTest: 'A',
    });

  if (!study) {
    return (
      <StudyBlock
        title="Analysis plan"
        description={
          live
            ? 'Next, write down how the study will be analysed, before any result is computed.'
            : 'For radiology exams, load the files above first. For pathology slides, start the plan here: the slide tables are loaded with it.'
        }
        testId="study-plan"
      >
        <div className="flex flex-wrap items-start gap-2">
          {live && (
            <Button variant="primary" onClick={() => void create(blank('radiology'))}>
              Start the analysis plan
            </Button>
          )}
          <Button variant={live ? 'secondary' : 'primary'} onClick={() => void create(blank('pathology'))}>
            Start a plan for pathology slides
          </Button>
          <LoadPlanFile onPlan={(p) => void create(p)} />
        </div>
        {error && <InlineMessage tone="danger">{error}</InlineMessage>}
      </StudyBlock>
    );
  }
  if (study.versions.length === 0) return <Draft key={study.id} study={study} profileId={profileId} live={live} onStudy={onStudy} />;
  return <Locked key={study.id} study={study} profileId={profileId} live={live} onStudy={onStudy} />;
}
