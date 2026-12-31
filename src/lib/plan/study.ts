/**
 * A locked-plan study, `tamias.study.v1` (#258, decision 1): a draft plan,
 * then an append-only chain of locked versions, and the study's own audit
 * chain. Pure state transitions: each takes a study and returns the next one
 * (WebCrypto for hashes). `src/lib/state/study-store.ts` keeps them in the
 * profile's storage.
 *
 * Rules:
 * - A draft can change freely until the first lock. Locking writes version 1
 *   with its data fingerprint and hashes ({@link LockBody}).
 * - After that the plan only grows: an amendment is version k + 1 with a
 *   written reason, chained to version k. Nothing is unlocked or deleted.
 *   A change that needs a new study ({@link classifyChange}) is refused with
 *   {@link NewStudyRequiredError}; {@link startFollowingStudy} starts the
 *   linked study.
 * - `results.opened` is recorded the first time results of a version are
 *   computed ({@link openResults}). It decides which version is primary
 *   ({@link versionStatus}).
 * - Every lock, first opening of results, amendment, review decision,
 *   following study and set-aside goes into the study's audit chain, which
 *   reuses `monitor/audit-log.ts`.
 *
 * What this can and cannot show: the hashes and chains make changes to a
 * stored study detectable ({@link verifyStudy}), not impossible. Someone who
 * can write the browser's storage can rebuild every hash. Recording a study's
 * head hash outside TAMIAS, and passing it back as an anchor, catches that.
 */
import { appendAuditRecord, verifyAuditLog, type AuditEvent, type AuditHead, type AuditKind, type AuditRecord } from '../monitor/audit-log';
import { canonicalV2 } from './canonical';
import { dataSha256 as hashData, type DataFingerprint } from './fingerprint';
import { classifyChange, lockSha256, LOCK_SCHEMA, MIN_REASON_LENGTH, NewStudyRequiredError, planSha256, type LockBody, type VersionClass } from './lock';
import { validatePlan, type AnalysisPlan } from './plan';
import type { DisplayRecord } from '../pathology/display';
import { nextReferenceVersion, referenceVersionSha256, referenceVersions, type ReferenceCorrection } from '../study/reference-versions';

export const STUDY_SCHEMA = 'tamias.study.v1' as const;

/** One locked version: what was locked, and its hashes. */
export interface LockedVersion extends LockBody {
  plan: AnalysisPlan;
  data: DataFingerprint;
  lockSha256: string;
}

export interface Study {
  schema: typeof STUDY_SCHEMA;
  /** Random id, not derived from any data. */
  id: string;
  createdAt: string;
  /** The study this one follows (a new study after a data, product, population or primary-endpoint change). */
  follows: string | null;
  /** The editable plan before the first lock; null once locked. */
  draft: AnalysisPlan | null;
  /** Locked versions, oldest first. Never shortened. */
  versions: LockedVersion[];
  /** The study that follows this one, once started. */
  supersededBy: string | null;
  /** Set aside: kept and listed, never deleted. */
  tombstone: { at: string; reason: string } | null;
  /** The study's own audit chain (`tamias.audit.v1` records). */
  audit: AuditRecord[];
}

/** Who acts, when, and with which build. */
export interface StudyContext {
  /** The local profile name. */
  actor: string;
  /** ISO 8601 UTC; default the clock. */
  now?: string;
  /** TAMIAS version running now. */
  appVersion: string;
  /** `STATS_MODULE_VERSION` running now. */
  statsVersion: string;
}

export class StudyStateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StudyStateError';
  }
}

/** Results were asked for on a study whose plan is not locked. */
export class NotLockedError extends Error {
  constructor() {
    super('Results need a locked plan. Lock the analysis plan first.');
    this.name = 'NotLockedError';
  }
}

const nowOf = (ctx: { now?: string }) => ctx.now ?? new Date().toISOString();

/** A plain JSON copy; also unwraps a {@link strictPlan} view, which structuredClone cannot copy. */
const plain = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

async function withAudit(study: Study, kind: AuditKind, ctx: { actor: string; now?: string }, data: Record<string, unknown>): Promise<AuditRecord[]> {
  const event: AuditEvent = { kind, actor: ctx.actor, data: { studyId: study.id, ...data } };
  return [...study.audit, await appendAuditRecord(study.audit, event, { now: nowOf(ctx) })];
}

