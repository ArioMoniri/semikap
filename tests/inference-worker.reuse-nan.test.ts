/**
 * A kept session (#162) on an image whose background has no value (NaN, #218): the real chest
 * CT (examples/real/chest_ct.nii.gz, IDC, CC BY 4.0) with every voxel outside the body set to
 * NaN, the shipped threshold model, the app's own worker code and the real ONNX runtime (WASM),
 * through the page's own runs (src/lib/inference/worker-runs.ts, voxels handed over).
 *
 * A run on a kept session, and a run sent again with the model after its kept session was gone
 * (before the image was read, or after its kept session failed), give the mask and the count of
 * voxels with no value of a fresh run. The image handed back for the run sent again is the image
 * as it was sent, NaN and all.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InferenceApi, InferenceInputs } from '../src/workers/inference.worker';

const h = vi.hoisted(() => ({ api: null as unknown as InferenceApi, created: 0, failNextRun: false }));
vi.mock('comlink', () => ({
  expose: (a: InferenceApi) => (h.api = a),
  transfer: <T>(x: T) => x,
}));
vi.mock('../src/lib/inference/ort', () => ({
  createSession: async (bytes: Uint8Array) => {
    const { ort } = await import('../src/lib/inference/ort-runtime');
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.wasmBinary = new Uint8Array(readFileSync('node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.asyncify.wasm'));
    const real = await ort.InferenceSession.create(bytes, { executionProviders: ['wasm'], graphOptimizationLevel: 'all', enableCpuMemArena: false, enableMemPattern: false });
    h.created++;
    // The real session; its run fails once when asked (a lost GPU device).
    const session = {
      inputNames: real.inputNames,
      outputNames: real.outputNames,
      run: (...a: Parameters<typeof real.run>) => {
        if (h.failNextRun) {
          h.failNextRun = false;
          return Promise.reject(new Error('device lost'));
        }
        return real.run(...a);
      },
      release: () => real.release(),
    };
    return { session, provider: 'wasm', attempted: ['wasm'] };
  },
}));

const { reusingRuns } = await import('../src/lib/inference/worker-runs');
const { readNifti } = await import('../src/lib/ohif/volume-readers');
const { modelInput } = await import('../src/lib/inference/orientation');
const { parseManifest } = await import('../src/lib/inference/manifest');
const { outsideBody } = await import('../e2e/fixtures/nan-background');

const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const chest = await readNifti(new Uint8Array(readFileSync('examples/real/chest_ct.nii.gz')));
const hu = Float32Array.from(chest.voxels as ArrayLike<number>);
const outside = outsideBody(hu, chest.dims);
const noValue = outside.reduce((n, v) => n + v, 0);
const withNaN = hu.map((x, i) => (outside[i] ? NaN : x));

const bytes = new Uint8Array(readFileSync('examples/threshold_seg.onnx'));
const raw = JSON.parse(readFileSync('examples/threshold_seg.json', 'utf8')) as Record<string, unknown>;
// The image's own grid, and a window that marks part of the body: quick, and not trivially empty.
const manifest = parseManifest({ ...raw, orientation: 'native', spacing: modelInput(chest, 'native').spacing, normalization: { type: 'window', level: 150, width: 100 } });
const modelKey = sha256(bytes);
const input = modelInput({ voxels: withNaN, dims: chest.dims, affineRas: chest.affineRas }, 'native');
const nanCount = (v: ArrayLike<number>) => Array.prototype.reduce.call(v, (n: number, x: number) => n + (x !== x ? 1 : 0), 0) as number;

/** One run's inputs, with its own copy of the image (the worker fills its copy in place). */
const inputs = (): InferenceInputs => ({
  voxels: (input.voxels as Float32Array).slice(),
  dims: input.dims,
  spacing: input.spacing,
  origin: input.origin,
  modelBytes: bytes,
  manifest,
  modelKey,
});

