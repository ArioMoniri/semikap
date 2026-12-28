/**
 * Monitor settings kept across a reload (#309): each change is kept at once
 * in a synchronous scratch copy, then committed: one `settings.change` audit
 * record (never two, even when a reload repeats the commit), then the
 * settings, then the copy is dropped. A copy whose record is not stored yet
 * stays for the next load.
 */
import { describe, expect, it } from 'vitest';
import type { SyncKV } from '../src/lib/fs/storage-probe';
import { createAuditStore } from '../src/lib/state/audit-store';
import {
  commitSettingsChange,
  dropPendingSettings,
  keepPendingSettings,
  readPendingSettings,
  type PendingSettingsChange,
} from '../src/lib/state/monitor-settings-scratch';
import { loadMonitorSettings, memoryKV, saveMonitorSettings } from '../src/lib/state/profile-data';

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

const change = (id: string, cusumH: number, from = 4): PendingSettingsChange => ({
  id,
  actor: 'Alice',
  settings: { reference: 'read', baselineEnd: '', minN: 20, cusumH, psiAlarm: 0.25, alpha: 0.01, stopRules: [] },
  changes: [{ setting: 'cusumH', from, to: cusumH }],
});

/** The audit store and the settings store of one profile, as the Monitor panel uses them. */
function stores() {
  const data = memoryKV();
  const audit = createAuditStore({ kv: data });
  let persistent = true;
  const deps = {
    append: async (fn: Parameters<typeof audit.append>[1]) => void (await audit.append('alice', fn)),
    save: (settings: Record<string, unknown>) => saveMonitorSettings('alice', settings, data),
    persistent: () => persistent,
  };
  const settingRecords = async () => (await audit.load('alice')).filter((r) => r.kind === 'settings.change');
  return { data, audit, deps, settingRecords, setPersistent: (p: boolean) => (persistent = p) };
}

