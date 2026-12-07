/**
 * Every OPFS / IndexedDB caller degrades instead of throwing when the browser
 * window cannot keep data (WebKit private window: getDirectory() throws
 * UnknownError; IndexedDB open or put fails). Small session data (benchmark
 * results, audit log, example kits) is kept in memory; caches are skipped.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { memoryDirectory, setStorageEnv } from '../src/lib/fs/storage-probe';
import { appendRecord, appendRecords, clearRecords, listRecords } from '../src/lib/benchmark/store';
import { appendAudit, readAuditLog } from '../src/lib/fs/audit';
import {
  downloadPathologyExampleKit,
  listPathologyExamples,
  readPathologyExample,
} from '../src/lib/fs/pathology-examples';
import { downloadExampleKit, listBundleFiles, readExample } from '../src/lib/fs/examples';
import { cacheModel, listCachedModels, loadCachedModel } from '../src/lib/fs/opfs';
import { listSamBlobs, readSamBlob, writeSamBlob } from '../src/lib/sam/cache';
import { openCachedFile, readCachedFile } from '../src/lib/foundation/cache';
import { readStoredHandle, writeStoredHandle } from '../src/lib/fs/idb-handle';
import { loadOpenStudy, saveOpenStudy } from '../src/lib/state/profile-data';
import type { BenchmarkRecord } from '../src/lib/benchmark/types';
import type { ModelManifest } from '../src/types';
import { asBytes } from '../src/types';

const unknownError = () =>
  new DOMException('The operation failed for an unknown transient reason (e.g. out of memory).', 'UnknownError');

function blockedOpfs() {
  setStorageEnv({
    storage: {
      getDirectory: async () => {
        throw unknownError();
      },
    },
  });
}

/** OPFS answers, but every write is refused. */
function readOnlyOpfs() {
  const root = memoryDirectory('root');
  const deny = (dir: FileSystemDirectoryHandle) => {
    const get = dir.getDirectoryHandle.bind(dir);
    dir.getDirectoryHandle = async (n, o) => deny(await get(n, o));
    dir.getFileHandle = async () => {
      throw unknownError();
    };
    return dir;
  };
  setStorageEnv({ storage: { getDirectory: async () => deny(root) } });
}

function rec(i: number): BenchmarkRecord {
  return {
    schema: 'tamias.benchmark.v1',
    id: `r-${i}`,
    profileId: 'p',
    datasetName: 'd',
    task: 'embedding',
    model: { name: 'm', version: '1', sha256: 'x' },
    case: { caseId: `c-${i}`, imageName: `c-${i}.png` },
    runtime: { provider: 'wasm', inferMs: 1, totalMs: 1 },
    createdAt: '2026-12-07T00:00:00.000Z',
    appVersion: '0',
  };
}

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  setStorageEnv(null);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('benchmark results without OPFS', () => {
  it('keeps imported records for the session when getDirectory throws', async () => {
    blockedOpfs();
    await appendRecord('p', rec(1));
    await appendRecords('p', [rec(2), rec(3)]);
    expect((await listRecords('p')).map((r) => r.id)).toEqual(['r-1', 'r-2', 'r-3']);
    expect(await listRecords('other')).toEqual([]);
    await clearRecords('p');
    expect(await listRecords('p')).toEqual([]);
  });

  it('keeps records when OPFS refuses the write', async () => {
    readOnlyOpfs();
    await appendRecords('p', [rec(1), rec(2)]);
    expect((await listRecords('p')).map((r) => r.id)).toEqual(['r-1', 'r-2']);
  });
});

describe('audit log without OPFS', () => {
  it('appends and reads in memory, never rejects', async () => {
    blockedOpfs();
    await expect(appendAudit({ kind: 'app-start', message: 'Booted' })).resolves.toBeUndefined();
    await appendAudit({ kind: 'export', message: 'Saved' });
    expect((await readAuditLog()).map((e) => e.message)).toEqual(['Booted', 'Saved']);
  });

  it('does not reject when OPFS refuses the write', async () => {
    readOnlyOpfs();
    await expect(appendAudit({ kind: 'app-start', message: 'Booted' })).resolves.toBeUndefined();
    expect((await readAuditLog()).map((e) => e.message)).toEqual(['Booted']);
  });
});

