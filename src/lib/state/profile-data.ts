/**
 * Per-profile working data that should survive a reload: imported monitoring
 * records, imported reasoning traces, the last opened study and the last used
 * model. Stored in IndexedDB (records can be large and structured; localStorage
 * is small and string-only), one key per profile through `profileScope`, so
 * profiles on one machine never see each other's data. Nothing leaves the device.
 *
 * The storage backend is injectable (`memoryKV` in tests). When IndexedDB is not
 * available or refuses (private mode, sandboxed frames) every read returns null
 * and writes are dropped (logged to the console): the app keeps working
 * without persistence. Values are plain structured data, no Blobs: WebKit's
 * IndexedDB refuses Blob puts in some windows.
 */

import { warnStorage } from '../fs/storage-probe';
import { isEmbeddingSet, type EmbeddingSet } from '../monitor/embedding-sets';
import { migrateMonitorRecord, parseMonitorRecord, type MonitorRecord } from '../monitor/schema';
import { profileScope } from '../workspace/profiles';
import { isCaseKey, type ReaderCaseAgreement } from '../agreement/reader-band';

/** Minimal async key/value surface. */
export interface AsyncKV {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
  /** Every key held (all profiles). */
  listKeys(): Promise<string[]>;
  /**
   * Read, change and write one key in a single transaction, so two changes at
   * once cannot lose either. `fn` is pure and synchronous; undefined deletes
   * the key. Optional: callers fall back to get then set (updateKey).
   */
  update?(key: string, fn: (value: unknown) => unknown): Promise<void>;
}

/** `store.update` where the store has it, else a get then a set. */
export async function updateKey(store: AsyncKV, key: string, fn: (value: unknown) => unknown): Promise<void> {
  if (store.update) return store.update(key, fn);
  const next = fn(await store.get(key));
  if (next === undefined) await store.delete(key);
  else await store.set(key, next);
}

const DB_NAME = 'tamias-profile-data';
const STORE = 'kv';

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    let req: IDBOpenDBRequest;
    try {
      req = indexedDB.open(DB_NAME, 1);
    } catch (e) {
      warnStorage('Profile data', e);
      resolve(null);
      return;
    }
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      warnStorage('Profile data', req.error);
      resolve(null);
    };
    req.onblocked = () => resolve(null);
  });
}

function run<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest): Promise<T | null> {
  return openDb().then(
    (db) =>
      new Promise<T | null>((resolve) => {
        if (!db) return resolve(null);
        try {
          const t = db.transaction(STORE, mode);
          const req = fn(t.objectStore(STORE));
          let value: T | null = null;
          req.onsuccess = () => {
            value = (req.result as T) ?? null;
          };
          t.oncomplete = () => {
            db.close();
            resolve(value);
          };
          t.onerror = t.onabort = () => {
            db.close();
            resolve(null);
          };
        } catch (e) {
          // e.g. DataCloneError, or WebKit refusing the write in a private window.
          warnStorage('Profile data', e);
          db.close();
          resolve(null);
        }
      }),
  );
}

function updateInDb(key: string, fn: (value: unknown) => unknown): Promise<void> {
  return openDb().then(
    (db) =>
      new Promise<void>((resolve) => {
        if (!db) return resolve();
        try {
          const t = db.transaction(STORE, 'readwrite');
          const s = t.objectStore(STORE);
          const req = s.get(key);
          req.onsuccess = () => {
            try {
              const next = fn(req.result ?? null);
              if (next === undefined) s.delete(key);
              else s.put(next, key);
            } catch (e) {
              warnStorage('Profile data', e);
              t.abort();
            }
          };
          t.oncomplete = t.onerror = t.onabort = () => {
            db.close();
            resolve();
          };
        } catch (e) {
          warnStorage('Profile data', e);
          db.close();
          resolve();
        }
      }),
  );
}

/** IndexedDB-backed store (values are structured-cloned, not JSON). */
function indexedDbKV(): AsyncKV {
  return {
    get: (key) => run('readonly', (s) => s.get(key)),
    set: async (key, value) => {
      await run('readwrite', (s) => s.put(value, key));
    },
    delete: async (key) => {
      await run('readwrite', (s) => s.delete(key));
    },
    listKeys: async () =>
      ((await run<IDBValidKey[]>('readonly', (s) => s.getAllKeys())) ?? []).filter((k): k is string => typeof k === 'string'),
    update: updateInDb,
  };
}

