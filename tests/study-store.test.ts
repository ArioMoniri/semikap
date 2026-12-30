/**
 * The profile's study store (#258 P1): persistence, and the lock bypass
 * routes of strict review T3, each refused or detected.
 */
import { describe, expect, it } from 'vitest';
import { buildDataFingerprint, type FileFingerprint } from '../src/lib/plan/fingerprint';
import { lockSha256, planSha256 } from '../src/lib/plan/lock';
import { draftPlan, type AnalysisPlan } from '../src/lib/plan/plan';
import { BuildChangedError, type Study, type StudyContext } from '../src/lib/plan/study';
import { memoryKV, type AsyncKV } from '../src/lib/state/profile-data';
import { createStudyStore, studyStore, StudyStorageError, type StoredStudies } from '../src/lib/state/study-store';

const KEY = 'tamias.data.studies.v1__u_alice';
const ctx: StudyContext = { actor: 'Dr A', now: '2026-12-01T10:00:00.000Z', appVersion: '0.22.0', statsVersion: 'tamias-stats-1' };
const REASON = 'The protocol threshold is 0.40, not 0.50.';
const ff = (role: FileFingerprint['role'], c: string, productId: string | null = null): FileFingerprint => ({
  role,
  productId,
  format: 'csv',
  size: 1,
  bytesSha256: c.repeat(64),
  contentSha256: c.repeat(64),
});
const DATA = buildDataFingerprint([ff('cases', 'a'), ff('reference', 'b'), ff('output', 'c', 'A')]);

function plan(): AnalysisPlan {
  return {
    ...draftPlan({
      title: 'Head CT bleed triage',
      domain: 'radiology',
      intendedUse: 'Flag non-contrast head CT with suspected haemorrhage.',
      population: { description: 'Adults, emergency department', sites: ['site-1'] },
      products: [{ id: 'A', name: 'Product A', version: '2.0' }],
      productUnderTest: 'A',
    }),
    thresholds: [{ productId: 'A', threshold: 0.5, positiveWhen: 'score>=threshold' }],
  };
}

async function setup(kv: AsyncKV = memoryKV()) {
  const store = createStudyStore({ kv, locks: null });
  const s = await store.create('alice', plan(), ctx);
  await store.lock('alice', s.id, DATA, ctx);
  return { kv, store, id: s.id };
}

const stored = async (kv: AsyncKV) => (await kv.get(KEY)) as StoredStudies;

