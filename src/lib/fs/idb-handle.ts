// IndexedDB-backed persistence for FileSystemDirectoryHandle.
//
// Why IDB and not localStorage? FSA handles are STRUCTURED-CLONEABLE but
// not JSON-serialisable. localStorage only takes strings, which means
// `JSON.stringify(handle)` returns "{}" — useless. IDB stores the live
// object across reloads. Browsers re-prompt for permission on first
// post-reload use; the handle itself is preserved.
//
// Used by the Phase E.2 screenshot auto-save flow: the user picks a
// folder once in Settings, we stash the handle here, and every reload
// the ToolsPanel screenshot button can save straight into that folder
// after a single permission re-grant.

import { warnStorage } from './storage-probe';

const DB_NAME = 'tamias-prefs';
const STORE = 'handles';
const DB_VERSION = 1;

// Every step can fail where the browser window keeps no data (WebKit private
// window, sandboxed frame): open() may throw, a transaction may throw or
// abort. Each failure resolves to null instead of rejecting; the folder is
// then simply not remembered.
function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    let req: IDBOpenDBRequest;
    try {
      req = indexedDB.open(DB_NAME, DB_VERSION);
    } catch (e) {
      warnStorage('Saved folders', e);
      resolve(null);
      return;
    }
    req.onupgradeneeded = () => {
      try {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) {
          db.createObjectStore(STORE);
        }
      } catch {
        /* onerror follows */
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      warnStorage('Saved folders', req.error);
      resolve(null);
    };
    req.onblocked = () => resolve(null);
  });
}

function tx<T>(
  mode: IDBTransactionMode,
  fn: (store: IDBObjectStore) => IDBRequest<T>
): Promise<T | null> {
  return openDb().then((db) => {
    if (!db) return null;
    return new Promise<T | null>((resolve) => {
      try {
        const transaction = db.transaction(STORE, mode);
        const store = transaction.objectStore(STORE);
        const req = fn(store);
        req.onsuccess = () => resolve((req.result as T) ?? null);
        req.onerror = () => resolve(null);
        transaction.oncomplete = () => db.close();
        transaction.onabort = () => {
          db.close();
          resolve(null);
        };
      } catch (e) {
        warnStorage('Saved folders', e);
        db.close();
        resolve(null);
      }
    });
  });
}

/** Read a stored handle by key. Returns null when the key is absent or
 *  IDB is unavailable (Safari private mode, server-side render). */
export async function readStoredHandle(
  key: string
): Promise<FileSystemDirectoryHandle | null> {
  const value = await tx<FileSystemDirectoryHandle>('readonly', (store) =>
    store.get(key) as IDBRequest<FileSystemDirectoryHandle>
  );
  return value ?? null;
}

/** Persist a handle under the given key. */
export async function writeStoredHandle(
  key: string,
  handle: FileSystemDirectoryHandle
): Promise<boolean> {
  const ok = await tx<IDBValidKey>('readwrite', (store) =>
    store.put(handle, key) as IDBRequest<IDBValidKey>
  );
  return ok !== null;
}

/** Forget a stored handle. */
export async function deleteStoredHandle(key: string): Promise<void> {
  await tx<undefined>('readwrite', (store) => store.delete(key) as IDBRequest<undefined>);
}

/**
 * Re-request 'readwrite' permission against a stored handle. Browsers
 * silently grant it during the same session if granted before, but
 * post-reload they prompt the user once. Returns true when the handle
 * is usable, false when the user denied.
 */
export async function requestHandlePermission(
  handle: FileSystemDirectoryHandle
): Promise<boolean> {
  const h = handle as unknown as {
    queryPermission?(opts: { mode: 'readwrite' }): Promise<PermissionState>;
    requestPermission?(opts: { mode: 'readwrite' }): Promise<PermissionState>;
  };
  if (!h.queryPermission || !h.requestPermission) return true;
  let state = await h.queryPermission({ mode: 'readwrite' });
  if (state === 'granted') return true;
  state = await h.requestPermission({ mode: 'readwrite' });
  return state === 'granted';
}

/** v0.8.2 — model download directory chosen by the user in Settings.
 *  When set, SAM weights (graph + sidecar) go to <dir>/sam-cache/ instead
 *  of the invisible OPFS cache. Same IDB-backed persistence pattern as
 *  the screenshot folder; same permission re-prompt after reload. */
export const MODEL_DIR_KEY = 'modelDownloadDirHandle';