/** In-memory store for tests and for environments without IndexedDB. */
export function memoryKV(): AsyncKV & { readonly size: number; keys(): string[] } {
  const m = new Map<string, unknown>();
  return {
    get: async (key) => (m.has(key) ? structuredClone(m.get(key)) : null),
    set: async (key, value) => {
      m.set(key, structuredClone(value));
    },
    delete: async (key) => {
      m.delete(key);
    },
    listKeys: async () => [...m.keys()],
    update: async (key, fn) => {
      const next = fn(m.has(key) ? structuredClone(m.get(key)) : null);
      if (next === undefined) m.delete(key);
      else m.set(key, structuredClone(next));
    },
    get size() {
      return m.size;
    },
    keys: () => [...m.keys()],
  };
}

let defaultKV: AsyncKV | null = null;
/** The shared IndexedDB store behind every function here (for other per-profile stores). */
export function profileDataKV(): AsyncKV {
  defaultKV ??= indexedDbKV();
  return defaultKV;
}
function kv(store?: AsyncKV): AsyncKV {
  return store ?? profileDataKV();
}

const KEYS = {
  monitoring: 'tamias.data.monitoring.v1',
  traces: 'tamias.data.traces.v1',
  study: 'tamias.data.openStudy.v1',
  lastIdc: 'tamias.data.lastIdcStudy.v1',
  model: 'tamias.data.lastModel.v1',
  embeddingSets: 'tamias.data.embeddingSets.v1',
  monitorSettings: 'tamias.data.monitorSettings.v1',
  readerCases: 'tamias.data.readerCases.v1',
} as const;

const keyFor = (profileId: string, base: string) => profileScope(profileId).key(base);

/**
 * Remove everything kept here for a profile (it is being deleted): every key in
 * the profile's namespace, including those other modules add later (such as
 * the monitoring audit log), and the known keys even when the store cannot be
 * listed.
 */
export async function clearProfileData(profileId: string, store?: AsyncKV): Promise<void> {
  const s = kv(store);
  const keys = new Set(Object.values(KEYS).map((base) => keyFor(profileId, base)));
  const suffix = keyFor(profileId, '');
  for (const key of await s.listKeys()) if (key.endsWith(suffix)) keys.add(key);
  for (const key of keys) await s.delete(key);
}

// --- Monitoring records ---------------------------------------------------------

/** Imported monitoring records (already validated and pseudonymised). */
export interface SavedMonitoring<R = unknown> {
  records: R[];
  /** Where they came from (file name, "local benchmark runs"). */
  source: string;
  savedAt: string;
}

export async function saveMonitoring<R>(profileId: string, records: readonly R[], source: string, store?: AsyncKV): Promise<void> {
  const value: SavedMonitoring<R> = { records: [...records], source, savedAt: new Date().toISOString() };
  await kv(store).set(keyFor(profileId, KEYS.monitoring), value);
}

export async function loadMonitoring<R>(profileId: string, store?: AsyncKV): Promise<SavedMonitoring<R> | null> {
  const v = (await kv(store).get(keyFor(profileId, KEYS.monitoring))) as SavedMonitoring<R> | null;
  return v && Array.isArray(v.records) && typeof v.source === 'string' ? v : null;
}

/** Saved monitoring records after validation, with what the load changed. */
export interface LoadedMonitorRecords extends SavedMonitoring<MonitorRecord> {
  /** Records saved in the v1 format and converted to v2 on this load. */
  migrated: number;
  /** Saved records that no longer validate; left in storage, not shown. */
  invalid: number;
}

/**
 * Load the saved monitoring records and bring them to the current record
 * format. Version 1 records are converted ({@link migrateMonitorRecord}) and,
 * when every saved record converts cleanly, written back so the next load has
 * nothing to do. Loading again is a no-op, so the migration is idempotent.
 * When some records fail validation nothing is written, so no saved data is
 * lost.
 */
export async function loadMonitorRecords(profileId: string, store?: AsyncKV): Promise<LoadedMonitorRecords | null> {
  const saved = await loadMonitoring<unknown>(profileId, store);
  if (!saved) return null;
  const records: MonitorRecord[] = [];
  let migrated = 0;
  let invalid = 0;
  for (const raw of saved.records) {
    try {
      const rec = parseMonitorRecord(raw);
      if (migrateMonitorRecord(raw) !== raw) migrated++;
      records.push(rec);
    } catch {
      invalid++;
    }
  }
  if (migrated > 0 && invalid === 0) {
    const value: SavedMonitoring<MonitorRecord> = { ...saved, records };
    await kv(store).set(keyFor(profileId, KEYS.monitoring), value);
  }
  return { ...saved, records, migrated, invalid };
}

export async function clearMonitoring(profileId: string, store?: AsyncKV): Promise<void> {
  await kv(store).delete(keyFor(profileId, KEYS.monitoring));
}