describe('study store', () => {
  it('keeps studies per profile under a profile-scoped key, and they verify', async () => {
    const { kv, store, id } = await setup();
    expect(await kv.listKeys()).toEqual([KEY]);
    expect(studyStore()).toBe(studyStore());
    expect(await createStudyStore({ kv, locks: null }).list('bob')).toEqual([]);
    const s = (await store.get('alice', id))!;
    expect(s.versions).toHaveLength(1);
    const v = await store.verify('alice');
    expect(v.ok).toBe(true);
    expect((await stored(kv)).index.map((r) => r.kind)).toEqual(['plan.created', 'plan.locked']);
  });

  it('serialises concurrent changes into one valid index chain', async () => {
    const store = createStudyStore({ kv: memoryKV(), locks: null });
    await Promise.all(Array.from({ length: 6 }, () => store.create('alice', plan(), ctx)));
    expect(await store.list('alice')).toHaveLength(6);
    expect((await store.verify('alice')).ok).toBe(true);
  });

  it('amend, open results and review go through the store and stay verifiable', async () => {
    const { store, id } = await setup();
    const { analysis } = await store.openResults('alice', id, ctx);
    expect(analysis.version).toBe(1);
    const s = await store.amend('alice', id, { plan: { ...analysis.plan, thresholds: [{ productId: 'A', threshold: 0.4, positiveWhen: 'score>=threshold' }] } as AnalysisPlan, reason: REASON }, ctx);
    expect(s.versions[1]!.amendedAfterResultsOpened).toBe(true);
    await store.recordReview('alice', id, { itemId: 'u_91', version: 1, decision: 'confirmed-miss' }, ctx);
    const v = await store.verify('alice');
    expect(v.ok).toBe(true);
    expect(v.studies[id]!.headLockSha256).toBe(s.versions[1]!.lockSha256);
  });

  it('the new study a refused amendment asks for is linked both ways', async () => {
    const { store, id } = await setup();
    await expect(store.amend('alice', id, { plan: { ...plan(), products: [{ id: 'A', name: 'Product A', version: '2.1' }] }, reason: REASON }, ctx)).rejects.toThrow(/new study/);
    const { next } = await store.startFollowing('alice', id, { ...plan(), products: [{ id: 'A', name: 'Product A', version: '2.1' }] }, ctx);
    expect(next.follows).toBe(id);
    expect((await store.get('alice', id))!.supersededBy).toBe(next.id);
    expect((await store.verify('alice')).ok).toBe(true);
  });

  it('refuses to report saved when the write does not stick', async () => {
    const dropping: AsyncKV = { ...memoryKV(), get: async () => null, set: async () => undefined };
    const store = createStudyStore({ kv: dropping, locks: null });
    await expect(store.create('alice', plan(), ctx)).rejects.toThrow(StudyStorageError);
  });

  it('never overwrites a stored value in a format it does not know', async () => {
    const kv = memoryKV();
    await kv.set(KEY, { schema: 'tamias.studies.v9', studies: [] });
    const store = createStudyStore({ kv, locks: null });
    await expect(store.create('alice', plan(), ctx)).rejects.toThrow(/format this version of TAMIAS does not know/);
    expect(await kv.get(KEY)).toEqual({ schema: 'tamias.studies.v9', studies: [] });
  });

  it('the export lists every study with its status, including set-aside ones', async () => {
    const { store, id } = await setup();
    await store.tombstone('alice', id, 'Wrong cohort exported from the archive.', ctx);
    const other = await store.create('alice', plan(), ctx);
    const out = JSON.parse(await store.exportJson('alice', { exportedAt: '2026-12-02T00:00:00.000Z' }));
    expect(out.studies.map((s: { id: string; status: string }) => [s.id, s.status])).toEqual([
      [id, 'set-aside'],
      [other.id, 'draft'],
    ]);
    expect(out.note).toMatch(/can be detected/);
    expect(out.verification.ok).toBe(true);
    expect(out.indexHead.seq).toBe(3);
  });
});

