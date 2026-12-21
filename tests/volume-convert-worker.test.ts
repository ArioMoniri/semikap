import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { prepareLocalStudy } from '../src/lib/ohif/local-study';
import { ConvertCancelled, convertInWorker } from '../src/lib/ohif/volume-convert-runner';
import type { ConvertMessage, ConvertRequest } from '../src/lib/ohif/volume-convert';
import { readCrashLog, setCrashEnv } from '../src/lib/diagnostics/crash-log';

/**
 * Issue #164: NIfTI / NRRD → DICOM runs in a worker. The worker module itself
 * (src/workers/volume-convert.worker.ts) runs here against a stand-in for the
 * worker boundary that passes every message through structuredClone with its
 * transfer list, as postMessage does, so a buffer that is moved is detached
 * on the sending side and one that is copied is not.
 *
 * The expected bytes are those of the conversion before this change, on the
 * real chest CT and CT_AVM (SHA-256 over every instance, recorded with
 * prepareLocalStudy at origin/claude/modest-meitner-wf8k6h c40c5bc).
 */
const BEFORE: Record<string, { instances: number; sha256: string; series: string }> = {
  'examples/real/chest_ct.nii.gz': {
    instances: 41,
    sha256: 'c91e439b3835145315e1c1065d2ea135ffb4f4febe0a70e54e1c2b7d25b1af0a',
    series: '2.25.253330295513885773280128962163031303944',
  },
  'examples/CT_AVM.nii.gz': {
    instances: 154,
    sha256: '628c384ca5bc2f3c4d72c7859eb5ba4c3d1b4c111a10c291bea4781151ee6369',
    series: '2.25.230836748844203325298029045744532506459',
  },
};

type Listener = (e: { data: unknown; message?: string }) => void;

interface FakeWorker {
  worker: Worker;
  terminated: () => boolean;
  /** Buffers the worker moved to the page (detached on its side afterwards). */
  moved: ArrayBuffer[];
  /** What the page sent: the request's file bytes after sending. */
  sent: Uint8Array[];
}

const g = globalThis as unknown as { self?: unknown };
afterEach(() => {
  delete g.self;
});

/** Load the worker module in this realm behind a postMessage stand-in. */
async function fakeWorker(): Promise<FakeWorker> {
  const listeners: Record<string, Listener[]> = { message: [], error: [] };
  let terminated = false;
  const moved: ArrayBuffer[] = [];
  const sent: Uint8Array[] = [];
  const scope: { onmessage?: (e: { data: ConvertRequest }) => void; postMessage: (m: ConvertMessage, t?: Transferable[]) => void } = {
    postMessage(m, transfer = []) {
      if (terminated) return;
      const copy = structuredClone(m, { transfer });
      moved.push(...(transfer as ArrayBuffer[]));
      for (const l of listeners.message!) l({ data: copy });
    },
  };
  g.self = scope;
  // A fresh module instance per worker, as each real worker has.
  vi.resetModules();
  await import('../src/workers/volume-convert.worker.ts');
  const worker = {
    addEventListener: (type: string, l: Listener) => listeners[type]?.push(l),
    removeEventListener: () => undefined,
    postMessage(m: ConvertRequest, transfer: Transferable[] = []) {
      const copy = structuredClone(m, { transfer });
      sent.push(m.bytes);
      queueMicrotask(() => scope.onmessage!({ data: copy }));
    },
    terminate() {
      terminated = true;
    },
  } as unknown as Worker;
  return { worker, terminated: () => terminated, moved, sent };
}

function hashAll(list: Uint8Array[]): string {
  const h = createHash('sha256');
  for (const b of list) h.update(b);
  return h.digest('hex');
}