// --- Embedding sets (reference windows for embedding drift) ----------------------

/** Saved embedding sets, oldest first. Vectors and model only; no file names or pixels. */
export async function loadEmbeddingSets(profileId: string, store?: AsyncKV): Promise<EmbeddingSet[]> {
  const v = await kv(store).get(keyFor(profileId, KEYS.embeddingSets));
  return Array.isArray(v) ? v.filter(isEmbeddingSet) : [];
}

/** Add a set, or replace the saved set with the same key. */
export async function saveEmbeddingSet(profileId: string, set: EmbeddingSet, store?: AsyncKV): Promise<void> {
  const cur = await loadEmbeddingSets(profileId, store);
  const i = cur.findIndex((s) => s.key === set.key);
  const next = i >= 0 ? cur.map((s, j) => (j === i ? set : s)) : [...cur, set];
  await kv(store).set(keyFor(profileId, KEYS.embeddingSets), next);
}

export async function clearEmbeddingSet(profileId: string, key: string, store?: AsyncKV): Promise<void> {
  const next = (await loadEmbeddingSets(profileId, store)).filter((s) => s.key !== key);
  if (next.length === 0) await kv(store).delete(keyFor(profileId, KEYS.embeddingSets));
  else await kv(store).set(keyFor(profileId, KEYS.embeddingSets), next);
}

/**
 * The monitoring panel's alarm limits and analysis settings, so the limits in
 * force (and recorded in the audit log) survive a reload. The panel checks
 * each value before using it.
 */
export async function saveMonitorSettings(profileId: string, settings: Record<string, unknown>, store?: AsyncKV): Promise<void> {
  await kv(store).set(keyFor(profileId, KEYS.monitorSettings), { ...settings });
}

export async function loadMonitorSettings(profileId: string, store?: AsyncKV): Promise<Record<string, unknown> | null> {
  const v = await kv(store).get(keyFor(profileId, KEYS.monitorSettings));
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

// --- Reader agreement per case (the reader range) -----------------------------

function isReaderCase(v: unknown): v is ReaderCaseAgreement {
  if (!v || typeof v !== 'object') return false;
  const c = v as Partial<ReaderCaseAgreement>;
  return (
    // Only pseudonymous case keys are kept; an entry keyed on a name is dropped.
    isCaseKey(c.caseId) &&
    Array.isArray(c.readers) &&
    c.readers.every((r) => typeof r === 'string') &&
    Array.isArray(c.pairDice) &&
    c.pairDice.every((p) => p && typeof p.a === 'string' && typeof p.b === 'string' && typeof p.value === 'number')
  );
}

/**
 * The cases whose readers were compared, for the reader range. Cases are
 * kept under their pseudonymous case key (`caseKeyOf`); entries keyed on
 * anything else are neither written nor read. Reader names are the
 * pseudonymous labels ("Reader 1") or names the user typed, never file names.
 */
export async function saveReaderCases(profileId: string, all: readonly ReaderCaseAgreement[], store?: AsyncKV): Promise<void> {
  // Never write a case keyed on anything but a pseudonym.
  const cases = all.filter(isReaderCase);
  if (cases.length === 0) await kv(store).delete(keyFor(profileId, KEYS.readerCases));
  else await kv(store).set(keyFor(profileId, KEYS.readerCases), [...cases]);
}

export async function loadReaderCases(profileId: string, store?: AsyncKV): Promise<ReaderCaseAgreement[]> {
  const v = await kv(store).get(keyFor(profileId, KEYS.readerCases));
  return Array.isArray(v) ? v.filter(isReaderCase) : [];
}

// --- Reasoning traces -----------------------------------------------------------

/** One imported trace file: a stable key, its name and the parsed traces. */
export interface SavedTraceFile<T = unknown> {
  key: string;
  name: string;
  traces: T[];
}

/** Dispatched on window after a profile's trace files are saved (New comparison re-reads them). */
export const TRACES_SAVED_EVENT = 'tamias:traces-saved';

export async function saveTraceFiles<T>(profileId: string, files: readonly SavedTraceFile<T>[], store?: AsyncKV): Promise<void> {
  if (files.length === 0) await kv(store).delete(keyFor(profileId, KEYS.traces));
  else await kv(store).set(keyFor(profileId, KEYS.traces), [...files]);
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(TRACES_SAVED_EVENT, { detail: profileId }));
}

export async function loadTraceFiles<T>(profileId: string, store?: AsyncKV): Promise<SavedTraceFile<T>[]> {
  const v = await kv(store).get(keyFor(profileId, KEYS.traces));
  return Array.isArray(v) ? (v as SavedTraceFile<T>[]) : [];
}

