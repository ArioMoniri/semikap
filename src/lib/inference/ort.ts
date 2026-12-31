import { ort } from './ort-runtime';
import { createNativeSession, inDesktopOrigin } from './native-backend';
import { gpuPref } from './compute-pref';
import {
  gpuProbe,
  publishBackendReport,
  scopeGpu,
  wasmPlan,
  webChain,
  type BackendFallback,
  type BackendKind,
  type BackendReport,
  type GpuState,
  type NativeEpReport,
} from './backend-plan';

let configured = false;
let wasmReason: string | undefined;

/**
 * One-shot ORT environment configuration, before any session is created. Uses the
 * multi-threaded SIMD WASM binary when SharedArrayBuffer is available (cross-origin isolated
 * context); falls back to single-threaded SIMD otherwise (backend-plan.ts `wasmPlan`).
 */
export function configureOrt(): void {
  if (configured) return;
  configured = true;
  const isolated = !!(globalThis as unknown as { crossOriginIsolated?: boolean }).crossOriginIsolated;
  const cores = (globalThis as unknown as { navigator?: { hardwareConcurrency?: number } }).navigator?.hardwareConcurrency;
  const plan = wasmPlan({ isolated, cores });
  wasmReason = plan.reason;
  ort.env.wasm.numThreads = plan.threads;
  ort.env.wasm.simd = true;
  ort.env.logLevel = 'error';
}

/** `native`: ONNX Runtime in the desktop app's own process (native-backend.ts). */
export type Provider = 'webgpu' | 'webnn' | 'wasm' | 'native';
/** The providers of onnxruntime-web, in a browser and in the desktop app's web view. */
export type WebProvider = Exclude<Provider, 'native'>;

export interface CreatedSession<P extends Provider = Provider> {
  session: ort.InferenceSession;
  /** The provider that actually serviced this session. */
  provider: P;
  /** Providers that were attempted before the successful one. */
  attempted: P[];
  /** Why the native runtime was tried and not used (a model it could not load). */
  nativeError?: string;
  /** What the session runs on and why, in the form Settings and the status bar read. */
  report: BackendReport;
}

export interface SessionRequest {
  /** The model kind, for the report (Settings › Compute, the status bar). Unset: not published. */
  kind?: BackendKind;
  /** Try the desktop app's native runtime first (default; only in the desktop app). */
  native?: boolean;
  /** Weights in separate files (SAM, large encoders): onnxruntime-web reads them from memory. */
  externalData?: { path: string; data: Uint8Array }[];
}

let gpu: Promise<GpuState> | null = null;
/** Whether WebGPU can be used in this scope, asked once. */
export function webGpuState(): Promise<GpuState> {
  return (gpu ??= gpuProbe(scopeGpu()));
}

/** Tests only. */
export function resetBackendProbeForTests(): void {
  gpu = null;
  configured = false;
  wasmReason = undefined;
}

const EXTERNAL_DATA = "the model's weights are in separate files, which the native runtime does not open";
const NOT_LOADED = "the app's native runtime did not load";

function nativeReason(message: string): string {
  if (/external data/i.test(message)) return EXTERNAL_DATA;
  return message.replace(/^ONNX Runtime could not load the model: /, 'it could not load the model: ');
}

/**
 * Create an InferenceSession from raw ONNX bytes: the app's one backend selector. Every model
 * kind (segmentation, detection, SAM, pathology, foundation encoders) comes here; the order is
 * backend-plan.ts's:
 *
 *   1. native ONNX Runtime, in the desktop app (its own GPU provider, then its CPU provider)
 *   2. WebGPU, when the browser or web view grants an adapter
 *   3. WASM, SIMD, multi-threaded when the page is cross-origin isolated
 *
 * A manifest's `preferredEP` of "wasm" keeps the model on the CPU (WASM only); "webnn" tries
 * WebNN before WebGPU. The native session implements only the InferenceSession surface the
 * inference loops use (inputNames, outputNames, run, release).
 */
