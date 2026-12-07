/**
 * Where the monitoring audit log (`tamias.audit.v1`, see
 * `src/lib/monitor/audit-log.ts`) is kept: in the profile-data IndexedDB
 * store, one key per profile through `profileScope`, next to the profile's
 * monitoring records. Nothing leaves the device.
 *
 * Appends are serialised: inside this window by a queue, across windows of
 * the same profile by a Web Lock when the browser has them. Each append reads
 * the stored chain, adds records to its end and writes it back, so a second
 * window extends the chain instead of overwriting it.
 *
 * When IndexedDB is missing or refuses (a private window, a sandboxed frame),
 * or a write does not stick, the log lives in memory for the rest of the
 * session, like the other session stores (`src/lib/fs/storage-probe.ts`), and
 * `persistent()` turns false so the panel can say so.
 *
 * The stored chain is returned as stored, never repaired: verification has
 * to see an edit.
 */

import { AUDIT_SCHEMA, appendAuditRecord, type AuditEvent, type AuditRecord } from '../monitor/audit-log';
import { warnStorage } from '../fs/storage-probe';
import { profileScope } from '../workspace/profiles';
import { profileDataKV, type AsyncKV } from './profile-data';

const KEY = 'tamias.data.monitorAudit.v1';

/** What is stored under the key. */
interface StoredAuditLog {
  schema: typeof AUDIT_SCHEMA;
  records: AuditRecord[];
}

type Read = { kind: 'stored'; records: AuditRecord[] } | { kind: 'empty' } | { kind: 'unreadable' };

export interface AuditStore {
  /** The profile's log, oldest first. */
  load(profileId: string): Promise<AuditRecord[]>;
  /**
   * Append events in order; resolves with the records written. Pass a
   * function to decide the events from the log as it stands inside the
   * append (for example to raise each alarm once).
   */
  append(profileId: string, events: readonly AuditEvent[] | ((log: readonly AuditRecord[]) => readonly AuditEvent[])): Promise<AuditRecord[]>;
  /** False once the log lives in memory only. */
  persistent(): boolean;
}

interface LockManagerLike {
  request<T>(name: string, cb: () => Promise<T>): Promise<T>;
}

function webLocks(): LockManagerLike | null {
  const nav = typeof navigator === 'undefined' ? undefined : (navigator as Navigator & { locks?: LockManagerLike });
  return nav?.locks && typeof nav.locks.request === 'function' ? nav.locks : null;
}

export function createAuditStore(opts: { kv?: AsyncKV; locks?: LockManagerLike | null } = {}): AuditStore {
  const kv = () => opts.kv ?? profileDataKV();
  const locks = opts.locks === undefined ? webLocks() : opts.locks;
  const memory = new Map<string, AuditRecord[]>();
  const queues = new Map<string, Promise<unknown>>();
  let persistent = true;

  const keyOf = (profileId: string) => profileScope(profileId).key(KEY);

  function fallBack(why: unknown): void {
    if (persistent) warnStorage('Monitoring audit log', why);
    persistent = false;
  }

  async function readStored(profileId: string): Promise<Read> {
    let v: unknown;
    try {
      v = await kv().get(keyOf(profileId));
    } catch (e) {
      fallBack(e);
      return { kind: 'unreadable' };
    }
    if (v === null || v === undefined) return { kind: 'empty' };
    const s = v as Partial<StoredAuditLog>;
    if (s.schema === AUDIT_SCHEMA && Array.isArray(s.records)) return { kind: 'stored', records: s.records };
    // A format this version does not know: never overwrite it.
    fallBack(new Error(`stored audit log has an unknown format (${String(s.schema)})`));
    return { kind: 'unreadable' };
  }

  /** The stored chain, or this session's copy when storage has fallen behind it. */
  async function current(profileId: string): Promise<AuditRecord[]> {
    const mem = memory.get(profileId) ?? [];
    const read = await readStored(profileId);
    if (read.kind !== 'stored') return mem;
    const stored = read.records;
    // Our copy extends the stored chain (a write did not stick): keep ours.
    if (mem.length > stored.length && (stored.length === 0 || mem[stored.length - 1]?.hash === stored[stored.length - 1]?.hash)) {
      return mem;
    }
    return stored;
  }

  async function write(profileId: string, records: AuditRecord[]): Promise<void> {
    memory.set(profileId, records);
    if (!persistent) return;
    const value: StoredAuditLog = { schema: AUDIT_SCHEMA, records };
    try {
      await kv().set(keyOf(profileId), value);
      const back = await readStored(profileId);
      if (back.kind !== 'stored' || back.records.length !== records.length) fallBack(new Error('the write did not stick'));
    } catch (e) {
      fallBack(e);
    }
  }

  function serial<T>(profileId: string, fn: () => Promise<T>): Promise<T> {
    const run = () => (locks ? locks.request(`tamias-monitor-audit:${keyOf(profileId)}`, fn) : fn());
    const prev = queues.get(profileId) ?? Promise.resolve();
    const next = prev.then(run, run);
    queues.set(
      profileId,
      next.catch(() => undefined),
    );
    return next;
  }

  return {
    async load(profileId) {
      return [...(await current(profileId))];
    },
    append(profileId, events) {
      return serial(profileId, async () => {
        let log = await current(profileId);
        const list = typeof events === 'function' ? events(log) : events;
        if (list.length === 0) return [];
        const added: AuditRecord[] = [];
        for (const e of list) {
          const r = await appendAuditRecord(log, e);
          log = [...log, r];
          added.push(r);
        }
        await write(profileId, log);
        return added;
      });
    },
    persistent: () => persistent,
  };
}

let shared: AuditStore | null = null;
/** The app's audit store (IndexedDB, memory fallback). */
export function monitorAuditStore(): AuditStore {
  shared ??= createAuditStore();
  return shared;
}
