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
 * Storage trouble is handled per profile; one profile's problem never moves
 * another profile's log to memory.
 *
 * - A read or write that throws, or a write that does not stick (a private
 *   window, a sandboxed frame, a busy database), keeps the new records in
 *   memory and `persistent(profileId)` turns false. The next append tries
 *   storage again: if the stored chain can be read, the records kept in
 *   memory are added to its end (with their original times) and written, and
 *   `persistent` turns true again. A chain is never written over a stored one
 *   that could not be read.
 * - A stored log in a format this version does not know is never touched:
 *   that profile's log stays in memory for the session.
 *
 * The stored chain is returned as stored, never repaired: verification has
 * to see an edit.
 */

import { AUDIT_SCHEMA, appendAuditRecord, type AuditEvent, type AuditRecord } from '../monitor/audit-log';
import { warnStorage } from '../fs/storage-probe';
import { profileScope } from '../workspace/profiles';
import { profileDataKV, type AsyncKV } from './profile-data';

const KEY = 'tamias.data.monitorAudit.v1';

/**
 * Dispatched on window (detail: the profile id) after records are appended,
 * so readers outside the Monitor page (the rail's warning dot, Home's alert
 * card) count the alarms again.
 */
export const MONITOR_AUDIT_EVENT = 'tamias:monitor-audit';

function announce(profileId: string): void {
  if (typeof window === 'undefined' || typeof CustomEvent !== 'function') return;
  window.dispatchEvent(new CustomEvent(MONITOR_AUDIT_EVENT, { detail: profileId }));
}

/** What is stored under the key. */
interface StoredAuditLog {
  schema: typeof AUDIT_SCHEMA;
  records: AuditRecord[];
}

type Read = { kind: 'stored'; records: AuditRecord[] } | { kind: 'empty' } | { kind: 'unreadable' };

/**
 * Per profile: `stored` while storage works, `retry` after a transient
 * error (try again on the next append), `memory` when the stored log has an
 * unknown format (never touch it this session).
 */
type Mode = 'stored' | 'retry' | 'memory';

export interface AuditStore {
  /** The profile's log, oldest first. */
  load(profileId: string): Promise<AuditRecord[]>;
  /**
   * Append events in order; resolves with the records written. Pass a
   * function to decide the events from the log as it stands inside the
   * append (for example to raise each alarm once).
   */
  append(profileId: string, events: readonly AuditEvent[] | ((log: readonly AuditRecord[]) => readonly AuditEvent[])): Promise<AuditRecord[]>;
  /** False while this profile's latest records live in memory only. */
  persistent(profileId: string): boolean;
  /** Remove the profile's log from storage and memory (profile deletion). Rejects if storage refuses. */
  delete(profileId: string): Promise<void>;
}

interface LockManagerLike {
  request<T>(name: string, cb: () => Promise<T>): Promise<T>;
}

function webLocks(): LockManagerLike | null {
  const nav = typeof navigator === 'undefined' ? undefined : (navigator as Navigator & { locks?: LockManagerLike });
  return nav?.locks && typeof nav.locks.request === 'function' ? nav.locks : null;
}

/** True when `mem` is `stored` plus records after it. */
function extendsChain(mem: readonly AuditRecord[], stored: readonly AuditRecord[]): boolean {
  if (mem.length < stored.length) return false;
  return stored.length === 0 || mem[stored.length - 1]?.hash === stored[stored.length - 1]?.hash;
}

