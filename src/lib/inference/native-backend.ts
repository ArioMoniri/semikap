/**
 * Native ONNX Runtime for the desktop (Tauri) app (ported from v0.16.2; issue #192, S4).
 *
 * The inference worker cannot call Tauri itself (the IPC bridge lives on the main window
 * only), so this module has two halves joined by a BroadcastChannel:
 *
 *  - main window: `startNativeOrtBridge()` (called once from main.tsx) answers requests by
 *    invoking the Rust commands of src-tauri/src/native_ort.rs with raw binary IPC bodies:
 *    no JSON for tensors.
 *  - worker: `createNativeSession()` returns the slice of onnxruntime-web's
 *    `InferenceSession` the sliding window uses (`inputNames`, `outputNames`, `run`,
 *    `release`). Each `run` sends one float32 tile to ONNX Runtime in the Rust process and
 *    gets the model output back; blending and argmax stay in sliding-window.ts, shared with
 *    the browser.
 *
 * Why: in the Linux web view (WebKitGTK) single-threaded WASM inference of 3-D models grew
 * the web process past ~9 GB, where WebKit kills it. Natively the model and activations live
 * outside the web process and run on every core.
 *
 * Only in the desktop app. A browser, the PWA and the dev server never start the bridge and
 * never ask it anything; they keep onnxruntime-web unchanged. In the desktop app, when the
 * runtime cannot load, `createNativeSession` resolves null and the caller uses
 * onnxruntime-web (src/lib/inference/ort.ts).
 *
 * Nothing here talks to the network: the bytes go from this page to the app's own process.
 * A model whose tensors point at other files (external data) is refused here and again in
 * Rust before ONNX Runtime loads it: ONNX Runtime would read those files.
 */
import { validateOnnx } from '../registry/onnx-validate';

/** Why a model with external data does not run natively (the same words as src-tauri/src/onnx_scan.rs). */
const EXTERNAL_DATA_REFUSED =
  "the model refers to data in other files (external data); the desktop app's native runtime only runs self-contained models";

const CHANNEL = 'tamias-native-ort';

/** Port of the desktop app's own page (src-tauri/src/localhost.rs `PORT`). */
export const DESKTOP_PORT = 26427;

export type NativeOp =
  | { op: 'available' }
  | { op: 'create'; model: Uint8Array; owner?: string }
  | { op: 'run'; id: number; input: string; dims: number[]; data: Float32Array }
  | { op: 'release'; id: number };

type Req = { kind: 'req'; rid: string } & NativeOp;
interface Res {
  kind: 'res';
  rid: string;
  ok: boolean;
  value?: unknown;
  error?: string;
}

interface NativeInfo {
  available: boolean;
  threads: number;
  info?: string | null;
  error?: string | null;
}
interface SessionInfo {
  id: number;
  inputs: string[];
  outputs: string[];
}

/** What the status bar shows: whether segmentation models run natively, and if not, why. */
export interface NativeOrtStatus {
  available: boolean;
  threads: number;
  error: string | null;
}

/** The part of the Web Locks API used here (navigator.locks). */
export interface LockManagerLike {
  request(name: string, callback: () => Promise<unknown> | unknown): Promise<unknown>;
}

/** How the worker reaches the main window's bridge (a BroadcastChannel in the app; a pipe in tests). */
export interface NativeTransport {
  call<T>(op: NativeOp, timeoutMs?: number): Promise<T>;
}

const lockName = (owner: string) => `${CHANNEL}:${owner}`;

function navigatorLocks(): LockManagerLike | undefined {
  return (globalThis as { navigator?: { locks?: LockManagerLike } }).navigator?.locks;
}

// ---------------------------------------------------------------- main window

type Invoke = (cmd: string, args?: unknown, opts?: { headers: Record<string, string> }) => Promise<unknown>;

let bridge: BroadcastChannel | null = null;

