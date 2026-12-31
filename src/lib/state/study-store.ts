/**
 * Where locked-plan studies (`src/lib/plan/study.ts`, #258) are kept: in the
 * profile-data IndexedDB store, one key per profile through `profileScope`,
 * next to the profile's other working data. Nothing leaves the device.
 *
 * The stored value holds every study of the profile and an index chain: a
 * `tamias.audit.v1` chain with one record per study created, locked, amended,
 * superseded or set aside. The index is what makes a study that disappears
 * from storage, or a study written into storage without TAMIAS, detectable
 * ({@link verifyStudies}).
 *
 * There is no delete. A study can only be set aside (a tombstone), and stays
 * listed in the export. Profile deletion removes the key with the rest of the
 * profile's data.
 *
 * Writes are serialised: inside this window by a queue, across windows of the
 * same profile by a Web Lock when the browser has them. A write that does not
 * stick (a private window, a busy database) is an error, never a silent
 * in-memory copy: a lock the user believes is saved must be saved. A stored
 * value in a format this version does not know is never overwritten.
 *
 * API for the plan UI (P2) and the results engine (S2):
 *   const store = studyStore();
 *   const s = await store.create(profileId, draft, ctx);           // plan.created
 *   await store.saveDraft(profileId, s.id, draft);                  // before the lock only
 *   await store.lock(profileId, s.id, fingerprint, ctx);            // version 1
 *   await store.amend(profileId, s.id, { plan, reason, data? }, ctx); // version k+1, or NewStudyRequiredError
 *   const { analysis } = await store.openResults(profileId, s.id, ctx); // the gate + results.opened
 *   computeResults(analysis, units);                                // S2 takes a LockedAnalysis
 *   await store.recordReview(profileId, s.id, item, ctx);           // review.decided
 *   await store.saveReferenceVersion(profileId, s.id, item, ctx);   // reference.versioned
 *   await store.startFollowing(profileId, s.id, draft, ctx);        // the linked new study
 *   await store.tombstone(profileId, s.id, reason, ctx);            // set aside, never deleted
 *   await store.verify(profileId, { anchors });                     // changes can be detected
 *   await store.exportJson(profileId);                              // every study, with status
 */
import { appendAuditRecord, verifyAuditLog, AUDIT_SCHEMA, type AuditEvent, type AuditHead, type AuditRecord } from '../monitor/audit-log';
import { canonicalV2 } from '../plan/canonical';
import type { DataFingerprint } from '../plan/fingerprint';
import type { AnalysisPlan } from '../plan/plan';
import {
  amendStudy,
  createStudy,
  headVersion,
  lockStudy,
  openResults,
  recordReferenceVersion,
  recordReviewDecision,
  startFollowingStudy,
  tombstoneStudy,
  updateDraft,
  verifyStudy,
  versionStatus,
  type LockedAnalysis,
  type Study,
  type StudyContext,
  type StudyProblem,
} from '../plan/study';
import { profileScope } from '../workspace/profiles';
import { profileDataKV, type AsyncKV } from './profile-data';

const KEY = 'tamias.data.studies.v1';
export const STUDIES_SCHEMA = 'tamias.studies.v1' as const;

/** What is stored under the key. */
export interface StoredStudies {
  schema: typeof STUDIES_SCHEMA;
  audit: typeof AUDIT_SCHEMA;
  studies: Study[];
  /** The profile's index chain of study events. */
  index: AuditRecord[];
}

/** Studies could not be read or saved. */
export class StudyStorageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StudyStorageError';
  }
}

export interface ProfileVerification {
  ok: boolean;
  /** Problems with the profile as a whole (the index chain, missing or unknown studies). */
  problems: StudyProblem[];
  /** Per study, by id. */
  studies: Record<string, { ok: boolean; problems: StudyProblem[]; auditHead: AuditHead | null; headLockSha256: string | null }>;
  /** Head of the index chain: record it outside TAMIAS to detect a rewrite of the whole store. */
  indexHead: AuditHead | null;
}

