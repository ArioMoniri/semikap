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
import type { NativeEpReport, NativeProvider, NativeSkip } from './backend-plan';

/** Why a model with external data does not run natively (the same words as src-tauri/src/onnx_scan.rs). */
const EXTERNAL_DATA_REFUSED =
  "the model refers to data in other files (external data); the desktop app's native runtime only runs self-contained models";

const CHANNEL = 'tamias-native-ort';

/** Port of the desktop app's own page (src-tauri/src/localhost.rs `PORT`). */
export const DESKTOP_PORT = 26427;

export type NativeOp =
  | { op: 'available' }
  | { op: 'create'; model: Uint8Array; owner?: string; cpuOnly?: boolean }
  | { op: 'run'; id: number; input: string; dims: number[]; data: Float32Array }
  | { op: 'runNamed'; id: number; body: Uint8Array }
  | { op: 'report'; id: number }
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
  /** Providers sessions try, best first (src-tauri/src/accel.rs); older builds send none. */
  providers?: NativeProvider[];
  skipped?: NativeSkip[];
}
interface SessionInfo {
  id: number;
  inputs: string[];
  outputs: string[];
  input_types?: number[];
  output_types?: number[];
  /** One float32 input and a float32 first output: the tile path (ort_run) can carry it. */
  single_f32?: boolean;
  ep?: NativeEpReport;
}