function randomId(): string {
  const b = crypto.getRandomValues(new Uint8Array(16));
  return `study_${[...b].map((x) => x.toString(16).padStart(2, '0')).join('')}`;
}

/** A study with a draft plan. */
export async function createStudy(draft: AnalysisPlan, ctx: { actor: string; now?: string; id?: string; follows?: string | null }): Promise<Study> {
  const base: Study = {
    schema: STUDY_SCHEMA,
    id: ctx.id ?? randomId(),
    createdAt: nowOf(ctx),
    follows: ctx.follows ?? null,
    draft: plain(draft),
    versions: [],
    supersededBy: null,
    tombstone: null,
    audit: [],
  };
  return { ...base, audit: await withAudit(base, 'plan.created', ctx, { follows: base.follows }) };
}

/** Replace the draft. Only before the first lock. */
export function updateDraft(study: Study, draft: AnalysisPlan): Study {
  if (study.versions.length > 0 || study.draft === null) throw new StudyStateError('The plan is locked. Change it with an amendment, which needs a reason.');
  if (study.tombstone) throw new StudyStateError('This study was set aside. Start a new study instead.');
  return { ...study, draft: plain(draft) };
}

/** Plan as locked: the build versions and the data hash filled in. */
function stamp(plan: AnalysisPlan, ctx: StudyContext, dataSha: string): AnalysisPlan {
  return { ...plain(plan), appVersion: ctx.appVersion, statsVersion: ctx.statsVersion, dataSha256: dataSha };
}

function refuseInvalid(plan: AnalysisPlan): void {
  const problems = validatePlan(plan, { locked: true });
  if (problems.length > 0) throw new StudyStateError(`The plan cannot be locked yet:\n- ${problems.join('\n- ')}`);
}

/** True once results of any version have been opened. */
export function resultsOpened(study: Study): boolean {
  return study.audit.some((r) => r.kind === 'results.opened');
}

async function sealVersion(body: Omit<LockBody, 'schema' | 'planSha256'>, plan: AnalysisPlan, data: DataFingerprint): Promise<LockedVersion> {
  const full: LockBody = { schema: LOCK_SCHEMA, ...body, planSha256: await planSha256(plan) };
  return { ...full, plan, data: plain(data), lockSha256: await lockSha256(full) };
}

/**
 * Lock the draft as version 1 with its data fingerprint. `otherStudies` are
 * the profile's other studies, for the same-data disclosure.
 */
export async function lockStudy(study: Study, data: DataFingerprint, ctx: StudyContext, otherStudies: readonly Study[] = []): Promise<Study> {
  if (study.versions.length > 0 || !study.draft) throw new StudyStateError('This plan is already locked. Change it with an amendment.');
  if (study.tombstone) throw new StudyStateError('This study was set aside. Start a new study instead.');
  const dataSha = await hashData(data);
  const plan = stamp(study.draft, ctx, dataSha);
  refuseInvalid(plan);
  const v = await sealVersion(
    {
      version: 1,
      classification: 'initial',
      dataSha256: dataSha,
      prevLockSha256: null,
      reason: null,
      amendedAfterResultsOpened: false,
      changedFields: [],
      lockedAt: nowOf(ctx),
      sameDataInOtherStudies: sameDataIn(otherStudies, study.id, dataSha),
    },
    plan,
    data,
  );
  const next: Study = { ...study, draft: null, versions: [v] };
  return {
    ...next,
    audit: await withAudit(next, 'plan.locked', ctx, {
      version: 1,
      lockSha256: v.lockSha256,
      planSha256: v.planSha256,
      dataSha256: v.dataSha256,
      appVersion: ctx.appVersion,
      statsVersion: ctx.statsVersion,
      sameDataInOtherStudies: v.sameDataInOtherStudies,
    }),
  };
}

function sameDataIn(others: readonly Study[], selfId: string, dataSha: string): string[] {
  return others
    .filter((s) => s.id !== selfId && s.versions.some((v) => v.dataSha256 === dataSha))
    .map((s) => s.id)
    .sort();
}