export interface StudyStore {
  list(profileId: string): Promise<Study[]>;
  get(profileId: string, studyId: string): Promise<Study | null>;
  create(profileId: string, draft: AnalysisPlan, ctx: { actor: string; now?: string }): Promise<Study>;
  saveDraft(profileId: string, studyId: string, draft: AnalysisPlan): Promise<Study>;
  lock(profileId: string, studyId: string, data: DataFingerprint, ctx: StudyContext): Promise<Study>;
  amend(profileId: string, studyId: string, change: { plan: AnalysisPlan; data?: DataFingerprint; reason: string }, ctx: StudyContext): Promise<Study>;
  openResults(profileId: string, studyId: string, ctx: StudyContext & { version?: number; acceptBuildChange?: boolean }): Promise<{ study: Study; analysis: LockedAnalysis }>;
  recordReview(profileId: string, studyId: string, item: Parameters<typeof recordReviewDecision>[1], ctx: { actor: string; now?: string }): Promise<Study>;
  /** Corrections from review as the next reference version (#287 PV8); the locked versions do not change. */
  saveReferenceVersion(profileId: string, studyId: string, item: Parameters<typeof recordReferenceVersion>[1], ctx: { actor: string; now?: string }): Promise<Study>;
  startFollowing(profileId: string, studyId: string, draft: AnalysisPlan, ctx: { actor: string; now?: string }): Promise<{ prev: Study; next: Study }>;
  tombstone(profileId: string, studyId: string, reason: string, ctx: { actor: string; now?: string }): Promise<Study>;
  verify(profileId: string, opts?: { anchors?: { index?: AuditHead; studies?: Record<string, AuditHead> } }): Promise<ProfileVerification>;
  /** Every study in the profile, with its status and hashes, as pretty JSON (the JSON view). */
  exportJson(profileId: string, meta?: { exportedAt?: string }): Promise<string>;
}

interface LockManagerLike {
  request<T>(name: string, cb: () => Promise<T>): Promise<T>;
}

function webLocks(): LockManagerLike | null {
  const nav = typeof navigator === 'undefined' ? undefined : (navigator as Navigator & { locks?: LockManagerLike });
  return nav?.locks && typeof nav.locks.request === 'function' ? nav.locks : null;
}

const empty = (): StoredStudies => ({ schema: STUDIES_SCHEMA, audit: AUDIT_SCHEMA, studies: [], index: [] });

function indexEvent(s: Study, actor: string): AuditEvent | null {
  const last = s.audit[s.audit.length - 1];
  if (!last) return null;
  const head = headVersion(s);
  const data: Record<string, unknown> = { studyId: s.id, studyAuditHead: { seq: last.seq, hash: last.hash } };
  if (last.kind === 'plan.locked' || last.kind === 'plan.amended') Object.assign(data, { version: head!.version, lockSha256: head!.lockSha256 });
  if (last.kind === 'study.superseded') data.by = s.supersededBy;
  if (last.kind === 'plan.created') data.follows = s.follows;
  return { kind: last.kind, actor, data };
}

/** Index events worth a record: the ones that change which studies and versions exist. */
const INDEXED = new Set(['plan.created', 'plan.locked', 'plan.amended', 'study.superseded', 'study.tombstoned']);

