import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  STORAGE_UNAVAILABLE_NOTICE,
  memoryDirectory,
  onStorageStatus,
  opfsRoot,
  probeStorage,
  sessionStore,
  setStorageEnv,
} from '../src/lib/fs/storage-probe';

/** What WebKit in a private window (or Playwright's ephemeral context) throws. */
const unknownError = () =>
  new DOMException('The operation failed for an unknown transient reason (e.g. out of memory).', 'UnknownError');

/** A minimal IndexedDB whose open() succeeds and whose writes commit. */
function workingIdb(): IDBFactory {
  return {
    open() {
      const req: Record<string, unknown> = {};
      const store = { put: () => ({}) };
      const db = {
        objectStoreNames: { contains: () => false },
        createObjectStore: () => store,
        transaction() {
          const t: Record<string, unknown> = { objectStore: () => store };
          setTimeout(() => (t.oncomplete as () => void)?.(), 0);
          return t;
        },
        close() {},
      };
      req.result = db;
      setTimeout(() => {
        (req.onupgradeneeded as (() => void) | undefined)?.();
        (req.onsuccess as () => void)();
      }, 0);
      return req;
    },
    deleteDatabase: () => ({}),
  } as unknown as IDBFactory;
}

afterEach(() => {
  setStorageEnv(null);
  vi.restoreAllMocks();
});

describe('storage probe', () => {
  it('treats a getDirectory that throws UnknownError as no OPFS, asks once and never rejects', async () => {
    const getDirectory = vi.fn(async () => {
      throw unknownError();
    });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    setStorageEnv({ storage: { getDirectory }, indexedDB: workingIdb() });
    await expect(opfsRoot()).resolves.toBeNull();
    await expect(opfsRoot()).resolves.toBeNull();
    const status = await probeStorage();
    expect(status).toEqual({ opfs: false, indexedDb: true, persistent: false });
    expect(getDirectory).toHaveBeenCalledTimes(1);
  });

  it('reports IndexedDB as unavailable when open() throws or fails', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const root = memoryDirectory('root');
    setStorageEnv({
      storage: { getDirectory: async () => root },
      indexedDB: {
        open() {
          throw new DOMException('denied', 'SecurityError');
        },
      } as unknown as IDBFactory,
    });
    expect(await probeStorage()).toEqual({ opfs: true, indexedDb: false, persistent: false });
  });

  it('reports full storage and tells listeners once', async () => {
    const root = memoryDirectory('root');
    setStorageEnv({ storage: { getDirectory: async () => root }, indexedDB: workingIdb() });
    const seen: boolean[] = [];
    const off = onStorageStatus((s) => seen.push(s.persistent));
    expect(await probeStorage()).toEqual({ opfs: true, indexedDb: true, persistent: true });
    await probeStorage();
    off();
    expect(seen).toEqual([true]);
  });

  it('has a plain notice for windows that cannot keep data', () => {
    expect(STORAGE_UNAVAILABLE_NOTICE).toBe(
      'This browser window does not allow local storage (a private window?). Models and results will not be kept after you close it.'
    );
  });
});

describe('sessionStore', () => {
  it('keeps files in memory for the session when OPFS is blocked', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    setStorageEnv({ storage: { getDirectory: async () => Promise.reject(unknownError()) } });
    const store = sessionStore('tamias-test');
    await store.write('a.txt', 'hello');
    const dir = await store.dir();
    const file = await (await dir.getFileHandle('a.txt')).getFile();
    expect(await file.text()).toBe('hello');
    await expect(dir.getFileHandle('missing.txt')).rejects.toMatchObject({ name: 'NotFoundError' });
    expect(store.persistent()).toBe(false);
  });

  it('switches to memory when an OPFS write fails, without losing the data', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const root = memoryDirectory('root');
    const sub = await root.getDirectoryHandle('tamias-test', { create: true });
    // The directory exists but every write is refused.
    sub.getFileHandle = async () => {
      throw unknownError();
    };
    setStorageEnv({ storage: { getDirectory: async () => root } });
    const store = sessionStore('tamias-test');
    await store.write('b.bin', new Uint8Array([1, 2, 3]));
    const dir = await store.dir();
    const bytes = new Uint8Array(await (await (await dir.getFileHandle('b.bin')).getFile()).arrayBuffer());
    expect([...bytes]).toEqual([1, 2, 3]);
    expect(store.persistent()).toBe(false);
  });

  it('writes into OPFS when it works', async () => {
    const root = memoryDirectory('root');
    setStorageEnv({ storage: { getDirectory: async () => root } });
    const store = sessionStore('tamias-test');
    await store.write('c.txt', 'x');
    const sub = await root.getDirectoryHandle('tamias-test');
    expect(await (await (await sub.getFileHandle('c.txt')).getFile()).text()).toBe('x');
    expect(store.persistent()).toBe(true);
  });
});

describe('memoryDirectory', () => {
  it('lists, removes and nests entries like OPFS', async () => {
    const d = memoryDirectory('d');
    const w = await (await d.getFileHandle('f', { create: true })).createWritable();
    await w.write(new TextEncoder().encode('ab'));
    await w.write('c');
    await w.close();
    await d.getDirectoryHandle('sub', { create: true });
    const names: string[] = [];
    for await (const [name] of (d as unknown as { entries(): AsyncIterable<[string, FileSystemHandle]> }).entries()) names.push(name);
    expect(names.sort()).toEqual(['f', 'sub']);
    expect(await (await (await d.getFileHandle('f')).getFile()).text()).toBe('abc');
    await d.removeEntry('f');
    await expect(d.removeEntry('f')).rejects.toMatchObject({ name: 'NotFoundError' });
  });
});
