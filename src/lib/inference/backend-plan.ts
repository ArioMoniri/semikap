/**
 * The backend selector's plan and its report (issue #40), without the runtime itself, so the
 * interface can read it without loading ONNX Runtime.
 *
 * Every model kind asks `createSession` (ort.ts) for a session; createSession follows this plan:
 *
 *   desktop app   native ONNX Runtime, which picks its own GPU provider (CoreML on macOS,
 *                 DirectML on Windows, WebGPU on Linux) and falls back to its CPU provider
 *                 (src-tauri/src/accel.rs); then the web view, as below
 *   browser, PWA  WebGPU when the browser grants an adapter → WASM (SIMD, multi-threaded when
 *                 the page is cross-origin isolated, else one thread)
 *
 * WebNN is tried only when a manifest asks for it. Each session ends in a BackendReport: the
 * backend that runs it, how much of the graph a GPU provider took when ONNX Runtime says, and
 * why every better backend was skipped or failed. Workers publish their reports on a
 * BroadcastChannel; the main window keeps the latest per model kind for Settings › Compute and
 * the status bar (useBackendReports).
 */

export type WebBackend = 'webgpu' | 'webnn' | 'wasm';
export type Backend = WebBackend | 'native';
export type Preferred = 'auto' | Backend;

/** Native execution providers (src-tauri/src/accel.rs `Accel`, serialised lowercase). */
export type NativeProvider = 'coreml' | 'directml' | 'tensorrt' | 'cuda' | 'webgpu' | 'cpu';

export const BACKEND_KINDS = ['segmentation', 'detection', 'sam', 'pathology', 'foundation', 'vlm'] as const;
export type BackendKind = (typeof BACKEND_KINDS)[number];

const KIND_LABEL: Record<BackendKind, string> = {
  segmentation: 'Segmentation',
  detection: 'Detection',
  sam: 'SAM',
  pathology: 'Pathology',
  foundation: 'Foundation models',
  vlm: 'Vision-language',
};

export function kindLabel(k: BackendKind): string {
  return KIND_LABEL[k];
}

export interface NativeSkip {
  provider: NativeProvider;
  reason: string;
  detail?: string;
}

/** The native session's own report (src-tauri/src/accel.rs `EpReport`). */
export interface NativeEpReport {
  provider: NativeProvider;
  label: string;
  gpu: boolean;
  placement?: { nodes: [string, number][]; coreml: { partitions: number; graph_nodes: number; supported_nodes: number } | null } | null;
  fallbacks: NativeSkip[];
  skipped: NativeSkip[];
}

export interface BackendFallback {
  backend: Backend;
  reason: string;
  detail?: string;
}

export interface BackendReport {
  kind: BackendKind;
  /** The backend that runs the session. */
  provider: Backend;
  /** True when a GPU runs it (WebGPU, WebNN, or a native GPU provider). */
  gpu: boolean;
  /** WASM threads. */
  threads?: number;
  /** For native sessions: the provider inside the app's own runtime. */
  native?: NativeEpReport;
  /** Better backends that were skipped or failed, in order. */
  fallbacks: BackendFallback[];
  /** When the session was made (ms since the epoch). */
  at: number;
}

export interface GpuState {
  /** The browser has WebGPU (navigator.gpu). */
  api: boolean;
  /** It granted an adapter. */
  adapter: boolean;
}

export interface GpuLike {
  requestAdapter(): Promise<unknown>;
}

/** Whether WebGPU can be used here: `navigator.gpu` existing is not enough. */
export async function gpuProbe(gpu: GpuLike | undefined): Promise<GpuState> {
  if (!gpu) return { api: false, adapter: false };
  try {
    return { api: true, adapter: !!(await gpu.requestAdapter()) };
  } catch {
    return { api: true, adapter: false };
  }
}

/** This scope's WebGPU entry point, if any (a window or a worker). */
export function scopeGpu(): GpuLike | undefined {
  return (globalThis as { navigator?: { gpu?: GpuLike } }).navigator?.gpu;
}

const NO_ADAPTER = 'the graphics card was not available';
const NO_WEBGPU = 'this browser does not offer WebGPU';
const CPU_ASKED = 'the model asks to run on the CPU';

export const GPU_OFF = 'the graphics card is turned off in Settings';

/** onnxruntime-web backends to try, best first, and why WebGPU was left out. Always ends with WASM. */
export function webChain(
  preferred: Preferred,
  gpu: GpuState,
  opts: { gpuOff?: boolean } = {}
): { chain: WebBackend[]; skipped: BackendFallback[] } {
  const skipped: BackendFallback[] = [];
  const chain: WebBackend[] = [];
  if (opts.gpuOff) {
    skipped.push({ backend: 'webgpu', reason: GPU_OFF });
    return { chain: ['wasm'], skipped };
  }
  if (preferred === 'wasm') {
    skipped.push({ backend: 'webgpu', reason: CPU_ASKED });
    return { chain: ['wasm'], skipped };
  }
  if (preferred === 'webnn') chain.push('webnn');
  if (gpu.adapter) chain.push('webgpu');
  else skipped.push({ backend: 'webgpu', reason: gpu.api ? NO_ADAPTER : NO_WEBGPU });
  chain.push('wasm');
  return { chain, skipped };
}