export async function createSession(
  bytes: Uint8Array,
  preferred: 'auto' | Provider = 'auto',
  opts: SessionRequest = {}
): Promise<CreatedSession> {
  const attempted: Provider[] = [];
  const fallbacks: BackendFallback[] = [];
  let nativeError: string | undefined;
  let nativeReport: BackendReport = { kind: opts.kind ?? 'segmentation', provider: 'native', gpu: false, fallbacks: [], at: 0 };
  const finish = (s: Omit<CreatedSession, 'report' | 'attempted'>, extra: Partial<BackendReport>): CreatedSession => {
    const report: BackendReport = {
      kind: opts.kind ?? 'segmentation',
      provider: s.provider,
      gpu: s.provider === 'webgpu' || s.provider === 'webnn',
      fallbacks,
      at: Date.now(),
      ...extra,
    };
    if (opts.kind) publishBackendReport(report);
    return { ...s, attempted, report, ...(nativeError ? { nativeError } : {}) };
  };

  // The native runtime has its own GPU providers, so it comes first for a manifest that asks for a
  // GPU too; one that asks for WASM (the CPU) stays in the web view.
  // Settings › Compute › Graphics card: Off keeps every model on the CPU.
  const gpuOff = (await gpuPref()) === 'off';
  if (opts.native !== false && preferred !== 'wasm' && inDesktopOrigin()) {
    if (opts.externalData?.length) {
      fallbacks.push({ backend: 'native', reason: EXTERNAL_DATA });
    } else {
      attempted.push('native');
      try {
        const native = await createNativeSession(bytes, {
          cpuOnly: gpuOff,
          // A GPU session whose first run failed now runs on the CPU: say so.
          onReport: (ep) => {
            if (opts.kind) publishBackendReport({ ...nativeReport, gpu: ep.gpu, native: ep, at: Date.now() });
          },
        });
        if (native) {
          console.info(`[TAMIAS] native backend: ${native.description}`);
          const ep: NativeEpReport | undefined = native.ep;
          const made = finish(
            { session: native as unknown as ort.InferenceSession, provider: 'native' },
            { gpu: !!ep?.gpu, ...(ep ? { native: ep } : {}) }
          );
          nativeReport = made.report;
          return made;
        }
        fallbacks.push({ backend: 'native', reason: NOT_LOADED });
      } catch (err) {
        nativeError = err instanceof Error ? err.message : String(err);
        fallbacks.push({ backend: 'native', reason: nativeReason(nativeError) });
        console.warn('[TAMIAS] native ONNX Runtime refused the model; running it in the web view:', err);
      }
    }
  }

  configureOrt();
  const { chain, skipped } = webChain(preferred, await webGpuState(), { gpuOff });
  fallbacks.push(...skipped);

  for (const provider of chain) {
    attempted.push(provider);
    try {
      const session = await ort.InferenceSession.create(bytes, {
        executionProviders: [provider],
        graphOptimizationLevel: 'all',
        ...(opts.externalData?.length ? { externalData: opts.externalData } : {}),
        // WASM: the CPU memory arena and the memory-pattern planner grow the
        // WebAssembly heap to its high-water mark and never give it back. With
        // 3-D models that took the Linux desktop web view (WebKitGTK) past its
        // memory limit, which kills the page. Plain allocation keeps it bounded.
        ...(provider === 'wasm' ? { enableCpuMemArena: false, enableMemPattern: false } : {}),
      });
      if (provider === 'wasm') {
        if (wasmReason && !fallbacks.length) fallbacks.push({ backend: 'wasm', reason: wasmReason });
        return finish({ session, provider }, { threads: ort.env.wasm.numThreads ?? 1 });
      }
      return finish({ session, provider }, {});
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      fallbacks.push({
        backend: provider,
        reason: provider === 'webgpu' ? 'WebGPU could not run this model' : `${provider} could not run this model`,
        detail: message.slice(0, 200),
      });
      console.warn(`[TAMIAS] EP "${provider}" unavailable:`, err);
    }
  }

  const detail = fallbacks.map((f) => `  ${f.backend}: ${(f.detail ?? f.reason).slice(0, 200)}`).join('\n');
  throw new Error(`Failed to create inference session on any provider (tried: ${attempted.join(', ')}):\n${detail}`);
}
