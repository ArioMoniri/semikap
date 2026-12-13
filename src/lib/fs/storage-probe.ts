/**
 * Whether this browser window can keep data, found out once per session.
 *
 * Every OPFS caller gets its directory from here instead of calling
 * `navigator.storage.getDirectory()` itself. That call is not safe everywhere:
 * WebKit in a private window (and Playwright's ephemeral WebKit context)
 * throws `UnknownError: The operation failed for an unknown transient reason`,
 * and insecure contexts have no OPFS at all. Here the failure is caught once,
 * logged to the console (not the crash log: it is expected in a private
 * window) and turned into `null`, so callers degrade instead of throwing.
 *
 * `sessionStore()` goes one step further for small data the app needs in the
 * session (benchmark results, the audit log, example kits): when OPFS is
 * missing, or a write to it fails, the files live in memory until the window
 * closes. Large caches (model bytes) do not use it; they skip caching instead.
 *
 * `sessionKV()` does the same for small settings kept in localStorage (recent
 * files, per-profile foundation-model settings): a value the browser refuses
 * to keep is held in memory until the window closes.
 *
 * `probeStorage()` also checks that IndexedDB accepts a write, and the shell
 * shows {@link STORAGE_UNAVAILABLE_NOTICE} once when either store is missing.
 * The navigator, IndexedDB and localStorage are injectable so tests run in node.
 */

export const STORAGE_UNAVAILABLE_NOTICE = 'This window cannot save files. Models and results are lost when you close it.';

/** The parts of `localStorage` used here. */
export interface LocalStorageLike {
  readonly length: number;
  key(index: number): string | null;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface StorageEnv {
  storage?: { getDirectory?(): Promise<FileSystemDirectoryHandle> } | undefined;
  indexedDB?: IDBFactory | undefined;
  localStorage?: LocalStorageLike | undefined;
}

export interface StorageStatus {
  /** The origin private file system works. */
  opfs: boolean;
  /** IndexedDB opens and accepts a write. */
  indexedDb: boolean;
  /** Both work: models and results are kept after the window closes. */
  persistent: boolean;
}

let env: StorageEnv | null = null;
let rootPromise: Promise<FileSystemDirectoryHandle | null> | null = null;
/** The storage object `rootPromise` answers for (a test may swap the navigator). */
let rootFor: unknown = undefined;
let statusPromise: Promise<StorageStatus> | null = null;
let status: StorageStatus | null = null;
const listeners = new Set<(s: StorageStatus) => void>();
const memoryDirs = new Map<string, FileSystemDirectoryHandle>();
/** sessionKV values the browser would not keep. */
const memoryItems = new Map<string, string>();
const warned = new Set<string>();
/** Bumped by setStorageEnv so session stores forget a memory fallback. */
let generation = 0;

function defaultLocalStorage(): LocalStorageLike | undefined {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage;
  } catch {
    return undefined; // reading the property throws where storage is blocked
  }
}

function defaultEnv(): StorageEnv {
  const nav = typeof navigator === 'undefined' ? undefined : (navigator as Navigator & StorageEnv);
  return {
    storage: nav?.storage,
    indexedDB: typeof indexedDB === 'undefined' ? undefined : indexedDB,
    localStorage: defaultLocalStorage(),
  };
}

function getEnv(): StorageEnv {
  return env ?? defaultEnv();
}

/** For tests: replace (or with null, restore) the navigator and IndexedDB, and forget earlier answers. */
export function setStorageEnv(next: StorageEnv | null): void {
  env = next;
  rootPromise = null;
  rootFor = undefined;
  statusPromise = null;
  status = null;
  memoryDirs.clear();
  memoryItems.clear();
  warned.clear();
  generation++;
}

function describe(e: unknown): string {
  if (e && typeof e === 'object' && 'message' in e) {
    const x = e as { name?: unknown; message?: unknown };
    return `${typeof x.name === 'string' ? x.name : 'Error'}: ${String(x.message)}`;
  }
  return String(e);
}