const NOT_ISOLATED = 'the page is not cross-origin isolated, so WASM runs on one thread';

/** WASM threads: SIMD with threads when the page is cross-origin isolated (up to 8), else one. */
export function wasmPlan(o: { isolated: boolean; cores: number | undefined }): { threads: number; reason?: string } {
  if (!o.isolated) return { threads: 1, reason: NOT_ISOLATED };
  return { threads: Math.max(1, Math.min(o.cores ?? 1, 8)) };
}

const WEB_LABEL: Record<WebBackend, string> = { webgpu: 'WebGPU', webnn: 'WebNN', wasm: 'WASM' };

export interface BackendWords {
  /** "GPU (CoreML)", "WebGPU", "CPU", "CPU, because …" */
  short: string;
  /** "Segmentation: GPU (CoreML)" */
  line: string;
  /** The technical detail, for the tooltip. */
  detail: string;
  status: 'success' | 'neutral' | 'warning';
}

function placementWords(r: NativeEpReport): string {
  const nodes = r.placement?.nodes ?? [];
  const total = nodes.reduce((s, [, n]) => s + n, 0);
  const cpu = nodes.find(([k]) => k === 'CPU')?.[1] ?? 0;
  const parts: string[] = [];
  if (r.gpu && total > 0) {
    parts.push(cpu > 0 ? `${total - cpu} of ${total} graph steps on the GPU, ${cpu} on the CPU` : `all ${total} graph steps on the GPU`);
  }
  const c = r.placement?.coreml;
  if (c && c.graph_nodes > 0) parts.push(`CoreML takes ${c.supported_nodes} of ${c.graph_nodes} operations in ${c.partitions} part${c.partitions === 1 ? '' : 's'}`);
  return parts.join('; ');
}

/** A report in plain words, for Settings › Compute and the status bar. */
export function describeBackend(r: BackendReport): BackendWords {
  const kind = kindLabel(r.kind);
  let short: string;
  let status: BackendWords['status'];
  const detail: string[] = [];
  if (r.provider === 'native' && r.native) {
    const n = r.native;
    if (n.gpu) {
      short = `GPU (${n.label})`;
      status = 'success';
    } else {
      const why = n.fallbacks[0]?.reason ?? n.skipped[0]?.reason;
      short = why ? `CPU, because ${why}` : 'CPU';
      status = n.fallbacks.length ? 'warning' : 'neutral';
    }
    detail.push(`Native ONNX Runtime in the app, ${n.label} provider`);
    const p = placementWords(n);
    if (p) detail.push(p);
    for (const f of n.fallbacks) detail.push(`${f.provider}: ${f.reason}${f.detail ? ` (${f.detail})` : ''}`);
  } else if (r.provider === 'native') {
    // A native runtime that does not say which provider it used: its CPU provider.
    short = 'CPU (native runtime)';
    status = 'success';
    detail.push('Native ONNX Runtime in the app, CPU provider');
  } else if (r.provider === 'webgpu' || r.provider === 'webnn') {
    short = WEB_LABEL[r.provider];
    status = 'success';
    detail.push(`${WEB_LABEL[r.provider]} in the ${r.fallbacks.some((f) => f.backend === 'native') ? 'web view' : 'browser'}`);
  } else {
    const why = r.fallbacks.find((f) => f.backend !== 'native')?.reason ?? r.fallbacks[0]?.reason;
    short = why ? `CPU, because ${why}` : 'CPU';
    status = r.fallbacks.some((f) => f.backend === 'native' && f.reason !== CPU_ASKED) ? 'warning' : 'neutral';
    detail.push(`WASM, ${r.threads ?? 1} thread${(r.threads ?? 1) === 1 ? '' : 's'}`);
  }
  for (const f of r.fallbacks) detail.push(`${f.backend === 'native' ? 'native runtime' : f.backend}: ${f.reason}${f.detail ? ` (${f.detail})` : ''}`);
  return { short, line: `${kind}: ${short}`, detail: `${detail.join('. ')}.`, status };
}

// ---------------------------------------------------------------- reports between workers and the window

const CHANNEL = 'tamias-backend-report';

/** Workers and the window: tell the window which backend a model kind ended up on. */
export function publishBackendReport(r: BackendReport): void {
  if (typeof BroadcastChannel === 'undefined') return;
  try {
    const bc = new BroadcastChannel(CHANNEL);
    bc.postMessage(r);
    bc.close();
  } catch {
    /* no channel here: the report is only for display */
  }
}

/** The window: follow reports from every worker. Returns the unsubscribe function. */
export function subscribeBackendReports(cb: (r: BackendReport) => void): () => void {
  if (typeof BroadcastChannel === 'undefined') return () => {};
  const bc = new BroadcastChannel(CHANNEL);
  bc.onmessage = (ev: MessageEvent<BackendReport>) => {
    const r = ev.data;
    if (r && typeof r === 'object' && (BACKEND_KINDS as readonly string[]).includes(r.kind)) cb(r);
  };
  return () => bc.close();
}