export interface BridgeOptions {
  /** Tauri's invoke (default: @tauri-apps/api/core, loaded on first use). */
  invoke?: Invoke;
  /** Web Locks, to notice a worker that was terminated with sessions open (default: navigator.locks). */
  locks?: LockManagerLike;
  /** Called once the runtime has been asked whether it loads. */
  onStatus?: (status: NativeOrtStatus) => void;
}

/**
 * Main-window side. Starts only inside the desktop app; returns whether it started.
 * Idempotent.
 */
export function startNativeOrtBridge(opts: BridgeOptions = {}): boolean {
  if (bridge) return true;
  if (typeof window === 'undefined' || !('__TAURI_INTERNALS__' in window)) return false;
  if (typeof BroadcastChannel === 'undefined') return false;
  const bc = new BroadcastChannel(CHANNEL);
  bridge = bc;
  let invokeP: Promise<Invoke> | null = null;
  const getInvoke = () =>
    (invokeP ??= opts.invoke
      ? Promise.resolve(opts.invoke)
      : import('@tauri-apps/api/core').then((m) => m.invoke as unknown as Invoke));
  const locks = opts.locks ?? navigatorLocks();
  /** Sessions each worker opened and has not released yet. */
  const owned = new Map<string, Set<number>>();
  const ownerOf = new Map<number, string>();
  /** Workers that are gone: a session they were still loading is released as soon as it exists. */
  const gone = new Set<string>();
  // One main window: sessions in the app process now are left by an earlier page (a reload, a
  // crashed web process). Free them before answering anything.
  const ready = getInvoke()
    .then((invoke) => invoke('ort_release_all'))
    .then(
      () => {},
      () => {}
    );

  const watchOwner = (owner: string) => {
    if (!locks || owned.has(owner)) return;
    owned.set(owner, new Set());
    // Granted only once the worker that holds this lock is gone (terminated or closed):
    // release whatever it left open.
    void locks
      .request(lockName(owner), async () => {
        const left = owned.get(owner) ?? new Set<number>();
        owned.delete(owner);
        gone.add(owner);
        const invoke = await getInvoke();
        for (const id of left) {
          ownerOf.delete(id);
          await invoke('ort_release', { id }).catch(() => {});
        }
      })
      .catch(() => {});
  };

  const handle = async (invoke: Invoke, m: Req): Promise<unknown> => {
    switch (m.op) {
      case 'available':
        return invoke('ort_available');
      case 'create': {
        if (m.owner) watchOwner(m.owner);
        const info = (await invoke('ort_create', m.model)) as SessionInfo;
        if (m.owner && gone.has(m.owner)) {
          // The worker was stopped while the model loaded: nobody will release this session.
          await invoke('ort_release', { id: info.id }).catch(() => {});
          throw new Error('the worker that asked for this session has stopped');
        }
        if (m.owner && owned.has(m.owner)) {
          owned.get(m.owner)!.add(info.id);
          ownerOf.set(info.id, m.owner);
        }
        return info;
      }
      case 'run': {
        const bytes = new Uint8Array(m.data.buffer, m.data.byteOffset, m.data.byteLength);
        const buf = (await invoke('ort_run', bytes, {
          headers: {
            'x-ort-session': String(m.id),
            'x-ort-input': m.input,
            'x-ort-dims': m.dims.join(','),
          },
        })) as ArrayBuffer;
        return decodeTensor(buf);
      }
      case 'release': {
        const owner = ownerOf.get(m.id);
        if (owner) owned.get(owner)?.delete(m.id);
        ownerOf.delete(m.id);
        return invoke('ort_release', { id: m.id });
      }
    }
  };

  bc.onmessage = (ev: MessageEvent<Req>) => {
    const m = ev.data;
    if (!m || m.kind !== 'req') return;
    void ready
      .then(getInvoke)
      .then((invoke) => handle(invoke, m))
      .then(
        (value) => bc.postMessage({ kind: 'res', rid: m.rid, ok: true, value } satisfies Res),
        (err: unknown) =>
          bc.postMessage({
            kind: 'res',
            rid: m.rid,
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          } satisfies Res)
      );
  };

  if (opts.onStatus) {
    const report = opts.onStatus;
    void ready
      .then(getInvoke)
      .then((invoke) => invoke('ort_available') as Promise<NativeInfo>)
      .then(
        (i) => report({ available: !!i.available, threads: i.threads ?? 0, error: i.available ? null : (i.error ?? 'unavailable') }),
        (e: unknown) => report({ available: false, threads: 0, error: e instanceof Error ? e.message : String(e) })
      );
  }
  return true;
}