/** The latest locked version, or null. */
export function headVersion(study: Study): LockedVersion | null {
  return study.versions[study.versions.length - 1] ?? null;
}

/**
 * Add version k + 1. `plan` is the full proposed plan (its build and data
 * fields are filled in here); `data` defaults to the current version's
 * fingerprint. Refused without a reason of at least {@link MIN_REASON_LENGTH}
 * characters, when nothing changed, and with {@link NewStudyRequiredError}
 * when the change needs a new study.
 */
export async function amendStudy(
  study: Study,
  change: { plan: AnalysisPlan; data?: DataFingerprint; reason: string },
  ctx: StudyContext,
): Promise<Study> {
  const head = headVersion(study);
  if (!head) throw new StudyStateError('The plan is not locked yet: edit the draft instead.');
  if (study.tombstone) throw new StudyStateError('This study was set aside. Start a new study instead.');
  const reason = change.reason.trim();
  if (reason.length < MIN_REASON_LENGTH) throw new StudyStateError(`An amendment needs a written reason of at least ${MIN_REASON_LENGTH} characters.`);
  const data = change.data ?? head.data;
  const dataSha = await hashData(data);
  const plan = stamp(change.plan, ctx, dataSha);
  refuseInvalid(plan);
  const c = classifyChange(head, { plan, data, dataSha256: dataSha });
  if (c.kind === 'new-study') throw new NewStudyRequiredError(c);
  const buildChanged = [
    ...(head.plan.appVersion !== plan.appVersion ? ['appVersion'] : []),
    ...(head.plan.statsVersion !== plan.statsVersion ? ['statsVersion'] : []),
  ];
  if (c.kind === 'none' && buildChanged.length === 0) throw new StudyStateError('Nothing changed: the proposed plan equals the locked version.');
  const classification: VersionClass = c.kind === 'administrative' && buildChanged.length === 0 ? 'administrative' : 'amendment';
  const after = resultsOpened(study);
  const v = await sealVersion(
    {
      version: head.version + 1,
      classification,
      dataSha256: dataSha,
      prevLockSha256: head.lockSha256,
      reason,
      amendedAfterResultsOpened: after,
      changedFields: [...c.changedFields, ...buildChanged],
      lockedAt: nowOf(ctx),
      sameDataInOtherStudies: head.sameDataInOtherStudies,
    },
    plan,
    data,
  );
  const next: Study = { ...study, versions: [...study.versions, v] };
  return {
    ...next,
    audit: await withAudit(next, 'plan.amended', ctx, {
      version: v.version,
      lockSha256: v.lockSha256,
      prevLockSha256: v.prevLockSha256,
      planSha256: v.planSha256,
      dataSha256: v.dataSha256,
      classification,
      amendedAfterResultsOpened: after,
      changedFields: v.changedFields,
      reason,
    }),
  };
}

/** Set a study aside. It stays in the profile, with its versions and audit chain, and is listed in exports. */
export async function tombstoneStudy(study: Study, reason: string, ctx: { actor: string; now?: string }): Promise<Study> {
  if (study.tombstone) throw new StudyStateError('This study was already set aside.');
  const r = reason.trim();
  if (r.length < MIN_REASON_LENGTH) throw new StudyStateError(`Setting a study aside needs a written reason of at least ${MIN_REASON_LENGTH} characters.`);
  const next: Study = { ...study, tombstone: { at: nowOf(ctx), reason: r } };
  return { ...next, audit: await withAudit(next, 'study.tombstoned', ctx, { reason: r, head: headVersion(study)?.lockSha256 ?? null }) };
}

/**
 * Start the new study that a refused amendment asked for. Returns the new
 * study (a draft that follows `prev`) and `prev` marked as superseded.
 */
export async function startFollowingStudy(prev: Study, draft: AnalysisPlan, ctx: { actor: string; now?: string; id?: string }): Promise<{ prev: Study; next: Study }> {
  if (prev.supersededBy) throw new StudyStateError('A study that follows this one was already started.');
  const next = await createStudy(draft, { ...ctx, follows: prev.id });
  const marked: Study = { ...prev, supersededBy: next.id };
  return { next, prev: { ...marked, audit: await withAudit(marked, 'study.superseded', ctx, { by: next.id, head: headVersion(prev)?.lockSha256 ?? null }) } };
}