/**
 * Log a storage failure to the console, once per subject. Persistence is
 * optional here, so this is not an app error and not a crash report.
 */
export function warnStorage(subject: string, e: unknown): void {
  if (warned.has(subject)) return;
  warned.add(subject);
  console.warn(`[TAMIAS] ${subject}: browser storage is not available, working in memory (${describe(e)})`);
}

/** The OPFS root, or null when OPFS is missing or refuses. Asked once; never rejects. */
export function opfsRoot(): Promise<FileSystemDirectoryHandle | null> {
  const storage = getEnv().storage;
  if (rootPromise && rootFor === storage) return rootPromise;
  rootFor = storage;
  rootPromise = (async () => {
    if (!storage || typeof storage.getDirectory !== 'function') return null;
    try {
      return await storage.getDirectory();
    } catch (e) {
      warnStorage('Origin private file system', e);
      return null;
    }
  })();
  return rootPromise;
}

/** A top-level OPFS directory (created when missing), or null. Never rejects. */
export async function opfsDir(name: string): Promise<FileSystemDirectoryHandle | null> {
  const root = await opfsRoot();
  if (!root) return null;
  try {
    return await root.getDirectoryHandle(name, { create: true });
  } catch (e) {
    warnStorage(`OPFS folder ${name}`, e);
    return null;
  }
}

/** Write one file (replacing it) into a directory handle. */
export async function writeFileInto(
  dir: FileSystemDirectoryHandle,
  name: string,
  data: Uint8Array | string
): Promise<void> {
  const fh = await dir.getFileHandle(name, { create: true });
  const w = await fh.createWritable();
  try {
    await w.write((typeof data === 'string' ? new TextEncoder().encode(data) : data) as Uint8Array<ArrayBuffer>);
    await w.close();
  } catch (e) {
    await w.abort?.().catch(() => undefined);
    throw e;
  }
}

/** The newline that must come before text appended to a file of this size and last byte: none for an empty file or one that ends on a newline. */
async function separatorFor(file: Blob): Promise<string> {
  if (file.size === 0) return '';
  const last = new Uint8Array(await file.slice(file.size - 1).arrayBuffer())[0];
  return last === 0x0a ? '' : '\n';
}

/**
 * Append text to a file as lines: a newline first unless the file is empty or
 * already ends on one, so the text always starts on a line of its own, also
 * after a last line a crash left unfinished (that line then reads as corrupt
 * and is skipped, never joined to the new one). The app writes only the new
 * bytes: `createWritable({ keepExistingData: true })`, a seek to the end and a
 * write. The browser still copies the file into the stream and swaps the copy
 * in on close (Chromium does), so an append takes time in proportion to the
 * file's size; that copy is what makes it safe: the browser drops the stream
 * on abort, so a failed append (quota, a crash) leaves the file as it was.
 * A close that reports a failure after the browser committed the new bytes
 * counts as done, so the caller does not write the same lines a second time.
 */
async function appendLinesInto(dir: FileSystemDirectoryHandle, name: string, text: string): Promise<void> {
  const fh = await dir.getFileHandle(name, { create: true });
  const file = await fh.getFile();
  const data = new TextEncoder().encode((await separatorFor(file)) + text);
  const w = await fh.createWritable({ keepExistingData: true });
  try {
    // seek, then write: an engine (or stand-in) without seek throws here instead of writing in the wrong place.
    await w.seek(file.size);
    await w.write(data);
  } catch (e) {
    await w.abort?.().catch(() => undefined);
    throw e;
  }
  try {
    await w.close();
  } catch (e) {
    if (await endsWithBytes(fh, file.size, data)) return;
    throw e;
  }
}

/** The file is `size` bytes followed by exactly `data` (an append that committed). False when it cannot be read. */
async function endsWithBytes(fh: FileSystemFileHandle, size: number, data: Uint8Array): Promise<boolean> {
  try {
    const now = await fh.getFile();
    if (now.size !== size + data.length) return false;
    const tail = new Uint8Array(await now.slice(size).arrayBuffer());
    return tail.every((b, i) => b === data[i]);
  } catch {
    return false;
  }
}