/** Tests only: close the bridge and the worker-side channel so the next test starts clean. */
export function stopNativeOrtBridgeForTests(): void {
  bridge?.close();
  bridge = null;
  client?.bc.close();
  client = null;
  ownerLock = null;
}

/** Decode the `ort_run` wire format: [u32 ndim][u32 dims…][f32 LE data]. */
export function decodeTensor(buf: ArrayBuffer): { dims: number[]; data: Float32Array } {
  const view = new DataView(buf);
  const nd = view.getUint32(0, true);
  const dims: number[] = [];
  for (let i = 0; i < nd; i++) dims.push(view.getUint32(4 + 4 * i, true));
  const off = 4 + 4 * nd;
  const n = dims.reduce((a, b) => a * b, 1);
  if (buf.byteLength !== off + 4 * n) {
    throw new Error(`Native output has ${buf.byteLength} bytes; dims [${dims.join(',')}] need ${off + 4 * n}.`);
  }
  return { dims, data: new Float32Array(buf, off, n) };
}

// --------------------------------------------------------------------- worker

/**
 * True when this page or worker was loaded by the desktop app: its own page on
 * http://127.0.0.1:{@link DESKTOP_PORT}, or tauri://localhost (http(s)://tauri.localhost on
 * Windows) when that port was taken. The browser build and the dev server are not.
 */
export function inDesktopOrigin(
  loc: { protocol: string; hostname: string; port: string } | undefined = globalThis.location
): boolean {
  if (!loc) return false;
  if (loc.protocol === 'tauri:' || loc.hostname === 'tauri.localhost') return true;
  return loc.protocol === 'http:' && loc.hostname === '127.0.0.1' && loc.port === String(DESKTOP_PORT);
}

let client: { bc: BroadcastChannel; pending: Map<string, (r: Res) => void> } | null = null;
let seq = 0;
const clientTag = Math.random().toString(36).slice(2);

function broadcastTransport(): NativeTransport {
  return {
    call<T>(op: NativeOp, timeoutMs = 0): Promise<T> {
      if (!client) {
        const bc = new BroadcastChannel(CHANNEL);
        const pending = new Map<string, (r: Res) => void>();
        bc.onmessage = (ev: MessageEvent<Res>) => {
          const r = ev.data;
          if (r?.kind !== 'res') return;
          const cb = pending.get(r.rid);
          if (cb) {
            pending.delete(r.rid);
            cb(r);
          }
        };
        client = { bc, pending };
      }
      const { bc, pending } = client;
      const rid = `${clientTag}:${++seq}`;
      return new Promise<T>((resolve, reject) => {
        const timer =
          timeoutMs > 0
            ? setTimeout(() => {
                pending.delete(rid);
                reject(new Error('native ONNX Runtime bridge did not answer'));
              }, timeoutMs)
            : null;
        pending.set(rid, (r) => {
          if (timer) clearTimeout(timer);
          if (r.ok) resolve(r.value as T);
          else reject(new Error(r.error ?? 'native ONNX Runtime error'));
        });
        bc.postMessage({ kind: 'req', rid, ...op } satisfies Req);
      });
    },
  };
}