/** What the status bar and Settings show: whether models run natively, on which provider, and if not, why. */
export interface NativeOrtStatus {
  available: boolean;
  threads: number;
  error: string | null;
  /** Providers native sessions try, best first; the CPU last. Empty: unknown (an older build). */
  providers?: NativeProvider[];
  /** Providers not tried on this computer, and why. */
  skipped?: NativeSkip[];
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
        const info = (await (m.cpuOnly
          ? invoke('ort_create', m.model, { headers: { 'x-ort-provider': 'cpu' } })
          : invoke('ort_create', m.model))) as SessionInfo;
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
      case 'runNamed':
        return invoke('ort_run_named', m.body, { headers: { 'x-ort-session': String(m.id) } });
      case 'report':
        return invoke('ort_report', { id: m.id });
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
        (i) =>
          report({
            available: !!i.available,
            threads: i.threads ?? 0,
            error: i.available ? null : (i.error ?? 'unavailable'),
            providers: i.providers ?? [],
            skipped: i.skipped ?? [],
          }),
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

/** ONNX TensorProto element types the named path carries (src-tauri/src/native_ort.rs DTYPES). */
const DTYPE_CODE = { float32: 1, uint8: 2, int8: 3, int32: 6, int64: 7, bool: 9 } as const;
export type NamedType = keyof typeof DTYPE_CODE;
const CODE_TYPE = Object.fromEntries(Object.entries(DTYPE_CODE).map(([k, v]) => [v, k])) as Record<number, NamedType>;
const ELEMENT_BYTES: Record<NamedType, number> = { float32: 4, uint8: 1, int8: 1, int32: 4, int64: 8, bool: 1 };

export interface NamedTensor {
  name: string;
  type: NamedType;
  dims: number[];
  data: Float32Array | Uint8Array | Int8Array | Int32Array | BigInt64Array;
}

/** [u32 count] then per tensor [u32 name length][name][u8 type][u32 ndim][u32 dims…][u64 byte length][data]. */
export function encodeNamed(tensors: readonly NamedTensor[]): Uint8Array {
  const enc = new TextEncoder();
  const names = tensors.map((t) => enc.encode(t.name));
  let size = 4;
  tensors.forEach((t, i) => (size += 4 + names[i]!.length + 1 + 4 + 4 * t.dims.length + 8 + t.data.byteLength));
  const out = new Uint8Array(size);
  const v = new DataView(out.buffer);
  let o = 0;
  v.setUint32(o, tensors.length, true);
  o += 4;
  tensors.forEach((t, i) => {
    const n = names[i]!;
    v.setUint32(o, n.length, true);
    out.set(n, o + 4);
    o += 4 + n.length;
    v.setUint8(o, DTYPE_CODE[t.type]);
    o += 1;
    v.setUint32(o, t.dims.length, true);
    o += 4;
    for (const d of t.dims) {
      v.setUint32(o, d, true);
      o += 4;
    }
    v.setBigUint64(o, BigInt(t.data.byteLength), true);
    o += 8;
    out.set(new Uint8Array(t.data.buffer, t.data.byteOffset, t.data.byteLength), o);
    o += t.data.byteLength;
  });
  return out;
}

export function decodeNamed(buf: ArrayBuffer): NamedTensor[] {
  const v = new DataView(buf);
  const dec = new TextDecoder();
  const bad = () => new Error('Native output is not a well-formed list of tensors.');
  let o = 0;
  const need = (n: number) => {
    if (o + n > buf.byteLength) throw bad();
  };
  need(4);
  const count = v.getUint32(o, true);
  o += 4;
  const out: NamedTensor[] = [];
  for (let k = 0; k < count; k++) {
    need(4);
    const nl = v.getUint32(o, true);
    o += 4;
    need(nl + 5);
    const name = dec.decode(new Uint8Array(buf, o, nl));
    o += nl;
    const type = CODE_TYPE[v.getUint8(o)];
    if (!type) throw bad();
    o += 1;
    const nd = v.getUint32(o, true);
    o += 4;
    need(4 * nd + 8);
    const dims: number[] = [];
    for (let i = 0; i < nd; i++) dims.push(v.getUint32(o + 4 * i, true));
    o += 4 * nd;
    const len = Number(v.getBigUint64(o, true));
    o += 8;
    need(len);
    if (len !== dims.reduce((a, b) => a * b, 1) * ELEMENT_BYTES[type]) throw bad();
    const bytes = buf.slice(o, o + len);
    o += len;
    const data =
      type === 'float32'
        ? new Float32Array(bytes)
        : type === 'int64'
          ? new BigInt64Array(bytes)
          : type === 'int32'
            ? new Int32Array(bytes)
            : type === 'int8'
              ? new Int8Array(bytes)
              : new Uint8Array(bytes);
    out.push({ name, type, dims, data });
  }
  if (o !== buf.byteLength) throw bad();
  return out;
}

function namedType(t: TensorLike): NamedType {
  const declared = (t as { type?: string }).type;
  if (declared && declared in DTYPE_CODE) return declared as NamedType;
  if (t.data instanceof Float32Array) return 'float32';
  if (t.data instanceof BigInt64Array) return 'int64';
  if (t.data instanceof Int32Array) return 'int32';
  if (t.data instanceof Int8Array) return 'int8';
  if (t.data instanceof Uint8Array) return 'uint8';
  throw new Error(`native run: input type ${declared ?? 'unknown'} is not carried`);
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
  type: NamedType;
  data: Float32Array | Uint8Array | Int8Array | Int32Array | BigInt64Array;
  dims: number[];
  size: number;
  dispose(): void;
}

/** The subset of onnxruntime-web's InferenceSession our inference loops use. */
export interface NativeSession {
  readonly inputNames: readonly string[];
  readonly outputNames: readonly string[];
  /** Human-readable runtime description, e.g. "ONNX Runtime (native, CoreML)". */
  readonly description: string;
  /** Which provider runs the session and why (it changes if a GPU's first run falls back to the CPU). */
  readonly ep?: NativeEpReport;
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
  /** Called when the provider changes after the first run (a GPU run that fell back to the CPU). */
  onReport?: (ep: NativeEpReport) => void;
  /** Settings › Compute › Graphics card: Off. The CPU provider only. */
  cpuOnly?: boolean;
}

/**
 * Create a native session in the desktop app, or resolve null: in a browser, when no
 * bridge answers, or when the runtime library cannot load. A model the runtime cannot
 * load (or refuses: external data, a tensor type it does not carry) throws; the caller
 * falls back to onnxruntime-web and keeps the message. Models with one float32 input and
 * output use the tile path (ort_run); any other goes by name (ort_run_named).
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
  const s = await transport.call<SessionInfo>({
    op: 'create',
    model,
    ...(owner ? { owner } : {}),
    ...(opts.cpuOnly ? { cpuOnly: true } : {}),
  });
  let released = false;
  let ep = s.ep;
  let first = true;
  // The tile path carries one float32 tensor each way; everything else goes by name.
  const tile = (s.single_f32 ?? true) && s.outputs.length === 1;
  const wrap = (t: { name?: string; type: NamedType; dims: number[]; data: NativeTensor['data'] }): NativeTensor => ({
    type: t.type,
    data: t.data,
    dims: t.dims,
    size: t.data.length,
    dispose() {},
  });
  const afterFirstRun = async () => {
    if (!first) return;
    first = false;
    if (!ep?.gpu) return;
    try {
      const now = await transport.call<NativeEpReport>({ op: 'report', id: s.id });
      if (now && now.provider !== ep.provider) {
        ep = now;
        opts.onReport?.(now);
      }
    } catch {
      /* the report is for display only */
    }
  };
  return {
    inputNames: s.inputs,
    outputNames: s.outputs,
    get description() {
      return `ONNX Runtime (native, ${ep?.label ?? `${info.threads} threads`})`;
    },
    get ep() {
      return ep;
    },
    async run(feeds) {
      const entries = Object.entries(feeds);
      if (!entries.length) throw new Error('native run: no input');
      if (tile && entries.length === 1 && entries[0]![1].data instanceof Float32Array) {
        const [input, t] = entries[0]!;
        const out = await transport.call<{ dims: number[]; data: Float32Array }>({
          op: 'run',
          id: s.id,
          input,
          dims: [...t.dims],
          data: t.data as Float32Array,
        });
        await afterFirstRun();
        return { [s.outputs[0]!]: wrap({ type: 'float32', ...out }) };
      }
      const body = encodeNamed(
        entries.map(([name, t]) => ({ name, type: namedType(t), dims: [...t.dims], data: t.data as NamedTensor['data'] }))
      );
      const buf = await transport.call<ArrayBuffer>({ op: 'runNamed', id: s.id, body });
      await afterFirstRun();
      const out: Record<string, NativeTensor> = {};
      for (const t of decodeNamed(buf)) out[t.name] = wrap(t);
      return out;
    },
    async release() {
      if (released) return;
      released = true;
      await transport.call({ op: 'release', id: s.id });
    },
  };
}