/** Check the profile's studies against the index chain, and each study on its own. */
async function verifyStudies(state: StoredStudies, opts: { anchors?: { index?: AuditHead; studies?: Record<string, AuditHead> } } = {}): Promise<ProfileVerification> {
  const problems: StudyProblem[] = [];
  const add = (where: string, message: string) => problems.push({ where, message });
  const idx = await verifyAuditLog(state.index, opts.anchors?.index ? { anchor: opts.anchors.index } : {});
  if (!idx.ok && idx.broken) add('index', `Record ${idx.broken.index + 1}: ${idx.broken.message}.`);
  const byId = new Map(state.studies.map((s) => [s.id, s]));
  if (byId.size !== state.studies.length) add('index', 'Two stored studies have the same id.');
  const indexed = new Map<string, AuditRecord[]>();
  for (const r of state.index) {
    const id = String(r.data.studyId);
    indexed.set(id, [...(indexed.get(id) ?? []), r]);
  }
  for (const id of indexed.keys()) if (!byId.has(id)) add('index', `Study ${id} is in the index but no longer stored: it was removed outside TAMIAS.`);
  for (const s of state.studies) {
    const recs = indexed.get(s.id);
    if (!recs) {
      add('index', `Study ${s.id} is stored but not in the index: it was written outside TAMIAS.`);
      continue;
    }
    const locks = recs.filter((r) => r.kind === 'plan.locked' || r.kind === 'plan.amended');
    if (locks.length !== s.versions.length) add('index', `Study ${s.id}: the index records ${locks.length} locked version(s), the study has ${s.versions.length}.`);
    const lastLock = locks[locks.length - 1];
    if (lastLock && lastLock.data.lockSha256 !== headVersion(s)?.lockSha256) add('index', `Study ${s.id}: its latest version differs from the one in the index.`);
    if (recs.some((r) => r.kind === 'study.tombstoned') !== (s.tombstone !== null)) add('index', `Study ${s.id}: whether it was set aside differs from the index.`);
  }
  const studies: ProfileVerification['studies'] = {};
  for (const s of state.studies) {
    const anchor = opts.anchors?.studies?.[s.id];
    const v = await verifyStudy(s, anchor ? { anchor } : {});
    studies[s.id] = v;
  }
  const ok = problems.length === 0 && Object.values(studies).every((v) => v.ok);
  return { ok, problems, studies, indexHead: idx.head };
}