/**
 * The text of a file: '' when it is not there, null when OPFS refuses the
 * file itself (no handle, as a private window does). A file that is there but
 * cannot be read throws: rewriting it would replace it with the new lines alone.
 */
async function textOf(dir: FileSystemDirectoryHandle, name: string): Promise<string | null> {
  let fh: FileSystemFileHandle;
  try {
    fh = await dir.getFileHandle(name);
  } catch (e) {
    return (e as { name?: unknown } | null)?.name === 'NotFoundError' ? '' : null;
  }
  return (await fh.getFile()).text();
}

/** `before` with `text` appended as lines (the rule of appendLinesInto). */
function joinLines(before: string, text: string): string {
  return before === '' || before.endsWith('\n') ? before + text : `${before}\n${text}`;
}

export interface SessionStore {
  /** The directory to read from: OPFS, or memory once OPFS failed. */
  dir(): Promise<FileSystemDirectoryHandle>;
  /** Write a file; falls back to memory (for the rest of the session) when OPFS refuses. */
  write(name: string, data: Uint8Array | string): Promise<void>;
  /**
   * Append lines to a file (see appendLinesInto). Where the browser cannot
   * append in place, the file is rewritten with the lines added; where OPFS
   * refuses even that (quota, a private window), the file and its new lines
   * move to memory for the rest of the session, as `write` does. A file that
   * is there but cannot be read is left alone, and the append fails.
   */
  append(name: string, text: string): Promise<void>;
  /** False once the files live in memory only. */
  persistent(): boolean;
}

/**
 * Files that should survive a reload when the browser allows it and must at
 * least last the session when it does not. `name` is the OPFS folder; null
 * means the OPFS root.
 */
export function sessionStore(name: string | null): SessionStore {
  const key = name ?? '';
  let fallback: FileSystemDirectoryHandle | null = null;
  // The environment the fallback was chosen in (tests swap it).
  let chosenIn: { gen: number; storage: unknown } = { gen: generation, storage: getEnv().storage };
  const current = () => {
    const storage = getEnv().storage;
    if (chosenIn.gen !== generation || chosenIn.storage !== storage) {
      fallback = null;
      chosenIn = { gen: generation, storage };
    }
  };
  const memory = () => {
    let d = memoryDirs.get(key);
    if (!d) memoryDirs.set(key, (d = memoryDirectory(key)));
    return d;
  };
  const resolve = async () => {
    current();
    if (fallback) return fallback;
    const real = name === null ? await opfsRoot() : await opfsDir(name);
    if (real) return real;
    return (fallback = memory());
  };
  return {
    dir: resolve,
    async write(file, data) {
      const dir = await resolve();
      try {
        await writeFileInto(dir, file, data);
      } catch (e) {
        if (dir === fallback) throw e;
        warnStorage(`OPFS folder ${key || '/'}`, e);
        fallback = memory();
        await writeFileInto(fallback, file, data);
      }
    },
    async append(file, text) {
      const dir = await resolve();
      try {
        await appendLinesInto(dir, file, text);
        return;
      } catch (e) {
        if (dir === fallback) throw e;
        const before = await textOf(dir, file);
        try {
          // OPFS refuses the file: nothing there is read or replaced; the lines go to memory below.
          if (before === null) throw e;
          // No positioned writes here (an older engine): the whole file, still without parsing it.
          await writeFileInto(dir, file, joinLines(before, text));
          return;
        } catch {
          warnStorage(`OPFS folder ${key || '/'}`, e);
          fallback = memory();
          await writeFileInto(fallback, file, joinLines(before ?? '', text));
        }
      }
    },
    persistent: () => {
      current();
      return fallback === null;
    },
  };
}