/**
 * Record a review-queue decision. `itemId` is a pseudonymous unit or finding
 * key. `display` is how the slide was shown when the decision was made (its
 * colour profile, brightness, contrast and gamma, #286), so the reviewer's
 * view can be set up again; null when there was no slide view.
 */
export async function recordReviewDecision(
  study: Study,
  item: { itemId: string; version: number; decision: string; category?: string | null; display?: DisplayRecord | null },
  ctx: { actor: string; now?: string },
): Promise<Study> {
  const v = study.versions.find((x) => x.version === item.version);
  if (!v) throw new StudyStateError(`There is no locked version ${item.version}.`);
  return {
    ...study,
    audit: await withAudit(study, 'review.decided', ctx, {
      lockSha256: v.lockSha256,
      itemId: item.itemId,
      decision: item.decision,
      category: item.category ?? null,
      display: item.display ? { ...item.display } : null,
    }),
  };
}

/**
 * Save review corrections as the next reference version of a locked version
 * (#287 PV8): a `reference.versioned` record naming the lock, the version
 * before by hash, every correction and its own SHA-256. The locked versions
 * are not touched. Refused when the corrections are those of the latest
 * reference version.
 */
export async function recordReferenceVersion(
  study: Study,
  item: { version: number; corrections: readonly ReferenceCorrection[] },
  ctx: { actor: string; now?: string },
): Promise<Study> {
  const v = study.versions.find((x) => x.version === item.version);
  if (!v) throw new StudyStateError(`There is no locked version ${item.version}.`);
  const next = await nextReferenceVersion(referenceVersions(study, v.lockSha256), item.corrections);
  if (!next) throw new StudyStateError('There is nothing new to save: the latest reference version already has these corrections.');
  return {
    ...study,
    audit: await withAudit(study, 'reference.versioned', ctx, {
      lockSha256: v.lockSha256,
      number: next.number,
      parentSha256: next.parentSha256,
      sha256: next.sha256,
      corrections: plain(next.corrections),
    }),
  };
}

// ---------------------------------------------------------------------------
// Which version is primary
// ---------------------------------------------------------------------------

export interface VersionStatus {
  version: number;
  /** Shown first; the only version whose results may carry verdict text. */
  primary: boolean;
  amendedAfterResultsOpened: boolean;
  /** The label for this version's result pages. */
  label: string;
  /** Red banner text for an amendment made after results were seen; null otherwise. */
  banner: string | null;
  verdictAllowed: boolean;
}

/** The lock hash that was the head when results were first opened, or null. */
function headAtFirstOpening(study: Study): string | null {
  const first = study.audit.find((r) => r.kind === 'results.opened');
  const h = first?.data.headLockSha256;
  return typeof h === 'string' ? h : null;
}

/**
 * Decision 1's primacy rule. Before results were opened the latest version is
 * primary. After, the version that was the head when results were first
 * opened stays primary; later versions are amendments made after results
 * were seen, shown with a red banner and no verdict.
 */
export function versionStatus(study: Study): VersionStatus[] {
  const n = study.versions.length;
  const openedAt = headAtFirstOpening(study);
  const primary = openedAt ? study.versions.find((v) => v.lockSha256 === openedAt)?.version ?? n : n;
  return study.versions.map((v) => {
    const isPrimary = v.version === primary;
    let label: string;
    let banner: string | null = null;
    if (v.amendedAfterResultsOpened) {
      banner = `Amendment ${v.version - 1}, made after results were seen: ${v.reason ?? ''}`;
      label = 'Secondary analysis, plan amended after results were seen';
    } else if (isPrimary) {
      label = v.version === 1 ? `Version 1 of ${n}` : `Amended before results were seen (v${v.version} of ${n})`;
    } else {
      label = `Replaced before results were seen (v${v.version} of ${n})`;
    }
    return { version: v.version, primary: isPrimary, amendedAfterResultsOpened: v.amendedAfterResultsOpened, label, banner, verdictAllowed: isPrimary };
  });
}

