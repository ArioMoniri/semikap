/**
 * The inference worker keeps a model's session loaded between runs when the caller asks
 * (#162), and keeps memory bounded while it does: one session per model file and provider,
 * released when another model is loaded, after an idle period, when its run fails, when an
 * ensemble runs and on releaseSessions(). Tensors are still disposed after every run
 * (tests/inference-worker.release.test.ts, the path without reuse, is unchanged).
 *
 * The volumes are MADE UP and tiny (2 × 2 × 2): the tests count sessions, not voxels.
 * Results on the real chest CT are in tests/inference-worker.reuse-parity.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InferenceApi, InferenceInputs } from '../src/workers/inference.worker';

const h = vi.hoisted(() => ({
  api: null as unknown as InferenceApi,
  log: [] as string[],
  swFail: false,
  sessions: 0,
  /** While set, a run waits for it inside the model. */
  gate: null as Promise<void> | null,
  /** The session whose next run fails once. */
  failOnce: null as string | null,
  /** The model's output is checked and refused (not a number), after its run went well. */
  badOutput: false,
  /** The sliding window refuses the output (more than 256 classes), after the run went well. */
  tooManyClasses: false,
  preprocessed: 0,
  transferred: [] as unknown[],
}));

vi.mock('comlink', () => ({
  expose: (a: InferenceApi) => (h.api = a),
  transfer: <T>(x: T, list: unknown[]) => (h.transferred.push(...list), x),
}));

vi.mock('../src/lib/inference/preprocess', () => ({
  preparePreprocessing: (_v: unknown, dims: [number, number, number]) => {
    h.preprocessed++;
    return { data: new Float32Array(dims[0] * dims[1] * dims[2]), dims, spacing: [1, 1, 1] };
  },
}));

vi.mock('../src/lib/inference/ort', () => ({
  createSession: async (bytes: Uint8Array, provider: string) => {
    const id = `s${++h.sessions}`;
    h.log.push(`create ${id} model ${bytes[0]} ${provider}`);
    return {
      session: {
        id,
        inputNames: ['x'],
        outputNames: ['y'],
        // The session's own run: where a lost device (or any runtime failure) shows.
        run: async () => {
          if (h.failOnce === id) {
            h.failOnce = null;
            throw new Error('device lost');
          }
          if (h.swFail) throw new Error('boom');
          return {};
        },
        release: async () => void h.log.push(`release ${id}`),
      },
      provider: 'wasm',
      attempted: ['wasm'],
    };
  },
}));

vi.mock('../src/lib/inference/sliding-window', () => ({
  manifestWindowOptions: () => ({ patch: [2, 2, 2], overlap: 0.5 }),
  slidingWindowInference: async (s: { id: string; run: (f: object) => Promise<object> }, _d: Float32Array, dims: [number, number, number]) => {
    h.log.push(`run ${s.id}`);
    if (h.gate) await h.gate;
    await s.run({});
    if (h.tooManyClasses) throw new Error('The model gives more than 256 classes.');
    return { mask: new Uint8Array(dims[0] * dims[1] * dims[2]), dims, numClasses: 2, nonFiniteVoxels: h.badOutput ? 1 : 0 };
  },
  slidingWindowEnsembleInference: async (_m: unknown, _d: Float32Array, dims: [number, number, number]) => {
    h.log.push('run ensemble');
    return { mask: new Uint8Array(dims[0] * dims[1] * dims[2]), dims, numClasses: 2, nonFiniteVoxels: 0 };
  },
  preloadedMembers: (s: unknown[]) => s,
  sequentialMembers: () => [],
}));

const { SESSION_IDLE_MS, SESSION_KEEP_MAX_BYTES } = await import('../src/workers/inference.worker');
const { SESSION_GONE } = await import('../src/lib/inference/session-gone');

/** The Library's key of a model file: its SHA-256. */
const keyOf = async (b: Uint8Array) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', b)), (x) => x.toString(16).padStart(2, '0')).join('');

/** A model "file" told apart by its first byte. */
const model = (n: number, size = 1) => {
  const b = new Uint8Array(size);
  b[0] = n;
  return b;
};

const inputs = (bytes: Uint8Array, extra: Partial<InferenceInputs> = {}, manifest: Record<string, unknown> = {}): InferenceInputs =>
  ({
    voxels: new Int16Array(8),
    dims: [2, 2, 2],
    spacing: [1, 1, 1],
    origin: [0, 0, 0],
    modelBytes: bytes,
    manifest: { inference: { type: 'sliding_window', patch: [2, 2, 2], overlap: 0.5 }, ...manifest },
    ...extra,
  }) as unknown as InferenceInputs;