/** The worker as the page uses it, recording each image handed back for a run sent again. */
function page(opts: { staleHasSession?: boolean } = {}) {
  const handedBack: Float32Array[] = [];
  const sent: number[] = [];
  const api = {
    run: (i: InferenceInputs, p: Parameters<InferenceApi['run']>[1]) => {
      sent.push(i.modelBytes.byteLength);
      return h.api.run(i, p);
    },
    hasSession: opts.staleHasSession ? async () => true : (k: string, ep: string) => h.api.hasSession(k, ep),
    runKept: async (i: InferenceInputs, p: Parameters<InferenceApi['run']>[1]) => {
      sent.push(i.modelBytes.byteLength);
      const r = await h.api.runKept(i, p);
      if ('sessionGone' in r) handedBack.push((r.voxels as Float32Array).slice());
      return r;
    },
  };
  return { runs: reusingRuns(api, 1, { transferVoxels: true }), handedBack, sent };
}

let want: { digest: string; noValueVoxels: number | undefined; marked: number };

beforeAll(async () => {
  await import('../src/workers/inference.worker');
  const fresh = await h.api.run(inputs(), () => {});
  want = { digest: sha256(fresh.mask), noValueVoxels: fresh.noValueVoxels, marked: fresh.labelCounts[1] ?? 0 };
}, 240_000);

beforeEach(async () => {
  await h.api.releaseSessions();
  h.created = 0;
  h.failNextRun = false;
});

describe('kept session, real chest CT with NaN outside the body', () => {
  it('the fresh run counts the voxels with no value and marks part of the body', () => {
    expect(noValue).toBeGreaterThan(0);
    expect(want.noValueVoxels).toBe(noValue);
    expect(want.marked).toBeGreaterThan(0);
  });

  it('a run on the kept session, sent without the model, gives the fresh run’s mask and count', { timeout: 240_000 }, async () => {
    const p = page();
    const first = await p.runs.run(inputs(), () => {});
    const kept = await p.runs.run(inputs(), () => {});
    expect(p.sent).toEqual([bytes.byteLength, 0]);
    expect([first.sessionReused, kept.sessionReused]).toEqual([false, true]);
    for (const r of [first, kept]) {
      expect(r.noValueVoxels).toBe(noValue);
      expect(sha256(r.mask)).toBe(want.digest);
    }
    expect(h.created).toBe(1);
  });

  it('session gone before the run arrives: the image comes back unread, NaN and all, and the run sent again matches', { timeout: 240_000 }, async () => {
    const p = page({ staleHasSession: true });
    const r = await p.runs.run(inputs(), () => {});
    expect(p.sent).toEqual([0, bytes.byteLength]);
    expect(p.handedBack).toHaveLength(1);
    expect(nanCount(p.handedBack[0]!)).toBe(noValue);
    expect(Buffer.from(p.handedBack[0]!.buffer).equals(Buffer.from((input.voxels as Float32Array).buffer))).toBe(true);
    expect(r.noValueVoxels).toBe(noValue);
    expect(sha256(r.mask)).toBe(want.digest);
  });

  it('kept session fails after the image was prepared: the image comes back as sent, and the run sent again matches', { timeout: 240_000 }, async () => {
    const p = page();
    await p.runs.run(inputs(), () => {});
    h.failNextRun = true;
    const r = await p.runs.run(inputs(), () => {});
    // Sent with the model first, then without it (kept session, which failed), then again with it.
    expect(p.sent).toEqual([bytes.byteLength, 0, bytes.byteLength]);
    expect(p.handedBack).toHaveLength(1);
    expect(nanCount(p.handedBack[0]!)).toBe(noValue);
    expect(Buffer.from(p.handedBack[0]!.buffer).equals(Buffer.from((input.voxels as Float32Array).buffer))).toBe(true);
    expect(r.noValueVoxels).toBe(noValue);
    expect(sha256(r.mask)).toBe(want.digest);
    expect(h.created).toBe(2);
  });

  it('kept session fails, model sent with the run: tried once more on a fresh session, counted once', { timeout: 240_000 }, async () => {
    await h.api.run({ ...inputs(), reuse: { sessions: 1 } }, () => {});
    h.failNextRun = true;
    const r = await h.api.run({ ...inputs(), reuse: { sessions: 1 } }, () => {});
    expect(r.sessionReused).toBe(true);
    expect(r.noValueVoxels).toBe(noValue);
    expect(sha256(r.mask)).toBe(want.digest);
    expect(h.created).toBe(2);
  });
});