/** This worker's lock, held for as long as it lives (see the bridge's `watchOwner`). */
let ownerLock: Promise<string | undefined> | null = null;
function holdOwnerLock(locks: LockManagerLike | undefined, lifetime: Promise<unknown>): Promise<string | undefined> {
  if (!locks) return Promise.resolve(undefined);
  return (ownerLock ??= new Promise<string | undefined>((resolve) => {
    void locks
      .request(lockName(clientTag), () => {
        resolve(clientTag);
        return lifetime;
      })
      .catch(() => resolve(undefined));
  }));
}

interface TensorLike {
  data: unknown;
  dims: readonly number[];
}

export interface NativeTensor {
  type: 'float32';
  data: Float32Array;
  dims: number[];
  size: number;
  dispose(): void;
}

/** The subset of onnxruntime-web's InferenceSession our inference loops use. */
export interface NativeSession {
  readonly inputNames: readonly string[];
  readonly outputNames: readonly string[];
  /** Human-readable runtime description, e.g. "ONNX Runtime (native, 8 threads)". */
  readonly description: string;
  run(feeds: Record<string, TensorLike>): Promise<Record<string, NativeTensor>>;
  release(): Promise<void>;
}

export interface NativeSessionOptions {
  transport?: NativeTransport;
  /** Skip the desktop-origin check (tests that stand in for the app's worker). */
  force?: boolean;
  /** How long to wait for the bridge to say whether the runtime loads. */
  availableTimeoutMs?: number;
  locks?: LockManagerLike;
  /** Tests only: when this worker "dies". In the app it lives until terminated. */
  lifetime?: Promise<unknown>;
}

/**
 * Create a native session in the desktop app, or resolve null: in a browser, when no
 * bridge answers, or when the runtime library cannot load. A model the runtime cannot
 * load (or refuses: external data, more than one input, not float32) throws; the caller
 * falls back to onnxruntime-web and keeps the message.
 */
export async function createNativeSession(model: Uint8Array, opts: NativeSessionOptions = {}): Promise<NativeSession | null> {
  if (!opts.force && !inDesktopOrigin()) return null;
  if (!opts.transport && typeof BroadcastChannel === 'undefined') return null;
  // Before anything reaches the app process. The caller falls back to the web view.
  if (validateOnnx(model).externalData) throw new Error(EXTERNAL_DATA_REFUSED);
  const transport = opts.transport ?? broadcastTransport();
  let info: NativeInfo;
  try {
    info = await transport.call<NativeInfo>({ op: 'available' }, opts.availableTimeoutMs ?? 3000);
  } catch {
    return null;
  }
  if (!info.available) {
    console.warn('[TAMIAS] native ONNX Runtime unavailable:', info.error);
    return null;
  }
  const owner = await holdOwnerLock(opts.locks ?? navigatorLocks(), opts.lifetime ?? new Promise(() => {}));
  const s = await transport.call<SessionInfo>({ op: 'create', model, ...(owner ? { owner } : {}) });
  let released = false;
  return {
    inputNames: s.inputs,
    outputNames: s.outputs,
    description: `ONNX Runtime (native, ${info.threads} threads)`,
    async run(feeds) {
      const [input, t] = Object.entries(feeds)[0] ?? [];
      if (!input || !t) throw new Error('native run: no input');
      if (!(t.data instanceof Float32Array)) throw new Error('native run: float32 input expected');
      const out = await transport.call<{ dims: number[]; data: Float32Array }>({
        op: 'run',
        id: s.id,
        input,
        dims: [...t.dims],
        data: t.data,
      });
      const tensor: NativeTensor = {
        type: 'float32',
        data: out.data,
        dims: out.dims,
        size: out.data.length,
        dispose() {},
      };
      return { [s.outputs[0]!]: tensor };
    },
    async release() {
      if (released) return;
      released = true;
      await transport.call({ op: 'release', id: s.id });
    },
  };
}