const reuse = { reuse: { sessions: 1 } };

describe('inference worker: a kept session for the next run of the same model', () => {
  beforeEach(async () => {
    await h.api.releaseSessions();
    h.log.length = 0;
    h.swFail = false;
    h.sessions = 0;
    h.gate = null;
    h.failOnce = null;
    h.badOutput = false;
    h.tooManyClasses = false;
    h.preprocessed = 0;
    h.transferred.length = 0;
  });
  afterEach(() => vi.useRealTimers());

  it('a repeat run of the same model file uses the session of the first run', async () => {
    const r1 = await h.api.run(inputs(model(1), { ...reuse, runId: 'a' }), () => {});
    const r2 = await h.api.run(inputs(model(1), { ...reuse, runId: 'b' }), () => {});
    expect(h.log.filter((l) => l.startsWith('create'))).toHaveLength(1);
    expect(h.log.filter((l) => l.startsWith('release'))).toHaveLength(0);
    expect(r1).toMatchObject({ runId: 'a', sessionReused: false });
    expect(r2).toMatchObject({ runId: 'b', sessionReused: true });
  });

  it('without reuse, every run has its own session, released after it, as before', async () => {
    const r = await h.api.run(inputs(model(1)), () => {});
    await h.api.run(inputs(model(1)), () => {});
    expect(h.log.filter((l) => l.startsWith('create'))).toHaveLength(2);
    expect(h.log.filter((l) => l.startsWith('release'))).toHaveLength(2);
    expect(r).not.toHaveProperty('sessionReused');
    expect(r).not.toHaveProperty('runId');
  });

  it('another model: the kept session is released before the new one is created', async () => {
    await h.api.run(inputs(model(1), reuse), () => {});
    await h.api.run(inputs(model(2), reuse), () => {});
    expect(h.log).toEqual(['create s1 model 1 auto', 'run s1', 'release s1', 'create s2 model 2 auto', 'run s2']);
  });

  it('the same file asked on another provider is another session', async () => {
    await h.api.run(inputs(model(1), reuse), () => {});
    await h.api.run(inputs(model(1), reuse, { preferredEP: 'wasm' }), () => {});
    expect(h.log.filter((l) => l.startsWith('create'))).toEqual(['create s1 model 1 auto', 'create s2 model 1 wasm']);
  });

  it('two models taking turns (a pair batch) keep one session each when two are asked for', async () => {
    const two = { reuse: { sessions: 2 } };
    for (let i = 0; i < 3; i++) {
      await h.api.run(inputs(model(1), two), () => {});
      await h.api.run(inputs(model(2), two), () => {});
    }
    expect(h.log.filter((l) => l.startsWith('create'))).toHaveLength(2);
    // A third model releases the one used longest ago.
    await h.api.run(inputs(model(3), two), () => {});
    expect(h.log.slice(-3)).toEqual(['release s1', 'create s3 model 3 auto', 'run s3']);
  });

  it('no more than two models stay loaded, whatever is asked', async () => {
    const many = { reuse: { sessions: 10 } };
    for (const n of [1, 2, 3]) await h.api.run(inputs(model(n), many), () => {});
    expect(h.log).toContain('release s1');
  });

  it('a run that fails on a fresh session releases it; the next run loads the model again', async () => {
    h.swFail = true;
    await expect(h.api.run(inputs(model(1), reuse), () => {})).rejects.toThrow('boom');
    expect(h.log).toEqual(['create s1 model 1 auto', 'run s1', 'release s1']);
    h.swFail = false;
    const r = await h.api.run(inputs(model(1), reuse), () => {});
    expect(r.sessionReused).toBe(false);
    expect(h.log.slice(-2)).toEqual(['create s2 model 1 auto', 'run s2']);
  });

  it('a run that fails on a kept session (a lost GPU device) is tried once more on a fresh session', async () => {
    await h.api.run(inputs(model(1), reuse), () => {});
    h.failOnce = 's1';
    const r = await h.api.run(inputs(model(1), reuse), () => {});
    expect(h.log).toEqual(['create s1 model 1 auto', 'run s1', 'run s1', 'release s1', 'create s2 model 1 auto', 'run s2']);
    expect(r.sessionReused).toBe(true);
    // The fresh session is kept in its place.
    const again = await h.api.run(inputs(model(1), reuse), () => {});
    expect(again.sessionReused).toBe(true);
    expect(h.log.at(-1)).toBe('run s2');
  });

  for (const [what, refuse, message] of [
    ['not a number', () => (h.badOutput = true), /not a number|NaN|infinite|finite/i],
    ['more than 256 classes', () => (h.tooManyClasses = true), /more than 256 classes/],
  ] as const) {
    it(`an output its checks refuse (${what}) on a kept session is not tried again on a fresh one`, async () => {
      await h.api.run(inputs(model(1), reuse), () => {});
      refuse();
      await expect(h.api.run(inputs(model(1), reuse), () => {})).rejects.toThrow(message);
      // The model ran once for the run; its session is released, and no other is loaded.
      expect(h.log).toEqual(['create s1 model 1 auto', 'run s1', 'run s1', 'release s1']);
    });
  }

  it('when the retry fails too, both sessions are released and the run fails', async () => {
    await h.api.run(inputs(model(1), reuse), () => {});
    h.swFail = true;
    await expect(h.api.run(inputs(model(1), reuse), () => {})).rejects.toThrow('boom');
    expect(h.log).toEqual(['create s1 model 1 auto', 'run s1', 'run s1', 'release s1', 'create s2 model 1 auto', 'run s2', 'release s2']);
  });

  it('a kept session is released after the idle period', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await h.api.run(inputs(model(1), reuse), () => {});
    await vi.advanceTimersByTimeAsync(SESSION_IDLE_MS - 1000);
    // A run in between starts the idle period again.
    await h.api.run(inputs(model(1), reuse), () => {});
    await vi.advanceTimersByTimeAsync(SESSION_IDLE_MS - 1000);
    expect(h.log).not.toContain('release s1');
    await vi.advanceTimersByTimeAsync(1000);
    expect(h.log).toContain('release s1');
    const r = await h.api.run(inputs(model(1), reuse), () => {});
    expect(r.sessionReused).toBe(false);
  });

  it('releaseSessions releases every kept session', async () => {
    await h.api.run(inputs(model(1), { reuse: { sessions: 2 } }), () => {});
    await h.api.run(inputs(model(2), { reuse: { sessions: 2 } }), () => {});
    await h.api.releaseSessions();
    expect(h.log.filter((l) => l.startsWith('release')).sort()).toEqual(['release s1', 'release s2']);
  });

  it('a model larger than the limit is released after its run', async () => {
    const big = model(1, SESSION_KEEP_MAX_BYTES + 1);
    await h.api.run(inputs(big, { ...reuse, modelKey: await keyOf(big) }), () => {});
    expect(h.log).toEqual(['create s1 model 1 auto', 'run s1', 'release s1']);
  }, 60_000);

  it('an ensemble run releases the kept session first', async () => {
    await h.api.run(inputs(model(1), reuse), () => {});
    const m = model(7);
    const sha256 = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', m)), (b) => b.toString(16).padStart(2, '0')).join('');
    await h.api.run(
      inputs(m, { memberBytes: [m] }, { ensemble: { members: [{ sha256 }], aggregation: 'mean_softmax', tta: null } }),
      () => {}
    );
    expect(h.log.indexOf('release s1')).toBeGreaterThan(-1);
    expect(h.log.indexOf('release s1')).toBeLessThan(h.log.indexOf('create s2 model 7 auto'));
  });

  it('two runs at once go one after the other, so no session is released or shared while another runs', async () => {
    await h.api.run(inputs(model(1), reuse), () => {});
    let open = () => {};
    h.gate = new Promise((r) => (open = r));
    const a = h.api.run(inputs(model(1), reuse), () => {});
    const b = h.api.run(inputs(model(2), reuse), () => {});
    await vi.waitFor(() => expect(h.log.filter((l) => l.startsWith('run'))).toHaveLength(2));
    await new Promise((r) => setTimeout(r, 20));
    // The second run has not started: model 1's session is not released under the first run.
    expect(h.log).toEqual(['create s1 model 1 auto', 'run s1', 'run s1']);
    open();
    const [ra, rb] = await Promise.all([a, b]);
    expect([ra.sessionReused, rb.sessionReused]).toEqual([true, false]);
    expect(h.log.slice(3)).toEqual(['release s1', 'create s2 model 2 auto', 'run s2']);
  });

  it('two models of 300 MB, two kept at most: the first is released before the second loads (512 MB in all)', async () => {
    const mb300 = 300 * 1024 * 1024;
    // Keyed as the Library keys them.
    const [a, b] = [model(1, mb300), model(2, mb300)];
    await h.api.run(inputs(a, { reuse: { sessions: 2 }, modelKey: await keyOf(a) }), () => {});
    await h.api.run(inputs(b, { reuse: { sessions: 2 }, modelKey: await keyOf(b) }), () => {});
    expect(h.log).toEqual(['create s1 model 1 auto', 'run s1', 'release s1', 'create s2 model 2 auto', 'run s2']);
  }, 60_000);

  it('pair batch with runs longer than the idle period: the other model stays loaded while one runs', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const two = { reuse: { sessions: 2 } };
    await h.api.run(inputs(model(1), two), () => {});
    let open = () => {};
    h.gate = new Promise((r) => (open = r));
    const b = h.api.run(inputs(model(2), two), () => {});
    await vi.waitFor(() => expect(h.log).toContain('run s2'));
    await vi.advanceTimersByTimeAsync(SESSION_IDLE_MS * 3);
    expect(h.log).not.toContain('release s1');
    open();
    h.gate = null;
    await b;
    const again = await h.api.run(inputs(model(1), two), () => {});
    expect(again.sessionReused).toBe(true);
    // With no run under way, the idle period releases both.
    await vi.advanceTimersByTimeAsync(SESSION_IDLE_MS);
    expect(h.log.filter((l) => l.startsWith('release')).sort()).toEqual(['release s1', 'release s2']);
  });

  it('releaseSessions during a run waits for it to end, and the running session is not kept', async () => {
    const two = { reuse: { sessions: 2 } };
    await h.api.run(inputs(model(1), two), () => {});
    let open = () => {};
    h.gate = new Promise((r) => (open = r));
    const b = h.api.run(inputs(model(2), two), () => {});
    await vi.waitFor(() => expect(h.log).toContain('run s2'));
    let done = false;
    const released = h.api.releaseSessions().then(() => (done = true));
    await new Promise((r) => setTimeout(r, 20));
    // Nothing is released while model 2 is inside its run, and the release has not answered.
    expect(h.log.filter((l) => l.startsWith('release'))).toEqual([]);
    expect(done).toBe(false);
    open();
    h.gate = null;
    const rb = await b;
    await released;
    expect(rb.labelCounts).toBeDefined();
    expect(h.log.filter((l) => l.startsWith('release')).sort()).toEqual(['release s1', 'release s2']);
    const r = await h.api.run(inputs(model(2), two), () => {});
    expect(r.sessionReused).toBe(false);
  });

  it('with the Library key, the worker keeps the session by key and runs without the model bytes', async () => {
    const key = await keyOf(model(1));
    const keyed = { ...reuse, modelKey: key };
    await h.api.run(inputs(model(1), keyed), () => {});
    expect(await h.api.hasSession(key, 'auto')).toBe(true);
    expect(await h.api.hasSession(key, 'wasm')).toBe(false);
    const r = await h.api.run(inputs(new Uint8Array(0), keyed), () => {});
    expect(r.sessionReused).toBe(true);
    expect(h.log.filter((l) => l.startsWith('create'))).toHaveLength(1);
  });

  it('a run without bytes whose session is gone fails with SESSION_GONE before the image is read or prepared', async () => {
    const keyed = { ...reuse, modelKey: await keyOf(model(1)) };
    // A NaN voxel would fail the run with its own message if the image were read first.
    const voxels = new Float32Array([Number.NaN, 0, 0, 0, 0, 0, 0, 0]);
    await expect(h.api.run(inputs(new Uint8Array(0), { ...keyed, voxels }), () => {})).rejects.toThrow(SESSION_GONE);
    expect(h.preprocessed).toBe(0);
    expect(h.log).toEqual([]);
  });

  it('runKept: with its session gone, the voxels are handed back unread; with it kept, the run goes as run', async () => {
    const m = model(1);
    const keyed = { ...reuse, modelKey: await keyOf(m) };
    const voxels = new Int16Array(8).fill(7);
    const gone = await h.api.runKept(inputs(new Uint8Array(0), { ...keyed, voxels }), () => {});
    expect(gone).toEqual({ sessionGone: true, voxels });
    expect(h.transferred).toEqual([voxels.buffer]);
    expect(h.preprocessed).toBe(0);
    await h.api.run(inputs(m, keyed), () => {});
    const r = await h.api.runKept(inputs(new Uint8Array(0), { ...keyed, runId: 'k' }), () => {});
    expect(r).toMatchObject({ runId: 'k', sessionReused: true });
  });

  it('in development, a model key sent with another file\'s bytes is refused', async () => {
    expect(import.meta.env.DEV).toBe(true);
    const keyed = { ...reuse, modelKey: await keyOf(model(1)) };
    await expect(h.api.run(inputs(model(2), keyed), () => {})).rejects.toThrow('does not match');
    expect(h.log).toEqual([]);
  });
});