// ---------------------------------------------------------------------------
// The results gate
// ---------------------------------------------------------------------------

/** A results function read a parameter that is not a field of the locked plan. */
export class PlanParameterError extends Error {
  constructor(path: string) {
    super(`Results read "${path}", which is not a field of the locked plan. Every parameter a result uses must be in the plan.`);
    this.name = 'PlanParameterError';
  }
}

/** Keys that JavaScript itself probes on any object (JSON, promises). */
const PROBES = new Set(['toJSON', 'then']);

/**
 * A read-only view of a locked plan that throws {@link PlanParameterError}
 * when code reads a key the plan does not have, and refuses writes. Results
 * functions get the plan only through this view.
 */
export function strictPlan<T extends object>(value: T, path = 'plan'): T {
  return new Proxy(value, {
    get(target, key, receiver) {
      if (typeof key === 'symbol') return Reflect.get(target, key, receiver);
      if (!(key in target)) {
        if (PROBES.has(key)) return undefined;
        throw new PlanParameterError(`${path}.${key}`);
      }
      const v = Reflect.get(target, key, receiver) as unknown;
      if (v && typeof v === 'object') return strictPlan(v as object, Array.isArray(target) ? `${path}[]` : `${path}.${key}`);
      return v;
    },
    set() {
      throw new TypeError('A locked plan cannot be changed.');
    },
    deleteProperty() {
      throw new TypeError('A locked plan cannot be changed.');
    },
    defineProperty() {
      throw new TypeError('A locked plan cannot be changed.');
    },
  });
}

const issued = new WeakSet<object>();

/** What a results function receives: one locked version, read-only. */
export interface LockedAnalysis {
  studyId: string;
  version: number;
  lockSha256: string;
  planSha256: string;
  dataSha256: string;
  /** The locked plan, through {@link strictPlan}. */
  plan: AnalysisPlan;
  data: DataFingerprint;
  status: VersionStatus;
  /** App and stats versions at lock and now; `buildMatches` is false when either differs. */
  build: { lockedApp: string; lockedStats: string; app: string; stats: string; buildMatches: boolean };
}

/** True for a value made by {@link lockedAnalysis}. */
export function isLockedAnalysis(x: unknown): x is LockedAnalysis {
  return typeof x === 'object' && x !== null && issued.has(x);
}

/**
 * The gate. Throws {@link NotLockedError} when the study has no locked
 * version. `version` defaults to the primary one. Does not record anything;
 * {@link openResults} does.
 */
export function lockedAnalysis(study: Study, opts: { version?: number; appVersion: string; statsVersion: string }): LockedAnalysis {
  if (study.versions.length === 0) throw new NotLockedError();
  const statuses = versionStatus(study);
  const want = opts.version ?? statuses.find((s) => s.primary)!.version;
  const v = study.versions.find((x) => x.version === want);
  if (!v) throw new StudyStateError(`There is no locked version ${want}.`);
  const lockedApp = v.plan.appVersion ?? '';
  const lockedStats = v.plan.statsVersion ?? '';
  const out: LockedAnalysis = Object.freeze({
    studyId: study.id,
    version: v.version,
    lockSha256: v.lockSha256,
    planSha256: v.planSha256,
    dataSha256: v.dataSha256,
    plan: strictPlan(structuredClone(v.plan)),
    data: structuredClone(v.data),
    status: statuses[v.version - 1]!,
    build: {
      lockedApp,
      lockedStats,
      app: opts.appVersion,
      stats: opts.statsVersion,
      buildMatches: lockedApp === opts.appVersion && lockedStats === opts.statsVersion,
    },
  });
  issued.add(out);
  return out;
}

/** Results were asked for under a different build than the plan was locked with. */
export class BuildChangedError extends Error {
  constructor(locked: { app: string; stats: string }, now: { app: string; stats: string }) {
    super(
      `This plan was locked with TAMIAS ${locked.app} (${locked.stats}); this is TAMIAS ${now.app} (${now.stats}). ` +
        'Results may differ. Open them anyway to record the change, or amend the plan for this version.',
    );
    this.name = 'BuildChangedError';
  }
}