export function createStudyStore(opts: { kv?: AsyncKV; locks?: LockManagerLike | null } = {}): StudyStore {
  const kv = () => opts.kv ?? profileDataKV();
  const locks = opts.locks === undefined ? webLocks() : opts.locks;
  const queues = new Map<string, Promise<unknown>>();
  const keyOf = (profileId: string) => profileScope(profileId).key(KEY);

  async function read(profileId: string): Promise<StoredStudies> {
    let v: unknown;
    try {
      v = await kv().get(keyOf(profileId));
    } catch (e) {
      throw new StudyStorageError(`Studies could not be read from this browser's storage (${(e as Error).message}).`);
    }
    if (v === null || v === undefined) return empty();
    const s = v as Partial<StoredStudies>;
    if (s.schema !== STUDIES_SCHEMA || !Array.isArray(s.studies) || !Array.isArray(s.index)) {
      throw new StudyStorageError('The stored studies are in a format this version of TAMIAS does not know. They were left unchanged.');
    }
    return s as StoredStudies;
  }

  async function write(profileId: string, state: StoredStudies): Promise<void> {
    try {
      await kv().set(keyOf(profileId), state);
    } catch (e) {
      throw new StudyStorageError(`The study could not be saved (${(e as Error).message}). Nothing was changed.`);
    }
    const back = await read(profileId);
    if (canonicalV2(back.index.at(-1) ?? null) !== canonicalV2(state.index.at(-1) ?? null) || back.studies.length !== state.studies.length) {
      throw new StudyStorageError('The study could not be saved: this browser window does not keep data (for example a private window).');
    }
  }

  function serial<T>(profileId: string, fn: () => Promise<T>): Promise<T> {
    const run = () => (locks ? locks.request(`tamias-studies:${keyOf(profileId)}`, fn) : fn());
    const prev = queues.get(profileId) ?? Promise.resolve();
    const next = prev.then(run, run);
    queues.set(
      profileId,
      next.catch(() => undefined),
    );
    return next;
  }

  /** Apply `fn` to one study (or add a new one) and write it with its index record. */
  async function change<R>(
    profileId: string,
    actor: string,
    fn: (state: StoredStudies) => Promise<{ studies: Study[]; result: R }>,
  ): Promise<R> {
    return serial(profileId, async () => {
      const state = await read(profileId);
      const { studies, result } = await fn(state);
      let index = state.index;
      const next = [...state.studies];
      for (const s of studies) {
        const at = next.findIndex((x) => x.id === s.id);
        const before = at >= 0 ? next[at]!.audit.length : 0;
        if (at >= 0) next[at] = s;
        else next.push(s);
        // One index record per new study-audit record of an indexed kind.
        for (let i = before; i < s.audit.length; i++) {
          const view = { ...s, audit: s.audit.slice(0, i + 1) };
          if (!INDEXED.has(s.audit[i]!.kind)) continue;
          const ev = indexEvent(view, actor);
          if (ev) index = [...index, await appendAuditRecord(index, ev, { now: s.audit[i]!.ts })];
        }
      }
      await write(profileId, { ...state, studies: next, index });
      return result;
    });
  }

  const find = (state: StoredStudies, id: string): Study => {
    const s = state.studies.find((x) => x.id === id);
    if (!s) throw new StudyStorageError('That study is not in this profile.');
    return s;
  };

  return {
    async list(profileId) {
      return (await read(profileId)).studies;
    },
    async get(profileId, studyId) {
      return (await read(profileId)).studies.find((s) => s.id === studyId) ?? null;
    },
    create(profileId, draft, ctx) {
      return change(profileId, ctx.actor, async () => {
        const s = await createStudy(draft, ctx);
        return { studies: [s], result: s };
      });
    },
    saveDraft(profileId, studyId, draft) {
      return change(profileId, '', async (st) => {
        const s = updateDraft(find(st, studyId), draft);
        return { studies: [s], result: s };
      });
    },
    lock(profileId, studyId, data, ctx) {
      return change(profileId, ctx.actor, async (st) => {
        const s = await lockStudy(find(st, studyId), data, ctx, st.studies);
        return { studies: [s], result: s };
      });
    },
    amend(profileId, studyId, c, ctx) {
      return change(profileId, ctx.actor, async (st) => {
        const s = await amendStudy(find(st, studyId), c, ctx);
        return { studies: [s], result: s };
      });
    },
    openResults(profileId, studyId, ctx) {
      return change(profileId, ctx.actor, async (st) => {
        const r = await openResults(find(st, studyId), ctx);
        return { studies: [r.study], result: r };
      });
    },
    recordReview(profileId, studyId, item, ctx) {
      return change(profileId, ctx.actor, async (st) => {
        const s = await recordReviewDecision(find(st, studyId), item, ctx);
        return { studies: [s], result: s };
      });
    },
    saveReferenceVersion(profileId, studyId, item, ctx) {
      return change(profileId, ctx.actor, async (st) => {
        const s = await recordReferenceVersion(find(st, studyId), item, ctx);
        return { studies: [s], result: s };
      });
    },
    startFollowing(profileId, studyId, draft, ctx) {
      return change(profileId, ctx.actor, async (st) => {
        const r = await startFollowingStudy(find(st, studyId), draft, ctx);
        return { studies: [r.prev, r.next], result: r };
      });
    },
    tombstone(profileId, studyId, reason, ctx) {
      return change(profileId, ctx.actor, async (st) => {
        const s = await tombstoneStudy(find(st, studyId), reason, ctx);
        return { studies: [s], result: s };
      });
    },
    async verify(profileId, o = {}) {
      return verifyStudies(await read(profileId), o);
    },
    async exportJson(profileId, meta = {}) {
      const state = await read(profileId);
      const check = await verifyStudies(state);
      const out = {
        schema: 'tamias.studies-export.v1',
        exportedAt: meta.exportedAt ?? new Date().toISOString(),
        note: 'Changes to these studies can be detected, not prevented: record the head hashes outside TAMIAS.',
        indexHead: check.indexHead,
        verification: { ok: check.ok, problems: check.problems },
        studies: state.studies.map((s) => ({
          id: s.id,
          status: s.tombstone ? 'set-aside' : s.supersededBy ? 'superseded' : s.versions.length ? 'locked' : 'draft',
          follows: s.follows,
          supersededBy: s.supersededBy,
          versions: versionStatus(s),
          verification: check.studies[s.id],
          study: s,
        })),
        index: state.index,
      };
      return JSON.stringify(JSON.parse(canonicalV2(out)), null, 2);
    },
  };
}

let shared: StudyStore | null = null;
/** The app's study store (IndexedDB). */
export function studyStore(): StudyStore {
  shared ??= createStudyStore();
  return shared;
}