export function createAuditStore(opts: { kv?: AsyncKV; locks?: LockManagerLike | null } = {}): AuditStore {
  const kv = () => opts.kv ?? profileDataKV();
  const locks = opts.locks === undefined ? webLocks() : opts.locks;
  /** This session's copy of each profile's chain. */
  const memory = new Map<string, AuditRecord[]>();
  /** Records of this session's copy that storage does not have yet (a suffix of `memory`). */
  const pending = new Map<string, AuditRecord[]>();
  const modes = new Map<string, Mode>();
  const warned = new Set<string>();
  const queues = new Map<string, Promise<unknown>>();

  const keyOf = (profileId: string) => profileScope(profileId).key(KEY);
  const modeOf = (profileId: string): Mode => modes.get(profileId) ?? 'stored';

  function fallBack(profileId: string, why: unknown, mode: 'retry' | 'memory'): void {
    if (!warned.has(profileId)) warnStorage('Monitoring audit log', why);
    warned.add(profileId);
    if (modeOf(profileId) !== 'memory') modes.set(profileId, mode);
  }

  async function readStored(profileId: string): Promise<Read> {
    if (modeOf(profileId) === 'memory') return { kind: 'unreadable' };
    let v: unknown;
    try {
      v = await kv().get(keyOf(profileId));
    } catch (e) {
      fallBack(profileId, e, 'retry');
      return { kind: 'unreadable' };
    }
    if (v === null || v === undefined) return { kind: 'empty' };
    const s = v as Partial<StoredAuditLog>;
    if (s.schema === AUDIT_SCHEMA && Array.isArray(s.records)) return { kind: 'stored', records: s.records };
    // A format this version does not know: never overwrite it.
    fallBack(profileId, new Error(`stored audit log has an unknown format (${String(s.schema)})`), 'memory');
    return { kind: 'unreadable' };
  }

  /** Records `pending` re-added to the end of `stored`, keeping their times where the chain allows. */
  async function rebase(stored: AuditRecord[], lost: readonly AuditRecord[]): Promise<AuditRecord[]> {
    let log = stored;
    for (const r of lost) log = [...log, await appendAuditRecord(log, { kind: r.kind, actor: r.actor, data: r.data }, { now: r.ts })];
    return log;
  }

  /**
   * The chain to show and append to, how many of its first records storage
   * already has, and whether the stored chain could be read (only then may it
   * be written).
   */
  async function current(profileId: string): Promise<{ log: AuditRecord[]; base: number; readable: boolean }> {
    const mem = memory.get(profileId) ?? [];
    const lost = pending.get(profileId) ?? [];
    const read = await readStored(profileId);
    if (read.kind === 'unreadable') return { log: mem, base: mem.length - lost.length, readable: false };
    const stored = read.kind === 'stored' ? read.records : [];
    // Our copy extends the stored chain (a write did not stick): keep ours.
    if (extendsChain(mem, stored)) return { log: mem, base: stored.length, readable: true };
    // Another window extended the stored chain meanwhile: add ours after it.
    if (lost.length > 0) return { log: await rebase(stored, lost), base: stored.length, readable: true };
    return { log: stored, base: stored.length, readable: true };
  }

  async function write(profileId: string, records: AuditRecord[], base: number, readable: boolean): Promise<void> {
    memory.set(profileId, records);
    const keep = () => pending.set(profileId, records.slice(base));
    if (!readable || modeOf(profileId) === 'memory') {
      keep();
      return;
    }
    const value: StoredAuditLog = { schema: AUDIT_SCHEMA, records };
    try {
      await kv().set(keyOf(profileId), value);
      const back = await readStored(profileId);
      if (back.kind !== 'stored' || back.records.length !== records.length || back.records.at(-1)?.hash !== records.at(-1)?.hash) {
        fallBack(profileId, new Error('the write did not stick'), 'retry');
        keep();
        return;
      }
    } catch (e) {
      fallBack(profileId, e, 'retry');
      keep();
      return;
    }
    pending.delete(profileId);
    if (modeOf(profileId) === 'retry') modes.set(profileId, 'stored');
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
      return [...(await current(profileId)).log];
    },
    append(profileId, events) {
      return serial(profileId, async () => {
        const cur = await current(profileId);
        let log = cur.log;
        const list = typeof events === 'function' ? events(log) : events;
        if (list.length === 0) return [];
        const added: AuditRecord[] = [];
        for (const e of list) {
          const r = await appendAuditRecord(log, e);
          log = [...log, r];
          added.push(r);
        }
        await write(profileId, log, cur.base, cur.readable);
        announce(profileId);
        return added;
      });
    },
    persistent: (profileId) => modeOf(profileId) === 'stored',
    delete(profileId) {
      return serial(profileId, async () => {
        memory.delete(profileId);
        pending.delete(profileId);
        modes.delete(profileId);
        warned.delete(profileId);
        await kv().delete(keyOf(profileId));
      });
    },
  };
}

let shared: AuditStore | null = null;
/** The app's audit store (IndexedDB, memory fallback). */
export function monitorAuditStore(): AuditStore {
  shared ??= createAuditStore();
  return shared;
}

/**
 * Delete a profile's monitoring audit log, for profile deletion
 * (`deleteProfileAndData`). Only for removing the profile itself: the log is
 * otherwise append-only.
 *
 * @public Called by profile deletion (`deleteProfileAndData`, PR #43).
 */
export function deleteAuditLog(profileId: string): Promise<void> {
  return monitorAuditStore().delete(profileId);
}