/**
 * Open results of a locked version: the gate, plus a `results.opened` record
 * the first time results of that version are opened under this build. Refused
 * with {@link BuildChangedError} when the app or stats version differs from
 * the lock, unless `acceptBuildChange`; the record then carries both builds.
 */
export async function openResults(
  study: Study,
  ctx: StudyContext & { version?: number; acceptBuildChange?: boolean },
): Promise<{ study: Study; analysis: LockedAnalysis }> {
  const analysis = lockedAnalysis(study, ctx);
  const b = analysis.build;
  if (!b.buildMatches && !ctx.acceptBuildChange) throw new BuildChangedError({ app: b.lockedApp, stats: b.lockedStats }, { app: b.app, stats: b.stats });
  const seen = study.audit.some(
    (r) => r.kind === 'results.opened' && r.data.lockSha256 === analysis.lockSha256 && r.data.appVersion === b.app && r.data.statsVersion === b.stats,
  );
  if (seen) return { study, analysis };
  const audit = await withAudit(study, 'results.opened', ctx, {
    version: analysis.version,
    lockSha256: analysis.lockSha256,
    headLockSha256: headVersion(study)!.lockSha256,
    appVersion: b.app,
    statsVersion: b.stats,
    buildMatches: b.buildMatches,
  });
  const next = { ...study, audit };
  // The first opening decides primacy, so the status is read again.
  return { study: next, analysis: lockedAnalysis(next, { ...ctx, version: analysis.version }) };
}

// ---------------------------------------------------------------------------
// Verify
// ---------------------------------------------------------------------------

export interface StudyProblem {
  /** Where: `audit`, `version 2`, `study`. */
  where: string;
  message: string;
}

export interface StudyVerification {
  ok: boolean;
  problems: StudyProblem[];
  /** The study's audit head: record it outside TAMIAS to detect a rewrite. */
  auditHead: AuditHead | null;
  /** The lock hash of the latest version. */
  headLockSha256: string | null;
}

/**
 * Check a stored study: every version's plan, data and lock hashes, the
 * version chain, the audit chain, and that the two agree (one lock or
 * amendment record per version, in order, with its hash; the "after results"
 * flag matches the order of the records). With `anchor` (an audit head
 * recorded earlier), also check the audit chain still reaches it.
 */