/** Minimal synchronous key/value surface over localStorage. */
export interface SyncKV {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  /** Every key held, in localStorage and in memory. */
  keys(): string[];
  /** False while the key's value lives in memory only (the browser refused to keep it). */
  persists(key: string): boolean;
}

/**
 * localStorage, or memory for the session where it is missing or refuses a
 * write (quota, a private window, a sandboxed frame). Never throws.
 */
export function sessionKV(): SyncKV {
  const backing = () => getEnv().localStorage;
  return {
    getItem(key) {
      if (memoryItems.has(key)) return memoryItems.get(key)!;
      try {
        return backing()?.getItem(key) ?? null;
      } catch {
        return null;
      }
    },
    setItem(key, value) {
      const ls = backing();
      try {
        if (!ls) throw new DOMException('localStorage is not available', 'NotSupportedError');
        ls.setItem(key, value);
        memoryItems.delete(key);
      } catch (e) {
        warnStorage('Local storage', e);
        memoryItems.set(key, value);
      }
    },
    removeItem(key) {
      memoryItems.delete(key);
      try {
        backing()?.removeItem(key);
      } catch {
        /* nothing kept to remove */
      }
    },
    keys() {
      const out = new Set(memoryItems.keys());
      try {
        const ls = backing();
        for (let i = 0; ls && i < ls.length; i++) {
          const k = ls.key(i);
          if (k !== null) out.add(k);
        }
      } catch {
        /* only the memory keys */
      }
      return [...out];
    },
    persists: (key) => !memoryItems.has(key),
  };
}

/** Open IndexedDB and commit one small ArrayBuffer write; false when anything refuses. */
function probeIndexedDb(idb: IDBFactory | undefined): Promise<boolean> {
  if (!idb) return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const done = (ok: boolean, why?: unknown) => {
      if (settled) return;
      settled = true;
      if (!ok) warnStorage('IndexedDB', why ?? 'refused');
      resolve(ok);
    };
    // A browser that never answers is not reported: no notice on a slow disk.
    const timer = setTimeout(() => done(true), 5000);
    const finish = (ok: boolean, why?: unknown) => {
      clearTimeout(timer);
      done(ok, why);
    };
    try {
      const req = idb.open('tamias-storage-probe', 1);
      req.onupgradeneeded = () => {
        try {
          if (!req.result.objectStoreNames.contains('probe')) req.result.createObjectStore('probe');
        } catch (e) {
          finish(false, e);
        }
      };
      req.onerror = () => finish(false, req.error);
      req.onblocked = () => finish(true);
      req.onsuccess = () => {
        const db = req.result;
        try {
          const t = db.transaction('probe', 'readwrite');
          t.objectStore('probe').put(new ArrayBuffer(8), 'probe');
          t.oncomplete = () => {
            db.close();
            finish(true);
          };
          t.onerror = t.onabort = () => {
            db.close();
            finish(false, t.error);
          };
        } catch (e) {
          db.close();
          finish(false, e);
        }
      };
    } catch (e) {
      finish(false, e);
    }
  });
}

/** Check OPFS and IndexedDB once; later calls return the same answer. Never rejects. */
export function probeStorage(): Promise<StorageStatus> {
  statusPromise ??= (async () => {
    const [root, indexedDb] = await Promise.all([opfsRoot(), probeIndexedDb(getEnv().indexedDB)]);
    const s: StorageStatus = { opfs: root !== null, indexedDb, persistent: root !== null && indexedDb };
    status = s;
    listeners.forEach((l) => l(s));
    return s;
  })();
  return statusPromise;
}

/** The probe's answer if it is already known (the shell asks while it draws its first frame). */
export function storageStatusNow(): StorageStatus | null {
  return status;
}

/** Hear the probe's answer (at once when it is known). Returns an unsubscribe function. */
export function onStorageStatus(listener: (s: StorageStatus) => void): () => void {
  listeners.add(listener);
  if (status) listener(status);
  return () => listeners.delete(listener);
}

/* ------------------------------ In-memory folders ------------------------------ */

function notFound(name: string): DOMException {
  return new DOMException(`${name} was not found`, 'NotFoundError');
}