describe('conversion in a worker', () => {
  for (const [file, want] of Object.entries(BEFORE)) {
    it(`${file}: the same DICOM bytes as before; the voxels moved (not copied), the files as Blobs`, async () => {
      const bytes = new Uint8Array(readFileSync(file));
      const fake = await fakeWorker();
      const made: Uint8Array[] = [];
      const progress: string[] = [];
      const study = await prepareLocalStudy([{ name: file.split('/').pop()!, bytes }], {
        createUrl: (b) => {
          made.push(b);
          return `blob:${made.length}`;
        },
        makeWorker: () => fake.worker,
        onProgress: (t) => progress.push(t),
      });
      expect(made.length).toBe(want.instances);
      expect(hashAll(made)).toBe(want.sha256);
      expect(study.seriesInstanceUIDs).toEqual([want.series]);
      expect(fake.terminated()).toBe(true);
      // The page keeps its own file bytes (to open the study again); the
      // worker was given a copy, moved (its buffer detached on the page's side).
      expect(bytes.byteLength).toBeGreaterThan(0);
      expect(fake.sent).toHaveLength(1);
      expect(fake.sent[0]!.byteLength).toBe(0);
      // The voxels were moved: one buffer, detached on the worker's side.
      const vol = study.sourceVolumes[want.series]!;
      expect(fake.moved.length).toBe(1);
      expect(fake.moved[0]!.byteLength).toBe(0);
      expect(vol.voxels.buffer.byteLength).toBe(vol.voxels.byteLength);
      expect(vol.voxels.length).toBe(vol.dims[0] * vol.dims[1] * vol.dims[2]);
      // Progress text, ending on the last slice.
      expect(progress[0]).toMatch(/^Reading /);
      expect(progress.at(-1)).toBe(`Converting ${file.split('/').pop()}: slice ${want.instances} of ${want.instances}`);
    });
  }

  it('the same bytes when no worker starts (converted in the page)', async () => {
    const file = 'examples/real/chest_ct.nii.gz';
    const made: Uint8Array[] = [];
    await prepareLocalStudy([{ name: 'chest_ct.nii.gz', bytes: new Uint8Array(readFileSync(file)) }], {
      createUrl: (b) => {
        made.push(b);
        return `blob:${made.length}`;
      },
      makeWorker: () => null,
    });
    expect(hashAll(made)).toBe(BEFORE[file]!.sha256);
  });

  it('a newer open cancels the conversion: the worker stops and nothing is delivered', async () => {
    const fake = await fakeWorker();
    const stop = new AbortController();
    const done = convertInWorker('CT_AVM.nii.gz', new Uint8Array(readFileSync('examples/CT_AVM.nii.gz')), {
      makeWorker: () => fake.worker,
      signal: stop.signal,
    });
    stop.abort();
    await expect(done).rejects.toBeInstanceOf(ConvertCancelled);
    expect(fake.terminated()).toBe(true);
  });

  it('a cancelled open is not reported as a file that could not be read', async () => {
    const fake = await fakeWorker();
    const stop = new AbortController();
    const open = prepareLocalStudy([{ name: 'chest_ct.nii.gz', bytes: new Uint8Array(readFileSync('examples/real/chest_ct.nii.gz')) }], {
      createUrl: () => 'blob:x',
      makeWorker: () => fake.worker,
      signal: stop.signal,
    });
    stop.abort();
    await expect(open).rejects.toBeInstanceOf(ConvertCancelled);
  });

  it('a file the worker cannot read gives the same message as before', async () => {
    const fake = await fakeWorker();
    const study = prepareLocalStudy(
      [{ name: 'broken.nii', bytes: new Uint8Array(400) }],
      { createUrl: () => 'blob:x', makeWorker: () => fake.worker }
    );
    await expect(study).rejects.toThrow('No readable image in the selection (broken.nii: Not a NIfTI-1 file)');
  });
  it('a cancelled open frees the blob: URLs it had made already (#164 review)', async () => {
    const fake = await fakeWorker();
    const stop = new AbortController();
    const made: string[] = [];
    const revoked: string[] = [];
    const open = prepareLocalStudy(
      [
        { name: 'chest_ct.nii.gz', bytes: new Uint8Array(readFileSync('examples/real/chest_ct.nii.gz')) },
        { name: 'CT_AVM.nii.gz', bytes: new Uint8Array(readFileSync('examples/CT_AVM.nii.gz')) },
      ],
      {
        createUrl: () => {
          made.push(`blob:${made.length + 1}`);
          return made.at(-1)!;
        },
        revokeUrl: (u) => revoked.push(u),
        makeWorker: () => fake.worker,
        // Another study is opened as the second file starts.
        onProgress: (t) => {
          if (t.startsWith('Reading CT_AVM')) stop.abort();
        },
        signal: stop.signal,
      }
    );
    await expect(open).rejects.toBeInstanceOf(ConvertCancelled);
    expect(made).toHaveLength(41);
    expect(revoked).toEqual(made);
  });

  /** A worker that cannot load (as in some desktop WebViews): an error event, never a message. */
  function unloadable(): { worker: Worker; terminated: () => boolean } {
    const listeners: Record<string, Listener[]> = { message: [], error: [] };
    let terminated = false;
    const worker = {
      addEventListener: (type: string, l: Listener) => listeners[type]?.push(l),
      removeEventListener: () => undefined,
      postMessage() {
        queueMicrotask(() => listeners.error!.forEach((l) => l({ data: undefined, message: '' })));
      },
      terminate() {
        terminated = true;
      },
    } as unknown as Worker;
    return { worker, terminated: () => terminated };
  }

  function memoryCrashLog() {
    const data = new Map<string, string>();
    setCrashEnv({
      storage: { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, String(v)), removeItem: (k) => void data.delete(k) },
      now: () => Date.parse('2026-12-20T10:00:00Z'),
      appVersion: 'test',
      route: () => '/radiology',
    });
  }

  it('a worker that cannot load: the file is converted in the page, the same bytes, and no crash is recorded', async () => {
    memoryCrashLog();
    const file = 'examples/real/chest_ct.nii.gz';
    const w = unloadable();
    const made: Uint8Array[] = [];
    const study = await prepareLocalStudy([{ name: 'chest_ct.nii.gz', bytes: new Uint8Array(readFileSync(file)) }], {
      createUrl: (b) => {
        made.push(b);
        return `blob:${made.length}`;
      },
      makeWorker: () => w.worker,
    });
    expect(study.warnings).toEqual([]);
    expect(hashAll(made)).toBe(BEFORE[file]!.sha256);
    expect(w.terminated()).toBe(true);
    expect(readCrashLog().entries).toEqual([]);
    setCrashEnv(null);
  });

  it('a worker that fails once started is a crash: recorded, and the file is reported, not converted again', async () => {
    memoryCrashLog();
    const listeners: Record<string, Listener[]> = { message: [], error: [] };
    const worker = {
      addEventListener: (type: string, l: Listener) => listeners[type]?.push(l),
      removeEventListener: () => undefined,
      postMessage() {
        queueMicrotask(() => {
          listeners.message!.forEach((l) => l({ data: { type: 'started' } }));
          listeners.error!.forEach((l) => l({ data: undefined, message: 'RangeError: Array buffer allocation failed' }));
        });
      },
      terminate: () => undefined,
    } as unknown as Worker;
    const done = convertInWorker('chest_ct.nii.gz', new Uint8Array(readFileSync('examples/real/chest_ct.nii.gz')), { makeWorker: () => worker });
    await expect(done).rejects.toThrow('Array buffer allocation failed');
    expect(readCrashLog().entries.map((e) => e.detail)).toEqual([{ worker: 'volume-convert' }]);
    setCrashEnv(null);
  });
});