describe('example kits without OPFS', () => {
  const fakeFetch = () =>
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => new Response(new TextEncoder().encode(`bytes of ${url.split('/').pop()}`)))
    );

  it('downloads the pathology kit into memory and loads it', async () => {
    blockedOpfs();
    fakeFetch();
    expect((await listPathologyExamples()).every((f) => f.bytes === null)).toBe(true);
    const r = await downloadPathologyExampleKit();
    expect(r.errors).toEqual([]);
    expect(r.ok).toBe(r.total);
    expect((await listPathologyExamples()).every((f) => f.bytes !== null)).toBe(true);
    const slide = await readPathologyExample('synthetic_he_512.png');
    expect(new TextDecoder().decode(slide!)).toBe('bytes of synthetic_he_512.png');
  });

  it('downloads a radiology example bundle into memory', async () => {
    blockedOpfs();
    fakeFetch();
    const r = await downloadExampleKit(undefined, 'brain-mr-mni');
    expect(r.errors).toEqual([]);
    expect((await listBundleFiles('brain-mr-mni'))[0]!.bytes).toBeGreaterThan(0);
    expect(await readExample('mni152.nii.gz')).not.toBeNull();
  });
});

describe('caches without OPFS', () => {
  const manifest = { name: 'm', version: '1' } as unknown as ModelManifest;

  it('model cache: caching is skipped, listing is empty', async () => {
    blockedOpfs();
    const meta = await cacheModel(asBytes(new Uint8Array([1, 2, 3])), manifest);
    expect(meta.hash).toHaveLength(64);
    expect(await listCachedModels()).toEqual([]);
    expect(await loadCachedModel(meta.hash)).toBeNull();
  });

  it('model cache: a refused write does not fail the model load', async () => {
    readOnlyOpfs();
    await expect(cacheModel(asBytes(new Uint8Array([4, 5])), manifest)).resolves.toMatchObject({ bytes: 2 });
  });

  it('SAM cache: misses, does not write, lists nothing', async () => {
    blockedOpfs();
    expect(await readSamBlob('abc')).toBeNull();
    expect(await writeSamBlob('abc', asBytes(new Uint8Array([1])))).toBeNull();
    expect(await listSamBlobs()).toEqual([]);
  });

  it('foundation cache: no writer, no cached file', async () => {
    blockedOpfs();
    expect(await openCachedFile('k', 'a/b.onnx')).toBeNull();
    expect(await readCachedFile('k', 'a/b.onnx')).toBeNull();
  });

  it('foundation cache: a refused write gives no writer instead of throwing', async () => {
    readOnlyOpfs();
    expect(await openCachedFile('k', 'model.onnx')).toBeNull();
  });
});

describe('IndexedDB that refuses', () => {
  const throwingIdb = {
    open() {
      throw new DOMException('denied', 'SecurityError');
    },
  };
  /** open() works but every transaction throws (as a failed Blob put can). */
  const brokenTxIdb = {
    open() {
      const req: Record<string, unknown> = {};
      req.result = {
        objectStoreNames: { contains: () => true },
        transaction() {
          throw new DOMException('The operation failed for an unknown transient reason', 'UnknownError');
        },
        close() {},
      };
      setTimeout(() => (req.onsuccess as () => void)(), 0);
      return req;
    },
  };

  it('stored folder handles: null, never rejects', async () => {
    for (const idb of [throwingIdb, brokenTxIdb]) {
      vi.stubGlobal('indexedDB', idb);
      await expect(readStoredHandle('k')).resolves.toBeNull();
      await expect(writeStoredHandle('k', {} as FileSystemDirectoryHandle)).resolves.toBe(false);
    }
  });

  it('profile data: writes are dropped, reads are empty', async () => {
    for (const idb of [throwingIdb, brokenTxIdb]) {
      vi.stubGlobal('indexedDB', idb);
      await expect(saveOpenStudy('p', { origin: 'local', name: 'x', openedAt: 'now' })).resolves.toBeUndefined();
      await expect(loadOpenStudy('p')).resolves.toBeNull();
    }
  });
});
