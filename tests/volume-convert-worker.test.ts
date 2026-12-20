import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { prepareLocalStudy } from '../src/lib/ohif/local-study';
import { ConvertCancelled, convertInWorker } from '../src/lib/ohif/volume-convert-runner';
import type { ConvertMessage, ConvertRequest } from '../src/lib/ohif/volume-convert';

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
      // The page keeps its own file bytes (to open the study again).
      expect(bytes.byteLength).toBeGreaterThan(0);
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
});
