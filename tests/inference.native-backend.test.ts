/**
 * Native ONNX Runtime in the desktop app (issue #192, slice S4; ported from v0.16.2).
 *
 * The inference worker cannot call Tauri, so tiles go worker → BroadcastChannel → main
 * window → `invoke('ort_run')` → src-tauri/src/native_ort.rs. These tests drive both halves
 * with a fake Tauri `invoke` (ort_run doubles the tile, like the Add(x, x) model of
 * src-tauri/tests/add.onnx). The real Rust code and real models are compared with WASM in
 * tests/native-ort-parity.test.ts.
 */
import { readFileSync } from 'node:fs';
import type { NativeOp } from '../src/lib/inference/native-backend';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DESKTOP_PORT,
  createNativeSession,
  decodeTensor,
  inDesktopOrigin,
  startNativeOrtBridge,
  stopNativeOrtBridgeForTests,
  type LockManagerLike,
  type NativeOrtStatus,
} from '../src/lib/inference/native-backend';

type Headers = { headers: Record<string, string> };

function fakeInvoke(over: { available?: boolean; createError?: string; createGate?: Promise<void>; releaseAllGate?: Promise<void> } = {}) {
  return vi.fn(async (cmd: string, args?: unknown, opts?: Headers): Promise<unknown> => {
    switch (cmd) {
      case 'ort_release_all':
        await over.releaseAllGate;
        return null;
      case 'ort_available':
        return over.available === false
          ? { available: false, threads: 0, info: null, error: 'libonnxruntime not found', run_ms: 0 }
          : { available: true, threads: 4, info: 'ORT Build Info: test', error: null, run_ms: 0 };
      case 'ort_create':
        if (over.createError) throw new Error(over.createError);
        await over.createGate;
        return { id: 7, inputs: ['x'], outputs: ['y'] };
      case 'ort_run': {
        const bytes = args as Uint8Array;
        const dims = opts!.headers['x-ort-dims']!.split(',').map(Number);
        const src = new Float32Array(bytes.slice().buffer);
        const buf = new ArrayBuffer(4 + 4 * dims.length + bytes.byteLength);
        const v = new DataView(buf);
        v.setUint32(0, dims.length, true);
        dims.forEach((d, i) => v.setUint32(4 + 4 * i, d, true));
        new Float32Array(buf, 4 + 4 * dims.length).set(src.map((x) => 2 * x));
        return buf;
      }
      case 'ort_release':
        return null;
    }
    throw new Error(`unexpected ${cmd}`);
  });
}

/** The app page served by the desktop app (src-tauri/src/localhost.rs). */
const DESKTOP = { protocol: 'http:', hostname: '127.0.0.1', port: String(DESKTOP_PORT) };

