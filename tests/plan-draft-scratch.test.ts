/**
 * The plan draft's scratch copy (#258 P2 fix): written at once on every
 * edit, so a reload or a closed tab before the IndexedDB save lands keeps
 * the edit; cleared once the store has that edit or a newer one.
 */
import { describe, expect, it } from 'vitest';
import { draftPlan } from '../src/lib/plan/plan';
import { clearDraftScratch, readDraftScratch, writeDraftScratch } from '../src/lib/state/plan-draft-scratch';
import type { SyncKV } from '../src/lib/fs/storage-probe';

function kv(): SyncKV & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
    keys: () => [...map.keys()],
    persists: () => true,
  };
}
const plan = (title: string) => ({
  ...draftPlan({ title, domain: 'radiology', intendedUse: '', population: { description: '', sites: [] }, products: [{ id: 'A', name: 'Product A', version: '' }], productUnderTest: 'A' }),
});

describe('plan draft scratch', () => {
  it('keeps the last edit per profile and study, under a key profile deletion removes', () => {
    const s = kv();
    writeDraftScratch('alice', 'study_1', plan('one'), 1, s);
    writeDraftScratch('alice', 'study_1', plan('two'), 2, s);
    writeDraftScratch('bob', 'study_1', plan('bob'), 3, s);
    expect(readDraftScratch('alice', 'study_1', s)).toMatchObject({ rev: 2, plan: { title: 'two' } });
    expect(readDraftScratch('alice', 'study_2', s)).toBeNull();
    expect(readDraftScratch('bob', 'study_1', s)!.plan.title).toBe('bob');
    // Profile deletion removes every key that ends with the profile's suffix.
    expect([...s.map.keys()].every((k) => k.endsWith('__u_alice') || k.endsWith('__u_bob'))).toBe(true);
  });

  it('is cleared once the store has that edit, but not when a newer edit is waiting', () => {
    const s = kv();
    writeDraftScratch('alice', 'study_1', plan('one'), 1, s);
    writeDraftScratch('alice', 'study_1', plan('two'), 2, s);
    clearDraftScratch('alice', 'study_1', 1, s);
    expect(readDraftScratch('alice', 'study_1', s)!.plan.title).toBe('two');
    clearDraftScratch('alice', 'study_1', 2, s);
    expect(readDraftScratch('alice', 'study_1', s)).toBeNull();
  });

  it('ignores a value that is not a plan draft, and a storage that throws', () => {
    const s = kv();
    s.map.set('tamias.plan-draft-scratch.v1.study_1__u_alice', '{"rev":1,"plan":{"schema":"other"}}');
    expect(readDraftScratch('alice', 'study_1', s)).toBeNull();
    s.map.set('tamias.plan-draft-scratch.v1.study_1__u_alice', 'not json');
    expect(readDraftScratch('alice', 'study_1', s)).toBeNull();
    const broken: SyncKV = { ...s, setItem: () => { throw new Error('quota'); }, getItem: () => { throw new Error('denied'); } };
    expect(() => writeDraftScratch('alice', 'study_1', plan('x'), 1, broken)).not.toThrow();
    expect(readDraftScratch('alice', 'study_1', broken)).toBeNull();
  });
});