// --- Open study -----------------------------------------------------------------

/**
 * What was open in the viewer. An IDC study can be reopened from its UIDs (the
 * images come from the public archive again). A local file is referenced by its
 * name only: the browser cannot reopen a local file without the user picking it
 * again, and its contents are never copied.
 */
export type OpenStudyRef =
  | { origin: 'idc'; name: string; studyInstanceUID: string; seriesInstanceUID?: string; openedAt: string }
  | { origin: 'local'; name: string; openedAt: string };

export async function saveOpenStudy(profileId: string, ref: OpenStudyRef, store?: AsyncKV): Promise<void> {
  await kv(store).set(keyFor(profileId, KEYS.study), ref);
  // Kept on its own: a local file opened afterwards must not hide it.
  if (ref.origin === 'idc') await kv(store).set(keyFor(profileId, KEYS.lastIdc), ref);
}

function validRef(v: OpenStudyRef | null): OpenStudyRef | null {
  if (!v || typeof v.name !== 'string') return null;
  if (v.origin === 'idc' && typeof v.studyInstanceUID === 'string') return v;
  if (v.origin === 'local') return { origin: 'local', name: v.name, openedAt: v.openedAt };
  return null;
}

/** The study opened last (IDC or local). */
export async function loadOpenStudy(profileId: string, store?: AsyncKV): Promise<OpenStudyRef | null> {
  return validRef((await kv(store).get(keyFor(profileId, KEYS.study))) as OpenStudyRef | null);
}

/**
 * The IDC study opened last, even when a local file was opened after it.
 * Records written before it was kept separately fall back to the last study.
 */
export async function loadLastIdcStudy(profileId: string, store?: AsyncKV): Promise<OpenStudyRef | null> {
  const own = validRef((await kv(store).get(keyFor(profileId, KEYS.lastIdc))) as OpenStudyRef | null);
  if (own?.origin === 'idc') return own;
  const last = await loadOpenStudy(profileId, store);
  return last?.origin === 'idc' ? last : null;
}

/**
 * Reopen the profile's last IDC study with the given opener (the viewer's
 * `openIdcSeries`). Returns the reference that was reopened, or null when the
 * profile has not opened an IDC study.
 */
export async function reopenLastIdcStudy(
  profileId: string,
  open: (studyInstanceUID: string, seriesInstanceUID: string | null, name: string) => Promise<void>,
  store?: AsyncKV,
): Promise<OpenStudyRef | null> {
  const ref = await loadLastIdcStudy(profileId, store);
  if (!ref || ref.origin !== 'idc') return null;
  await open(ref.studyInstanceUID, ref.seriesInstanceUID ?? null, ref.name);
  return ref;
}

// --- Last used model ------------------------------------------------------------

export interface LastModelRef {
  hash: string;
  name: string;
  version: string;
  usedAt: string;
}

export async function saveLastModel(profileId: string, ref: Omit<LastModelRef, 'usedAt'>, store?: AsyncKV): Promise<void> {
  await kv(store).set(keyFor(profileId, KEYS.model), { ...ref, usedAt: new Date().toISOString() });
}

async function loadLastModel(profileId: string, store?: AsyncKV): Promise<LastModelRef | null> {
  const v = (await kv(store).get(keyFor(profileId, KEYS.model))) as LastModelRef | null;
  return v && typeof v.hash === 'string' ? v : null;
}

/**
 * What to offer for the last used model after a reload. The model is NOT loaded
 * automatically: loading costs memory and GPU time (models can be hundreds of
 * MB), a stale model could silently produce the next results, and the audit log
 * should show a load the user asked for. Instead the UI shows "Model cached —
 * Load" when the bytes are still in the device cache, and nothing otherwise.
 */
export type LastModelOffer =
  | { kind: 'none' }
  | { kind: 'loaded'; ref: LastModelRef }
  | { kind: 'cached'; ref: LastModelRef; label: string }
  | { kind: 'evicted'; ref: LastModelRef; label: string };

export async function lastModelOffer(
  profileId: string,
  opts: { cachedHashes: readonly string[]; loadedHash?: string | null },
  store?: AsyncKV,
): Promise<LastModelOffer> {
  const ref = await loadLastModel(profileId, store);
  if (!ref) return { kind: 'none' };
  if (opts.loadedHash && opts.loadedHash === ref.hash) return { kind: 'loaded', ref };
  if (opts.cachedHashes.includes(ref.hash)) return { kind: 'cached', ref, label: `Model cached — Load ${ref.name} v${ref.version}` };
  return { kind: 'evicted', ref, label: `${ref.name} v${ref.version} is no longer in the device cache; pick the file again.` };
}