afterEach(() => {
  stopNativeOrtBridgeForTests();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('wire format', () => {
  it('decodes the ort_run reply and rejects a truncated one', () => {
    const buf = new ArrayBuffer(4 + 8 + 8);
    const v = new DataView(buf);
    v.setUint32(0, 2, true);
    v.setUint32(4, 1, true);
    v.setUint32(8, 2, true);
    v.setFloat32(12, 1.5, true);
    v.setFloat32(16, -3, true);
    const t = decodeTensor(buf);
    expect(t.dims).toEqual([1, 2]);
    expect([...t.data]).toEqual([1.5, -3]);
    expect(() => decodeTensor(buf.slice(0, 16))).toThrow(/need/);
  });
});

describe('where the native runtime is tried', () => {
  it('only in the desktop app: its 127.0.0.1 page, or tauri://localhost when the port was taken', () => {
    expect(inDesktopOrigin(DESKTOP)).toBe(true);
    expect(inDesktopOrigin({ protocol: 'tauri:', hostname: 'localhost', port: '' })).toBe(true);
    expect(inDesktopOrigin({ protocol: 'http:', hostname: 'tauri.localhost', port: '' })).toBe(true);
    expect(inDesktopOrigin({ protocol: 'https:', hostname: 'tauri.localhost', port: '' })).toBe(true);
    // The browser build and the dev server keep onnxruntime-web.
    expect(inDesktopOrigin({ protocol: 'https:', hostname: 'ariomoniri.github.io', port: '' })).toBe(false);
    expect(inDesktopOrigin({ protocol: 'http:', hostname: 'localhost', port: '5173' })).toBe(false);
    expect(inDesktopOrigin({ protocol: 'http:', hostname: '127.0.0.1', port: '4173' })).toBe(false);
    expect(inDesktopOrigin(undefined)).toBe(false);
  });

  it('the port is the one the desktop app serves its page on', () => {
    const rs = readFileSync('src-tauri/src/localhost.rs', 'utf8');
    expect(rs).toMatch(new RegExp(`pub const PORT: u16 = ${DESKTOP_PORT};`));
  });

  it('a browser gets no native session and asks nothing of a bridge', async () => {
    vi.stubGlobal('location', { protocol: 'https:', hostname: 'ariomoniri.github.io', port: '' });
    const transport = { call: vi.fn() };
    expect(await createNativeSession(new Uint8Array([1]), { transport })).toBeNull();
    expect(transport.call).not.toHaveBeenCalled();
  });

  it('the bridge is not started outside the desktop app', () => {
    vi.stubGlobal('window', {});
    const invoke = fakeInvoke();
    expect(startNativeOrtBridge({ invoke })).toBe(false);
    expect(invoke).not.toHaveBeenCalled();
  });
});

describe('worker ↔ BroadcastChannel ↔ main window ↔ invoke', () => {
  it('runs a tile, then releases the session in the Rust process', async () => {
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} });
    vi.stubGlobal('location', DESKTOP);
    const invoke = fakeInvoke();
    expect(startNativeOrtBridge({ invoke })).toBe(true);
    const s = await createNativeSession(new Uint8Array([1, 2, 3]));
    expect(s).not.toBeNull();
    expect(s!.inputNames).toEqual(['x']);
    expect(s!.description).toBe('ONNX Runtime (native, 4 threads)');
    const out = await s!.run({ x: { data: new Float32Array([1, 2, 3, 4]), dims: [1, 1, 2, 2] } });
    expect(out.y!.dims).toEqual([1, 1, 2, 2]);
    expect([...out.y!.data]).toEqual([2, 4, 6, 8]);
    expect(invoke.mock.calls.find((c) => c[0] === 'ort_run')![2]).toEqual({
      headers: { 'x-ort-session': '7', 'x-ort-input': 'x', 'x-ort-dims': '1,1,2,2' },
    });
    await s!.release();
    await s!.release();
    expect(invoke.mock.calls.filter((c) => c[0] === 'ort_release')).toEqual([['ort_release', { id: 7 }]]);
  });

  it('reports where models run once the bridge has asked the runtime', async () => {
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} });
    const seen: NativeOrtStatus[] = [];
    startNativeOrtBridge({ invoke: fakeInvoke(), onStatus: (s) => seen.push(s) });
    await vi.waitFor(() => expect(seen).toHaveLength(1));
    expect(seen[0]).toEqual({ available: true, threads: 4, error: null, providers: [], skipped: [] });
  });

  it('a runtime that cannot load: no session (the caller uses WASM), and the reason is reported', async () => {
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} });
    vi.stubGlobal('location', DESKTOP);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const seen: NativeOrtStatus[] = [];
    startNativeOrtBridge({ invoke: fakeInvoke({ available: false }), onStatus: (s) => seen.push(s) });
    expect(await createNativeSession(new Uint8Array([1]))).toBeNull();
    await vi.waitFor(() => expect(seen[0]).toEqual({ available: false, threads: 0, error: 'libonnxruntime not found', providers: [], skipped: [] }));
  });

  it('no bridge answering (an old page, or a browser tab on the same address): no session after the timeout', async () => {
    vi.stubGlobal('location', DESKTOP);
    const t0 = Date.now();
    expect(await createNativeSession(new Uint8Array([1]), { availableTimeoutMs: 50 })).toBeNull();
    expect(Date.now() - t0).toBeLessThan(5_000);
  });

  it('a model the native runtime cannot load is an error for the caller to fall back on', async () => {
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} });
    vi.stubGlobal('location', DESKTOP);
    startNativeOrtBridge({ invoke: fakeInvoke({ createError: 'ONNX Runtime could not load the model: opset 23' }) });
    await expect(createNativeSession(new Uint8Array([1]))).rejects.toThrow(/opset 23/);
  });
});

