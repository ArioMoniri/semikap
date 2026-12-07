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
    expect(store.persistent()).toBe(false);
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
    expect(store.persistent()).toBe(false);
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
});
