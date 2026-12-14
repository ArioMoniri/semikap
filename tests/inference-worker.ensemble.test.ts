/**
 * The inference worker runs an ensemble manifest (ported from v0.16.2, commit 3caeff8; issue
 * #192, slice S8): every member's bytes are checked against the manifest's SHA-256 before any
 * of them is loaded, one session per member (the desktop app's native runtime first, as for
 * one model), all released after the run, also when it fails.
 *
 * The volumes and member files are MADE UP and tiny: the tests count sessions and check what
 * reaches the ensemble sliding window, not voxels (sliding-window.ensemble-parity.test.ts runs
 * the real thing on real images).
 */
import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { InferenceApi, InferenceInputs } from '../src/workers/inference.worker';

const h = vi.hoisted(() => ({
  api: null as unknown as InferenceApi,
  created: [] as Array<{ bytes: Uint8Array; opts: unknown; released: number }>,
  ensembleCalls: [] as Array<{ count: number; opts: Record<string, unknown> }>,
  swFail: false,
}));

vi.mock('comlink', () => ({ expose: (a: InferenceApi) => (h.api = a) }));

vi.mock('../src/lib/inference/preprocess', () => ({
  preparePreprocessing: (_v: unknown, dims: [number, number, number]) => ({ data: new Float32Array(dims[0] * dims[1] * dims[2]), dims, spacing: [1, 1, 1] }),
}));

vi.mock('../src/lib/inference/ort', () => ({
  createSession: async (bytes: Uint8Array, _ep: unknown, opts: unknown) => {
    const rec = { bytes, opts, released: 0 };
    h.created.push(rec);
    return {
      session: {
        inputNames: ['x'],
        outputNames: ['y'],
        release: async () => {
          rec.released++;
        },
      },
      provider: 'native',
      attempted: ['native'],
    };
  },
}));

vi.mock('../src/lib/inference/sliding-window', () => ({
  manifestWindowOptions: () => ({ patch: [2, 2, 2], overlap: 0.5, padding: { mode: 'constant', value: 0 } }),
  preloadedMembers: (sessions: unknown[]) => ({ count: sessions.length, acquire: async (i: number) => sessions[i] }),
  sequentialMembers: (count: number) => ({ count, acquire: async () => null }),
  slidingWindowEnsembleInference: async (members: { count: number }, _d: Float32Array, dims: [number, number, number], opts: Record<string, unknown>) => {
    h.ensembleCalls.push({ count: members.count, opts });
    if (h.swFail) throw new Error('boom');
    return { mask: new Uint8Array(dims[0] * dims[1] * dims[2]).fill(1), dims, numClasses: 2 };
  },
  slidingWindowInference: async () => {
    throw new Error('the single-model path must not run for an ensemble');
  },
}));

await import('../src/workers/inference.worker');

const member = (k: number) => new Uint8Array([k, k + 1, k + 2]);
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

function inputs(over: Partial<InferenceInputs> = {}, ensemble: Record<string, unknown> = {}): InferenceInputs {
  const members = [member(1), member(2), member(3)];
  return {
    voxels: new Int16Array(8),
    dims: [2, 2, 2],
    spacing: [1, 1, 1],
    origin: [0, 0, 0],
    modelBytes: members[0]!,
    memberBytes: members,
    manifest: {
      inference: { type: 'sliding_window', patch: [2, 2, 2], overlap: 0.5 },
      preferredEP: 'auto',
      ensemble: {
        members: members.map((b, i) => ({ id: `fold${i}`, sha256: sha(b) })),
        aggregation: 'logit-mean',
        tta: 'mirror',
        ...ensemble,
      },
    },
    ...over,
  } as unknown as InferenceInputs;
}

describe('inference worker: ensembles', () => {
  beforeEach(() => {
    h.created.length = 0;
    h.ensembleCalls.length = 0;
    h.swFail = false;
  });

  it('loads every member (native runtime first), runs the ensemble with the manifest settings and releases every session', async () => {
    const r = await h.api.run(inputs(), () => {});
    expect(h.created.map((c) => Array.from(c.bytes))).toEqual([[1, 2, 3], [2, 3, 4], [3, 4, 5]]);
    expect(h.created.every((c) => (c.opts as { native?: boolean }).native === true)).toBe(true);
    expect(h.ensembleCalls).toHaveLength(1);
    expect(h.ensembleCalls[0]).toMatchObject({ count: 3, opts: { aggregation: 'logit-mean', tta: 'mirror', patch: [2, 2, 2], overlap: 0.5 } });
    expect(h.created.every((c) => c.released === 1)).toBe(true);
    expect(r.provider).toBe('native');
    expect(Array.from(r.mask)).toEqual(new Array(8).fill(1));
  });

  it('turns mirror TTA off when asked, and keeps an ensemble without TTA without it', async () => {
    await h.api.run(inputs({ ensembleTta: false }), () => {});
    await h.api.run(inputs({}, { tta: undefined }), () => {});
    expect(h.ensembleCalls.map((c) => c.opts.tta)).toEqual([null, null]);
  });

  it('refuses a member whose SHA-256 does not match the manifest before loading any of them', async () => {
    const bad = inputs();
    bad.memberBytes![1] = new Uint8Array([9, 9, 9]);
    await expect(h.api.run(bad, () => {})).rejects.toThrow(/member 2 .*does not match/);
    expect(h.created).toHaveLength(0);
    expect(h.ensembleCalls).toHaveLength(0);
  });

  it('refuses a run with the wrong number of member files', async () => {
    const short = inputs();
    short.memberBytes = short.memberBytes!.slice(0, 2);
    await expect(h.api.run(short, () => {})).rejects.toThrow(/3 member models, got 2/);
    await expect(h.api.run(inputs({ memberBytes: undefined }), () => {})).rejects.toThrow(/3 member models, got 0/);
    expect(h.created).toHaveLength(0);
  });

  it('releases every member session when the ensemble run fails', async () => {
    h.swFail = true;
    await expect(h.api.run(inputs(), () => {})).rejects.toThrow('boom');
    expect(h.created).toHaveLength(3);
    expect(h.created.every((c) => c.released === 1)).toBe(true);
  });

  it('keeps model and file names out of the error it gives', async () => {
    const bad = inputs();
    bad.memberBytes![0] = new Uint8Array([7]);
    const err = (await h.api.run(bad, () => {}).catch((e: Error) => e)) as Error;
    expect(err.message).not.toMatch(/fold0/);
  });
});