export async function verifyStudy(study: Study, opts: { anchor?: AuditHead } = {}): Promise<StudyVerification> {
  const problems: StudyProblem[] = [];
  const add = (where: string, message: string) => problems.push({ where, message });
  if (study.schema !== STUDY_SCHEMA) add('study', 'The stored study has an unknown format.');
  const audit = await verifyAuditLog(study.audit ?? [], opts.anchor ? { anchor: opts.anchor } : {});
  if (!audit.ok && audit.broken) add('audit', `Record ${audit.broken.index + 1}: ${audit.broken.message}.`);
  for (const r of study.audit ?? []) {
    if (r.data?.studyId !== study.id) {
      add('audit', `Record ${r.seq + 1} belongs to another study.`);
      break;
    }
  }
  if (!study.audit?.length || study.audit[0]!.kind !== 'plan.created') add('audit', 'The audit chain does not start with the study being created.');

  let prev: LockedVersion | null = null;
  for (const [i, v] of (study.versions ?? []).entries()) {
    const where = `version ${i + 1}`;
    try {
      if (v.version !== i + 1) add(where, `It is numbered ${v.version}: a version is missing or out of order.`);
      const pSha = await planSha256(v.plan);
      if (pSha !== v.planSha256) add(where, 'Its plan does not match its recorded hash: the plan was changed after it was locked.');
      const dSha = await hashData(v.data);
      if (dSha !== v.dataSha256) add(where, 'Its data fingerprint does not match its recorded hash.');
      if (v.plan.dataSha256 !== v.dataSha256) add(where, 'Its plan names a different data fingerprint.');
      if (v.prevLockSha256 !== (prev ? prev.lockSha256 : null)) add(where, 'It does not link to the version before it.');
      const { plan: _plan, data: _data, lockSha256: recorded, ...rest } = v;
      const body: LockBody = { ...rest };
      if ((await lockSha256(body)) !== recorded) add(where, 'Its lock record was changed after it was written (its hash does not match).');
      const problemsInPlan = validatePlan(v.plan, { locked: true });
      if (problemsInPlan.length) add(where, `Its plan is not a valid locked plan (${problemsInPlan[0]}).`);
      if (i > 0 && (v.reason ?? '').length < MIN_REASON_LENGTH) add(where, 'It has no written reason.');
    } catch (e) {
      add(where, `It could not be read (${(e as Error).message}).`);
    }
    prev = v;
  }

  // The audit chain and the versions must tell the same story.
  const lockRecords = (study.audit ?? []).filter((r) => r.kind === 'plan.locked' || r.kind === 'plan.amended');
  if (lockRecords.length !== (study.versions ?? []).length) {
    add('study', `The audit chain records ${lockRecords.length} lock${lockRecords.length === 1 ? '' : 's'} but the study has ${study.versions?.length ?? 0} version${study.versions?.length === 1 ? '' : 's'}.`);
  }
  lockRecords.forEach((r, i) => {
    const v = study.versions?.[i];
    if (v && r.data.lockSha256 !== v.lockSha256) add(`version ${i + 1}`, 'Its lock hash differs from the one in the audit chain.');
    if (v) {
      const openedBefore = (study.audit ?? []).some((x) => x.kind === 'results.opened' && x.seq < r.seq);
      if (openedBefore !== v.amendedAfterResultsOpened) add(`version ${i + 1}`, 'Its "amended after results were seen" flag does not match the audit chain.');
    }
  });
  const known = new Set((study.versions ?? []).map((v) => v.lockSha256));
  for (const r of study.audit ?? []) {
    if ((r.kind === 'results.opened' || r.kind === 'review.decided' || r.kind === 'reference.versioned') && !known.has(String(r.data.lockSha256))) {
      add('audit', `Record ${r.seq + 1} refers to a version this study does not have.`);
    }
  }
  // Reference versions (#287 PV8): numbered 2, 3, … per lock, each linked to the one before, each hash as recorded.
  const lastRef = new Map<string, { number: number; sha256: string }>();
  for (const r of study.audit ?? []) {
    if (r.kind !== 'reference.versioned') continue;
    const lock = String(r.data.lockSha256);
    const prevRef = lastRef.get(lock) ?? { number: 1, sha256: lock };
    const where = `reference version ${String(r.data.number)}`;
    if (r.data.number !== prevRef.number + 1) add(where, `It is numbered ${String(r.data.number)} after version ${prevRef.number}: a reference version is missing or out of order.`);
    if (r.data.parentSha256 !== prevRef.sha256) add(where, 'It does not link to the reference version before it.');
    try {
      const sha = await referenceVersionSha256({
        lockSha256: lock,
        number: Number(r.data.number),
        parentSha256: String(r.data.parentSha256),
        corrections: (r.data.corrections as ReferenceCorrection[]) ?? [],
      });
      if (sha !== r.data.sha256) add(where, 'Its corrections do not match its recorded hash.');
    } catch (e) {
      add(where, `It could not be read (${(e as Error).message}).`);
    }
    lastRef.set(lock, { number: Number(r.data.number), sha256: String(r.data.sha256) });
  }
  const tomb = (study.audit ?? []).some((r) => r.kind === 'study.tombstoned');
  if (tomb !== (study.tombstone !== null)) add('study', 'Whether the study was set aside differs from its audit chain.');
  const sup = (study.audit ?? []).find((r) => r.kind === 'study.superseded');
  if ((sup ? String(sup.data.by) : null) !== study.supersededBy) add('study', 'The study that follows this one differs from its audit chain.');
  if ((study.versions?.length ?? 0) > 0 && study.draft !== null) add('study', 'A locked study still has an editable draft.');

  return { ok: problems.length === 0, problems, auditHead: audit.head, headLockSha256: headVersion(study)?.lockSha256 ?? null };
}

/** Pretty JSON of a study, for the JSON view and exports. Keys in canonical order. */
export function studyJson(study: Study): string {
  return JSON.stringify(JSON.parse(canonicalV2(study)), null, 2);
}