describe('bypass routes (strict review T3): each fails or is detected', () => {
  it('there is no delete: the store has no delete method, and a study can only be set aside', async () => {
    const { store } = await setup();
    expect('delete' in store).toBe(false);
    expect('unlock' in store).toBe(false);
  });

  it('delete and recreate through the app: the new lock discloses the earlier study on the same data', async () => {
    const { store, id } = await setup();
    await store.tombstone('alice', id, 'Starting again with another threshold.', ctx);
    const again = await store.create('alice', { ...plan(), thresholds: [{ productId: 'A', threshold: 0.3, positiveWhen: 'score>=threshold' }] }, ctx);
    const locked = await store.lock('alice', again.id, DATA, ctx);
    expect(locked.versions[0]!.sameDataInOtherStudies).toEqual([id]);
    expect((await store.list('alice')).map((s) => s.id)).toEqual([id, again.id]);
  });

  it('delete through storage: a study removed from the stored value is detected by the index', async () => {
    const { kv, store, id } = await setup();
    const st = await stored(kv);
    await kv.set(KEY, { ...st, studies: [] });
    const v = await store.verify('alice');
    expect(v.ok).toBe(false);
    expect(v.problems).toContainEqual({ where: 'index', message: `Study ${id} is in the index but no longer stored: it was removed outside TAMIAS.` });
  });

  it('recreate through storage: a study written into storage without TAMIAS is detected', async () => {
    const { kv, store } = await setup();
    const st = await stored(kv);
    const copy: Study = { ...structuredClone(st.studies[0]!), id: 'study_forged' };
    await kv.set(KEY, { ...st, studies: [...st.studies, copy] });
    const v = await store.verify('alice');
    expect(v.problems).toContainEqual({ where: 'index', message: 'Study study_forged is stored but not in the index: it was written outside TAMIAS.' });
  });

  it('edited storage: a threshold changed in a locked version is detected', async () => {
    const { kv, store, id } = await setup();
    const st = await stored(kv);
    st.studies[0]!.versions[0]!.plan.thresholds[0]!.threshold = 0.3;
    await kv.set(KEY, st);
    const v = await store.verify('alice');
    expect(v.ok).toBe(false);
    expect(v.studies[id]!.problems[0]).toEqual({ where: 'version 1', message: 'Its plan does not match its recorded hash: the plan was changed after it was locked.' });
  });

  it('edited storage with every study hash rebuilt is still caught by the profile index', async () => {
    const { kv, store, id } = await setup();
    const st = await stored(kv);
    const v1 = st.studies[0]!.versions[0]!;
    v1.plan.thresholds[0]!.threshold = 0.3;
    v1.planSha256 = await planSha256(v1.plan);
    const { plan: _p, data: _d, lockSha256: _l, ...body } = v1;
    v1.lockSha256 = await lockSha256(body);
    await kv.set(KEY, st);
    const v = await store.verify('alice');
    expect(v.ok).toBe(false);
    expect(v.problems).toContainEqual({ where: 'index', message: `Study ${id}: its latest version differs from the one in the index.` });
    expect(v.studies[id]!.problems).toContainEqual({ where: 'version 1', message: 'Its lock hash differs from the one in the audit chain.' });
  });

  it('rolling a study back to before its amendment is detected', async () => {
    const { kv, store, id } = await setup();
    const before = structuredClone((await stored(kv)).studies[0]!);
    await store.amend('alice', id, { plan: { ...plan(), alpha: 0.01 }, reason: REASON }, ctx);
    const st = await stored(kv);
    await kv.set(KEY, { ...st, studies: [before] });
    const v = await store.verify('alice');
    expect(v.problems).toContainEqual({ where: 'index', message: `Study ${id}: the index records 2 locked version(s), the study has 1.` });
  });

  it('a parameter added outside the schema, with hashes rebuilt, is detected as not a plan field', async () => {
    const { kv, store, id } = await setup();
    const st = await stored(kv);
    const v1 = st.studies[0]!.versions[0]!;
    (v1.plan as unknown as Record<string, unknown>).iouSlider = 0.3;
    v1.planSha256 = await planSha256(v1.plan);
    await kv.set(KEY, st);
    const v = await store.verify('alice');
    expect(v.studies[id]!.problems.map((p) => p.message)).toContain('Its plan is not a valid locked plan (iouSlider is not a plan field).');
  });

  it('a whole store rewritten consistently is caught by an index head recorded outside TAMIAS', async () => {
    const { kv, store } = await setup();
    const anchor = (await store.verify('alice')).indexHead!;
    await kv.delete(KEY);
    const s = await store.create('alice', plan(), ctx);
    await store.lock('alice', s.id, DATA, ctx);
    expect((await store.verify('alice')).ok).toBe(true);
    const v = await store.verify('alice', { anchors: { index: anchor } });
    expect(v.ok).toBe(false);
    expect(v.problems[0]!.where).toBe('index');
  });

  it('a new app version: results are refused until the change is accepted, and the opening is recorded', async () => {
    const { store, id } = await setup();
    const later = { ...ctx, appVersion: '0.23.0' };
    await expect(store.openResults('alice', id, later)).rejects.toThrow(BuildChangedError);
    expect((await store.get('alice', id))!.audit.some((r) => r.kind === 'results.opened')).toBe(false);
    const { study } = await store.openResults('alice', id, { ...later, acceptBuildChange: true });
    expect(study.audit.at(-1)!.data).toMatchObject({ appVersion: '0.23.0', buildMatches: false });
    expect((await store.verify('alice')).ok).toBe(true);
  });
});
