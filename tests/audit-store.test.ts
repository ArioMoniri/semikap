import { describe, expect, it } from 'vitest';
import { verifyAuditLog } from '../src/lib/monitor/audit-log';
import { createAuditStore } from '../src/lib/state/audit-store';
import { memoryKV, type AsyncKV } from '../src/lib/state/profile-data';

const ev = (n: number) => ({ kind: 'export' as const, actor: 'Dr A', data: { file: `f${n}` } });

describe('monitoring audit store', () => {
  it('appends per profile and never mixes profiles', async () => {
    const kv = memoryKV();
    const store = createAuditStore({ kv });
    await store.append('alice', [ev(1), ev(2)]);
    await store.append('bob', [ev(3)]);
    expect((await store.load('alice')).map((r) => r.data.file)).toEqual(['f1', 'f2']);
    expect((await store.load('bob')).map((r) => r.seq)).toEqual([0]);
    expect(kv.keys().every((k) => /tamias\.data\.monitorAudit\.v1__u_(alice|bob)$/.test(k))).toBe(true);
  });

  it('serialises concurrent appends into one valid chain', async () => {
    const store = createAuditStore({ kv: memoryKV() });
    await Promise.all(Array.from({ length: 12 }, (_, i) => store.append('p', [ev(i)])));
    const log = await store.load('p');
    expect(log.map((r) => r.seq)).toEqual(Array.from({ length: 12 }, (_, i) => i));
    expect((await verifyAuditLog(log)).ok).toBe(true);
  });

  it('decides events from the log inside the append, so concurrent callers do not duplicate them', async () => {
    const store = createAuditStore({ kv: memoryKV() });
    const once = (log: readonly { data: Record<string, unknown> }[]) => (log.some((r) => r.data.file === 'once') ? [] : [{ ...ev(0), data: { file: 'once' } }]);
    await Promise.all([store.append('p', once), store.append('p', once), store.append('p', once)]);
    expect((await store.load('p')).map((r) => r.data.file)).toEqual(['once']);
  });

  it('continues the chain after a reload', async () => {
    const kv = memoryKV();
    await createAuditStore({ kv }).append('p', [ev(1)]);
    const again = createAuditStore({ kv });
    const added = await again.append('p', [ev(2)]);
    expect(added.map((r) => r.seq)).toEqual([1]);
    const log = await again.load('p');
    expect(log[1]!.prev).toBe(log[0]!.hash);
    expect((await verifyAuditLog(log)).ok).toBe(true);
  });

  it('keeps the log in memory for the session when storage drops writes', async () => {
    // Like IndexedDB in a private window: reads return nothing, writes vanish.
    const dead: AsyncKV = { get: async () => null, set: async () => undefined, delete: async () => undefined };
    const store = createAuditStore({ kv: dead });
    await store.append('p', [ev(1)]);
    await store.append('p', [ev(2)]);
    const log = await store.load('p');
    expect(log.map((r) => r.seq)).toEqual([0, 1]);
    expect((await verifyAuditLog(log)).ok).toBe(true);
    expect(store.persistent('p')).toBe(false);
  });

  it('keeps working in memory when storage throws', async () => {
    const broken: AsyncKV = {
      get: async () => {
        throw new Error('UnknownError');
      },
      set: async () => {
        throw new Error('UnknownError');
      },
      delete: async () => undefined,
    };
    const store = createAuditStore({ kv: broken });
    await store.append('p', [ev(1), ev(2)]);
    expect((await store.load('p')).length).toBe(2);
    expect(store.persistent('p')).toBe(false);
  });

  it('returns a stored log as it is, so verification can see tampering', async () => {
    const kv = memoryKV();
    const store = createAuditStore({ kv });
    await store.append('p', [ev(1), ev(2), ev(3)]);
    const key = kv.keys()[0]!;
    const saved = (await kv.get(key)) as { records: { data: { file: string } }[] };
    saved.records[1]!.data.file = 'edited';
    await kv.set(key, saved);
    const fresh = createAuditStore({ kv });
    const v = await verifyAuditLog(await fresh.load('p'));
    expect(v.broken).toMatchObject({ index: 1, reason: 'hash' });
  });

  it('appends after an edited record without repairing the chain', async () => {
    const kv = memoryKV();
    const store = createAuditStore({ kv });
    await store.append('p', [ev(1), ev(2)]);
    const key = kv.keys()[0]!;
    const saved = (await kv.get(key)) as { records: { data: { file: string } }[] };
    saved.records[0]!.data.file = 'edited';
    await kv.set(key, saved);
    const fresh = createAuditStore({ kv });
    // The new record still links to the stored head, so the break stays visible.
    await fresh.append('p', [ev(3)]);
    const v = await verifyAuditLog(await fresh.load('p'));
    expect(v.broken).toMatchObject({ index: 0, reason: 'hash' });
    expect((await fresh.load('p')).length).toBe(3);
  });

  it('keeps storage trouble to the profile that had it', async () => {
    const kv = memoryKV();
    let failBob = true;
    const flaky: AsyncKV = {
      get: (k) => (failBob && k.endsWith('_bob') ? Promise.reject(new Error('UnknownError')) : kv.get(k)),
      set: (k, v) => kv.set(k, v),
      delete: (k) => kv.delete(k),
    };
    const store = createAuditStore({ kv: flaky });
    await store.append('bob', [ev(1)]);
    await store.append('alice', [ev(2)]);
    expect(store.persistent('bob')).toBe(false);
    expect(store.persistent('alice')).toBe(true);
    expect(kv.keys().some((k) => k.endsWith('_alice'))).toBe(true);
    // Once bob's storage answers again, his next append is stored too.
    failBob = false;
    await store.append('bob', [ev(3)]);
    expect(store.persistent('bob')).toBe(true);
    expect((await createAuditStore({ kv }).load('bob')).map((r) => r.data.file)).toEqual(['f1', 'f3']);
  });

  it('keeps an unknown stored format untouched for that profile only', async () => {
    const kv = memoryKV();
    const store = createAuditStore({ kv });
    await store.append('alice', [ev(0)]);
    const bobKey = kv.keys()[0]!.replace(/_alice$/, '_bob');
    await kv.set(bobKey, { schema: 'tamias.audit.v99', records: [] });
    await store.append('bob', [ev(1)]);
    expect(store.persistent('bob')).toBe(false);
    expect(await kv.get(bobKey)).toEqual({ schema: 'tamias.audit.v99', records: [] });
    expect((await store.load('bob')).length).toBe(1);
    await store.append('alice', [ev(2)]);
    expect(store.persistent('alice')).toBe(true);
    expect(((await kv.get(kv.keys().find((k) => k.endsWith('_alice'))!)) as { records: unknown[] }).records.length).toBe(2);
  });

  it('tries storage again on the next append after a transient write error', async () => {
    const kv = memoryKV();
    let failures = 1;
    const once: AsyncKV = {
      get: (k) => kv.get(k),
      set: (k, v) => (failures-- > 0 ? Promise.reject(new Error('TransactionInactiveError')) : kv.set(k, v)),
      delete: (k) => kv.delete(k),
    };
    const store = createAuditStore({ kv: once });
    await store.append('p', [ev(1)]);
    expect(store.persistent('p')).toBe(false);
    await store.append('p', [ev(2)]);
    expect(store.persistent('p')).toBe(true);
    // Both records reached storage, in one valid chain.
    const fresh = await createAuditStore({ kv }).load('p');
    expect(fresh.map((r) => r.data.file)).toEqual(['f1', 'f2']);
    expect((await verifyAuditLog(fresh)).ok).toBe(true);
  });

  it('never writes over a stored chain it could not read, and adds its records after it later', async () => {
    const kv = memoryKV();
    await createAuditStore({ kv }).append('p', [ev(1), ev(2)]);
    let readFails = true;
    const flaky: AsyncKV = {
      get: (k) => (readFails ? Promise.reject(new Error('UnknownError')) : kv.get(k)),
      set: (k, v) => kv.set(k, v),
      delete: (k) => kv.delete(k),
    };
    const store = createAuditStore({ kv: flaky });
    await store.append('p', [ev(3)]);
    expect(store.persistent('p')).toBe(false);
    // The stored chain is intact: the record made while it was unreadable was not written over it.
    expect(((await kv.get(kv.keys()[0]!)) as { records: unknown[] }).records.length).toBe(2);
    readFails = false;
    await store.append('p', [ev(4)]);
    expect(store.persistent('p')).toBe(true);
    const log = await createAuditStore({ kv }).load('p');
    expect(log.map((r) => r.data.file)).toEqual(['f1', 'f2', 'f3', 'f4']);
    expect((await verifyAuditLog(log)).ok).toBe(true);
  });

  it('deletes a profile log from storage and memory, leaving other profiles', async () => {
    const kv = memoryKV();
    const store = createAuditStore({ kv });
    await store.append('alice', [ev(1)]);
    await store.append('bob', [ev(2)]);
    await store.delete('alice');
    expect(await store.load('alice')).toEqual([]);
    expect(kv.keys().every((k) => k.endsWith('_bob'))).toBe(true);
    expect((await store.load('bob')).length).toBe(1);
    // A new log for the deleted profile starts from the beginning.
    expect((await store.append('alice', [ev(3)])).map((r) => r.seq)).toEqual([0]);
  });
});