/** A minimal Web Locks API: one holder per name, the next request waits until it lets go. */
function fakeLocks(): LockManagerLike & { held: Set<string> } {
  const queues = new Map<string, Array<() => void>>();
  const held = new Set<string>();
  const grant = (name: string) => {
    const next = queues.get(name)?.shift();
    if (next) next();
    else held.delete(name);
  };
  return {
    held,
    request(name, cb) {
      return new Promise((resolve, reject) => {
        const run = () => {
          held.add(name);
          Promise.resolve()
            .then(() => cb())
            .then(resolve, reject)
            .finally(() => grant(name));
        };
        if (held.has(name)) queues.set(name, [...(queues.get(name) ?? []), run]);
        else run();
      });
    },
  };
}

describe('sessions are released when the worker is stopped mid-run', () => {
  it('the main window frees what a terminated worker left open', async () => {
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} });
    vi.stubGlobal('location', DESKTOP);
    const locks = fakeLocks();
    const invoke = fakeInvoke();
    startNativeOrtBridge({ invoke, locks });
    // The worker holds its lock for as long as it lives; terminating it lets go of the lock.
    let die!: () => void;
    const life = new Promise<void>((r) => (die = r));
    const s = await createNativeSession(new Uint8Array([1]), { locks, lifetime: life });
    expect(s).not.toBeNull();
    // Stopped before `release()` (Stop in the pre-label sheet terminates the worker).
    expect(invoke.mock.calls.some((c) => c[0] === 'ort_release')).toBe(false);
    die();
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith('ort_release', { id: 7 }));
  });
});