describe('monitor settings scratch copy', () => {
  it('keeps changes in order per profile, replaces one by its id, and uses keys profile deletion removes', () => {
    const s = kv();
    keepPendingSettings('alice', change('a', 5), s);
    keepPendingSettings('alice', change('b', 6, 5), s);
    keepPendingSettings('alice', change('a', 7), s);
    keepPendingSettings('bob', change('c', 9), s);
    expect(readPendingSettings('alice', s).map((c) => [c.id, c.settings.cusumH])).toEqual([
      ['a', 7],
      ['b', 6],
    ]);
    expect(readPendingSettings('bob', s).map((c) => c.id)).toEqual(['c']);
    expect(readPendingSettings('carol', s)).toEqual([]);
    expect([...s.map.keys()].every((k) => k.endsWith('__u_alice') || k.endsWith('__u_bob'))).toBe(true);
    dropPendingSettings('alice', 'a', s);
    expect(readPendingSettings('alice', s).map((c) => c.id)).toEqual(['b']);
    dropPendingSettings('alice', 'b', s);
    expect(s.map.has([...s.map.keys()].find((k) => k.endsWith('__u_alice')) ?? '')).toBe(false);
  });

  it('ignores a value that is not a list of changes, and a storage that throws', () => {
    const s = kv();
    keepPendingSettings('alice', change('a', 5), s);
    const key = [...s.map.keys()][0]!;
    s.map.set(key, 'not json');
    expect(readPendingSettings('alice', s)).toEqual([]);
    s.map.set(key, JSON.stringify([{ id: 'x', actor: 'A', settings: {}, changes: 'nope' }, change('ok', 5)]));
    expect(readPendingSettings('alice', s).map((c) => c.id)).toEqual(['ok']);
    const broken: SyncKV = {
      ...s,
      setItem: () => {
        throw new Error('quota');
      },
      getItem: () => {
        throw new Error('denied');
      },
    };
    expect(() => keepPendingSettings('alice', change('a', 5), broken)).not.toThrow();
    expect(readPendingSettings('alice', broken)).toEqual([]);
  });

  it('a commit logs one record, keeps the settings and drops the copy', async () => {
    const s = kv();
    const { data, deps, settingRecords } = stores();
    keepPendingSettings('alice', change('a', 5), s);
    await commitSettingsChange('alice', readPendingSettings('alice', s)[0]!, deps, s);
    const recs = await settingRecords();
    expect(recs).toHaveLength(1);
    expect(recs[0]).toMatchObject({ actor: 'Alice', data: { changeId: 'a', changes: [{ setting: 'cusumH', from: 4, to: 5 }] } });
    expect((await loadMonitorSettings('alice', data))?.cusumH).toBe(5);
    expect(readPendingSettings('alice', s)).toEqual([]);
  });

  it('a commit repeated after a reload (the record was written, the copy not yet dropped) does not log twice', async () => {
    const s = kv();
    const { data, deps, settingRecords } = stores();
    keepPendingSettings('alice', change('a', 5), s);
    // The page went away after the audit append, before the settings were saved.
    await deps.append(() => [{ kind: 'settings.change', actor: 'Alice', data: { changes: change('a', 5).changes, changeId: 'a' } }]);
    expect(await loadMonitorSettings('alice', data)).toBeNull();
    // The next load commits the copy again.
    for (const c of readPendingSettings('alice', s)) await commitSettingsChange('alice', c, deps, s);
    expect(await settingRecords()).toHaveLength(1);
    expect((await loadMonitorSettings('alice', data))?.cusumH).toBe(5);
    expect(readPendingSettings('alice', s)).toEqual([]);
  });

  it('several changes commit in order: one record each, the last settings win', async () => {
    const s = kv();
    const { data, deps, settingRecords } = stores();
    keepPendingSettings('alice', change('a', 5), s);
    keepPendingSettings('alice', change('b', 6, 5), s);
    for (const c of readPendingSettings('alice', s)) await commitSettingsChange('alice', c, deps, s);
    expect((await settingRecords()).map((r) => r.data.changeId)).toEqual(['a', 'b']);
    expect((await loadMonitorSettings('alice', data))?.cusumH).toBe(6);
    expect(readPendingSettings('alice', s)).toEqual([]);
  });

  it('a commit drops only changes up to its own: a newer change waits for its commit', async () => {
    const s = kv();
    const { deps } = stores();
    keepPendingSettings('alice', change('a', 5), s);
    keepPendingSettings('alice', change('b', 6, 5), s);
    await commitSettingsChange('alice', readPendingSettings('alice', s)[0]!, deps, s);
    expect(readPendingSettings('alice', s).map((c) => c.id)).toEqual(['b']);
  });

  it('keeps the copy while the audit log is in memory only, so the next load writes the record', async () => {
    const s = kv();
    const first = stores();
    first.setPersistent(false);
    keepPendingSettings('alice', change('a', 5), s);
    await commitSettingsChange('alice', readPendingSettings('alice', s)[0]!, first.deps, s);
    expect(readPendingSettings('alice', s).map((c) => c.id)).toEqual(['a']);
    // Next load, storage works again (a fresh store: nothing of the record was kept).
    const next = stores();
    for (const c of readPendingSettings('alice', s)) await commitSettingsChange('alice', c, next.deps, s);
    expect(await next.settingRecords()).toHaveLength(1);
    expect(readPendingSettings('alice', s)).toEqual([]);
  });

  it('keeps the copy when the settings cannot be saved', async () => {
    const s = kv();
    const { deps, settingRecords } = stores();
    keepPendingSettings('alice', change('a', 5), s);
    const failing = { ...deps, save: () => Promise.reject(new Error('quota')) };
    await expect(commitSettingsChange('alice', readPendingSettings('alice', s)[0]!, failing, s)).rejects.toThrow('quota');
    expect(readPendingSettings('alice', s).map((c) => c.id)).toEqual(['a']);
    // The retry logs nothing new.
    await commitSettingsChange('alice', readPendingSettings('alice', s)[0]!, deps, s);
    expect(await settingRecords()).toHaveLength(1);
    expect(readPendingSettings('alice', s)).toEqual([]);
  });
});