async function toBytes(data: unknown): Promise<Uint8Array<ArrayBuffer>> {
  if (typeof data === 'string') return new TextEncoder().encode(data);
  if (data instanceof ArrayBuffer) return new Uint8Array(data.slice(0));
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer);
  if (data instanceof Blob) return new Uint8Array(await data.arrayBuffer());
  if (data && typeof data === 'object' && 'data' in data) return toBytes((data as { data: unknown }).data);
  throw new TypeError('Unsupported data for an in-memory file');
}

class MemoryFileHandle {
  readonly kind = 'file' as const;
  private data = new Uint8Array(0);
  constructor(readonly name: string) {}

  async getFile(): Promise<File> {
    return new File([this.data], this.name);
  }

  /** Like OPFS: changes go to a copy that replaces the file on close; `keepExistingData` starts the copy from the file. */
  async createWritable(opts?: { keepExistingData?: boolean }) {
    let copy = opts?.keepExistingData ? this.data.slice() : new Uint8Array(0);
    let cursor = 0;
    return {
      write: async (d: unknown) => {
        const positioned = !!d && typeof d === 'object' && (d as { type?: unknown }).type === 'write' && typeof (d as { position?: unknown }).position === 'number';
        const at = positioned ? (d as { position: number }).position : cursor;
        const bytes = await toBytes(d);
        if (at + bytes.length > copy.length) {
          const grown = new Uint8Array(at + bytes.length);
          grown.set(copy);
          copy = grown;
        }
        copy.set(bytes, at);
        cursor = at + bytes.length;
      },
      seek: async (position: number) => {
        cursor = position;
      },
      close: async () => {
        this.data = copy;
      },
      abort: async () => undefined,
    };
  }
}

class MemoryDirectoryHandle {
  readonly kind = 'directory' as const;
  private readonly children = new Map<string, MemoryFileHandle | MemoryDirectoryHandle>();
  constructor(readonly name: string) {}

  async getFileHandle(name: string, opts?: { create?: boolean }): Promise<MemoryFileHandle> {
    const hit = this.children.get(name);
    if (hit instanceof MemoryFileHandle) return hit;
    if (hit) throw new DOMException(`${name} is a folder`, 'TypeMismatchError');
    if (!opts?.create) throw notFound(name);
    const f = new MemoryFileHandle(name);
    this.children.set(name, f);
    return f;
  }

  async getDirectoryHandle(name: string, opts?: { create?: boolean }): Promise<MemoryDirectoryHandle> {
    const hit = this.children.get(name);
    if (hit instanceof MemoryDirectoryHandle) return hit;
    if (hit) throw new DOMException(`${name} is a file`, 'TypeMismatchError');
    if (!opts?.create) throw notFound(name);
    const d = new MemoryDirectoryHandle(name);
    this.children.set(name, d);
    return d;
  }

  async removeEntry(name: string, opts?: { recursive?: boolean }): Promise<void> {
    const hit = this.children.get(name);
    if (!hit) throw notFound(name);
    if (hit instanceof MemoryDirectoryHandle && hit.children.size > 0 && !opts?.recursive) {
      throw new DOMException(`${name} is not empty`, 'InvalidModificationError');
    }
    this.children.delete(name);
  }

  async *entries(): AsyncIterableIterator<[string, MemoryFileHandle | MemoryDirectoryHandle]> {
    for (const e of [...this.children]) yield e;
  }

  async *values(): AsyncIterableIterator<MemoryFileHandle | MemoryDirectoryHandle> {
    for (const v of [...this.children.values()]) yield v;
  }

  async *keys(): AsyncIterableIterator<string> {
    for (const k of [...this.children.keys()]) yield k;
  }
}

/** A folder that lives in memory and behaves like an OPFS directory handle. */
export function memoryDirectory(name: string): FileSystemDirectoryHandle {
  return new MemoryDirectoryHandle(name) as unknown as FileSystemDirectoryHandle;
}