describe('review fixes (PR #200)', () => {
  it('a model whose tensors point at other files is refused before the bridge is asked to load it, and the error names no path', async () => {
    vi.stubGlobal('location', DESKTOP);
    const ops: string[] = [];
    const transport = {
      call: vi.fn(async (op: NativeOp) => {
        ops.push(op.op);
        if (op.op === 'available') return { available: true, threads: 4, info: null, error: null };
        return { id: 1, inputs: ['x'], outputs: ['y'] };
      }),
    };
    for (const f of [
      'native_ext_abs.onnx',
      'native_ext_rel.onnx',
      'external_in_if.onnx',
      'native_ext_sparse.onnx',
      'native_ext_function.onnx',
      'native_dl_bigvarint.onnx',
      'native_graph_twice.onnx',
    ]) {
      const bytes = new Uint8Array(readFileSync(`tests/fixtures/onnx/${f}`));
      const err = await createNativeSession(bytes, { transport }).then(
        () => null,
        (e: Error) => e
      );
      expect(err?.message, f).toMatch(/other files/);
      expect(err?.message, f).not.toMatch(/etc|passwd|weights\.bin/);
    }
    expect(ops).not.toContain('create');
  });

  it('a worker stopped while its model was still loading: the session is released as soon as it exists', async () => {
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} });
    vi.stubGlobal('location', DESKTOP);
    const locks = fakeLocks();
    let finishCreate!: () => void;
    const createGate = new Promise<void>((r) => (finishCreate = r));
    const invoke = fakeInvoke({ createGate });
    startNativeOrtBridge({ invoke, locks });
    let die!: () => void;
    const life = new Promise<void>((r) => (die = r));
    void createNativeSession(new Uint8Array([1]), { locks, lifetime: life, availableTimeoutMs: 1000 }).catch(() => {});
    await vi.waitFor(() => expect(invoke.mock.calls.some((c) => c[0] === 'ort_create')).toBe(true));
    die(); // terminated while ort_create is still loading the model
    await new Promise((r) => setTimeout(r, 10));
    finishCreate();
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith('ort_release', { id: 7 }));
  });

  it('a new page frees every session an earlier page left (reload, crashed web process) before it answers anything', async () => {
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} });
    vi.stubGlobal('location', DESKTOP);
    let freed!: () => void;
    const releaseAllGate = new Promise<void>((r) => (freed = r));
    const invoke = fakeInvoke({ releaseAllGate });
    startNativeOrtBridge({ invoke });
    const s = createNativeSession(new Uint8Array([1]));
    await new Promise((r) => setTimeout(r, 20));
    expect(invoke.mock.calls.map((c) => c[0])).toEqual(['ort_release_all']);
    freed();
    expect(await s).not.toBeNull();
    const order = invoke.mock.calls.map((c) => c[0]);
    expect(order[0]).toBe('ort_release_all');
    expect(order.indexOf('ort_create')).toBeGreaterThan(0);
  });

  it('without a bridge it waits 3 s by default for an answer, no longer', async () => {
    vi.useFakeTimers();
    try {
      vi.stubGlobal('location', DESKTOP);
      let settled: unknown = 'pending';
      void createNativeSession(new Uint8Array([1])).then((v) => (settled = v));
      await vi.advanceTimersByTimeAsync(2_900);
      expect(settled).toBe('pending');
      await vi.advanceTimersByTimeAsync(200);
      expect(settled).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('the app starts the bridge from main.tsx and reports its status to the store', () => {
    const main = readFileSync('src/main.tsx', 'utf8');
    expect(main).toMatch(/^startNativeOrtBridge\(\{ onStatus: \(s\) => useAppStore\.getState\(\)\.setNativeOrt\(s\) \}\);$/m);
  });
});

describe('named tensors: models with several or integer inputs and outputs (issue #40)', () => {
  it('encodes the layout the Rust side reads, and decodes it back', async () => {
    const { encodeNamed, decodeNamed } = await import('../src/lib/inference/native-backend');
    const buf = encodeNamed([{ name: 'ab', type: 'int64', dims: [2], data: BigInt64Array.from([1n, -2n]) }]);
    // [u32 1][u32 2]"ab"[u8 7][u32 1][u32 2][u64 16][16 bytes]
    expect(Array.from(buf.slice(0, 19))).toEqual([1, 0, 0, 0, 2, 0, 0, 0, 97, 98, 7, 1, 0, 0, 0, 2, 0, 0, 0]);
    expect(Array.from(buf.slice(19, 27))).toEqual([16, 0, 0, 0, 0, 0, 0, 0]);
    expect(buf.byteLength).toBe(27 + 16);
    const back = decodeNamed(buf.slice().buffer);
    expect(back[0]!.name).toBe('ab');
    expect(back[0]!.type).toBe('int64');
    expect(Array.from(back[0]!.data as BigInt64Array)).toEqual([1n, -2n]);
    expect(() => decodeNamed(buf.slice(0, buf.byteLength - 1).buffer)).toThrow(/well-formed/);
  });

  it('a SAM-style decoder (float and int64 inputs, several outputs) goes by name and gets every output', async () => {
    const { encodeNamed, decodeNamed } = await import('../src/lib/inference/native-backend');
    const calls: NativeOp[] = [];
    const transport = {
      call: vi.fn(async (op: NativeOp) => {
        calls.push(op);
        if (op.op === 'available') return { available: true, threads: 4 };
        if (op.op === 'create')
          return {
            id: 3,
            inputs: ['points', 'labels'],
            outputs: ['masks', 'scores'],
            input_types: [1, 7],
            output_types: [1, 1],
            single_f32: false,
            ep: { provider: 'coreml', label: 'CoreML', gpu: true, placement: null, fallbacks: [], skipped: [] },
          };
        if (op.op === 'runNamed') {
          const feeds = decodeNamed(op.body.slice().buffer);
          expect(feeds.map((f) => [f.name, f.type])).toEqual([
            ['points', 'float32'],
            ['labels', 'int64'],
          ]);
          return encodeNamed([
            { name: 'masks', type: 'float32', dims: [1, 2], data: Float32Array.from([0.5, -1]) },
            { name: 'scores', type: 'float32', dims: [1], data: Float32Array.from([0.9]) },
          ]).buffer;
        }
        if (op.op === 'report') return { provider: 'coreml', label: 'CoreML', gpu: true, placement: null, fallbacks: [], skipped: [] };
        return null;
      }),
    };
    const s = (await createNativeSession(new Uint8Array([1]), { transport, force: true }))!;
    expect(s.ep?.label).toBe('CoreML');
    expect(s.description).toBe('ONNX Runtime (native, CoreML)');
    const out = await s.run({
      points: { data: Float32Array.from([1, 2]), dims: [1, 1, 1, 2] },
      labels: { data: BigInt64Array.from([1n]), dims: [1, 1, 1] },
    });
    expect(Object.keys(out)).toEqual(['masks', 'scores']);
    expect(Array.from(out.masks!.data as Float32Array)).toEqual([0.5, -1]);
    expect(calls.map((c) => c.op)).toEqual(['available', 'create', 'runNamed', 'report']);
  });

  it('says so when a GPU session fell back to the CPU on its first run', async () => {
    const seen: string[] = [];
    const gpu = { provider: 'webgpu', label: 'WebGPU', gpu: true, placement: null, fallbacks: [], skipped: [] };
    const cpu = { ...gpu, provider: 'cpu', label: 'CPU', gpu: false, fallbacks: [{ provider: 'webgpu', reason: 'its first run failed: WebGPU could not run this model' }] };
    const transport = {
      call: vi.fn(async (op: NativeOp) => {
        if (op.op === 'available') return { available: true, threads: 4 };
        if (op.op === 'create') return { id: 1, inputs: ['x'], outputs: ['y'], single_f32: true, ep: gpu };
        if (op.op === 'run') return { dims: [1], data: Float32Array.from([1]) };
        if (op.op === 'report') return cpu;
        return null;
      }),
    };
    const s = (await createNativeSession(new Uint8Array([1]), { transport, force: true, onReport: (e) => seen.push(e.provider) }))!;
    await s.run({ x: { data: Float32Array.from([1]), dims: [1] } });
    await s.run({ x: { data: Float32Array.from([1]), dims: [1] } });
    expect(seen).toEqual(['cpu']);
    expect(s.ep?.provider).toBe('cpu');
    expect(transport.call.mock.calls.filter((c) => (c[0] as NativeOp).op === 'report')).toHaveLength(1);
  });

  it('the bridge passes named runs and reports to the Rust commands', async () => {
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} });
    vi.stubGlobal('location', DESKTOP);
    const base = fakeInvoke();
    const invoke = vi.fn(async (cmd: string, args?: unknown, opts?: Headers) => {
      if (cmd === 'ort_create') return { id: 9, inputs: ['a', 'b'], outputs: ['y'], single_f32: false };
      if (cmd === 'ort_run_named') {
        expect(opts).toEqual({ headers: { 'x-ort-session': '9' } });
        const { encodeNamed } = await import('../src/lib/inference/native-backend');
        return encodeNamed([{ name: 'y', type: 'float32', dims: [1], data: Float32Array.from([3]) }]).buffer;
      }
      return base(cmd, args, opts);
    });
    startNativeOrtBridge({ invoke });
    const s = (await createNativeSession(new Uint8Array([1])))!;
    const out = await s.run({ a: { data: Float32Array.from([1]), dims: [1] }, b: { data: Float32Array.from([2]), dims: [1] } });
    expect(Array.from(out.y!.data as Float32Array)).toEqual([3]);
  });
});

describe('Settings › Compute › Graphics card: Off', () => {
  it('the bridge asks the Rust side for the CPU provider only', async () => {
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} });
    vi.stubGlobal('location', DESKTOP);
    const invoke = fakeInvoke();
    startNativeOrtBridge({ invoke });
    const s = await createNativeSession(new Uint8Array([1]), { cpuOnly: true });
    expect(s).not.toBeNull();
    expect(invoke.mock.calls.find((c) => c[0] === 'ort_create')![2]).toEqual({ headers: { 'x-ort-provider': 'cpu' } });
  });
});
