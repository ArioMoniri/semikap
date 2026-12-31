/**
 * Where models run, in words for Settings › Compute, the status bar, the inspector and the
 * export panel (issue #192 S4, issue #40). Kept apart from ort.ts so the interface does not
 * load the runtime.
 */
import type { BackendInfo } from '../../types';
import { BACKEND_KINDS, describeBackend, kindLabel, type BackendKind, type BackendReport, type NativeProvider } from './backend-plan';
import type { NativeOrtStatus } from './native-backend';

export function providerLabel(p: string | undefined): string {
  switch (p) {
    case 'native':
      return 'native ONNX Runtime';
    case 'webgpu':
      return 'WebGPU';
    case 'webnn':
      return 'WebNN';
    case 'wasm':
      return 'WASM';
    default:
      return p ?? 'unknown';
  }
}

const NATIVE_LABEL: Record<NativeProvider, string> = {
  coreml: 'CoreML',
  directml: 'DirectML',
  tensorrt: 'TensorRT',
  cuda: 'CUDA',
  webgpu: 'WebGPU',
  cpu: 'CPU',
};

export interface RuntimeItem {
  label: string;
  title: string;
  status: 'success' | 'neutral' | 'warning';
}

const LOCAL = 'Nothing leaves this computer.';
const NO_GPU = 'Not available: models run on the CPU';

function webGpuWords(b: BackendInfo | null): string | null {
  if (b?.provider !== 'webgpu') return null;
  const vendor = b.adapter?.vendor && b.adapter.vendor !== 'unknown' ? b.adapter.vendor : null;
  return `WebGPU${vendor ? ` · ${vendor}` : ''}`;
}

/** The native runtime's best provider and, when it has no GPU one, why. */
function nativePlan(n: NativeOrtStatus): { gpu: string | null; why: string | null } {
  const best = n.providers?.[0];
  if (best && best !== 'cpu') return { gpu: NATIVE_LABEL[best], why: null };
  return { gpu: null, why: n.skipped?.[0]?.reason ?? null };
}

/** The desktop app's GPU provider ("CoreML"), or null (a browser, or no GPU provider here). */
export function nativeGpuLabel(native: NativeOrtStatus | null): string | null {
  return native?.available ? nativePlan(native).gpu : null;
}

/**
 * Settings › Compute › Graphics card. In the desktop app it follows the app's own runtime (which
 * runs most models), with the web view's WebGPU in the detail; in a browser, the browser's WebGPU.
 */
export function graphicsCard(
  backend: BackendInfo | null,
  native: NativeOrtStatus | null
): { text: string; status: 'success' | 'neutral'; detail?: string } {
  const web = webGpuWords(backend);
  if (native?.available) {
    const p = nativePlan(native);
    const detail = `Web view: ${web ?? 'no WebGPU'} (Transformers.js models and models with weights in separate files run there).`;
    if (p.gpu) return { text: `GPU through ${p.gpu}, in the app's own runtime`, status: 'success', detail };
    return { text: p.why ? `${NO_GPU}, because ${p.why}` : NO_GPU, status: 'neutral', detail };
  }
  if (native && web) return { text: `${web}, in the web view`, status: 'success' };
  if (web) return { text: web, status: 'success' };
  return { text: NO_GPU, status: 'neutral' };
}

/**
 * Status-bar items: one per model kind that ran in this window (newest first, at most three);
 * before any run, in the desktop app, where models will run.
 */
export function modelRuntimeItems(native: NativeOrtStatus | null, reports: Partial<Record<BackendKind, BackendReport>>): RuntimeItem[] {
  const ran = Object.values(reports)
    .filter((r): r is BackendReport => !!r)
    .sort((a, b) => b.at - a.at)
    .slice(0, 3);
  if (ran.length) {
    return ran.map((r) => {
      const d = describeBackend(r);
      return { label: d.line, title: `${d.detail} ${LOCAL}`, status: d.status };
    });
  }
  if (!native) return [];
  if (!native.available) {
    return [
      {
        label: 'Models: web view',
        status: 'neutral',
        title: `ONNX Runtime did not load in the desktop app${native.error ? ` (${native.error})` : ''}, so models run in the web view, as in the browser. ${LOCAL}`,
      },
    ];
  }
  const p = nativePlan(native);
  if (p.gpu) {
    return [
      {
        label: `Models: GPU (${p.gpu})`,
        status: 'success',
        title: `Models run in the desktop app's own process with ONNX Runtime and ${p.gpu}, and on its ${native.threads} CPU threads where the graphics card cannot. ${LOCAL}`,
      },
    ];
  }
  return [
    {
      label: p.why ? `Models: CPU, because ${p.why}` : 'Models: CPU',
      status: 'neutral',
      title: `Models run in the desktop app's own process with ONNX Runtime on ${native.threads} CPU threads. ${LOCAL}`,
    },
  ];
}

/** Settings › Compute › Models: every model kind and where it last ran. */
export function modelLines(reports: Partial<Record<BackendKind, BackendReport>>): { kind: BackendKind; text: string; detail?: string; status: RuntimeItem['status'] }[] {
  return BACKEND_KINDS.map((kind) => {
    const r = reports[kind];
    if (!r) return { kind, text: `${kindLabel(kind)}: not run yet`, status: 'neutral' as const };
    const d = describeBackend(r);
    return { kind, text: d.line, detail: d.detail, status: d.status };
  });
}

/** One line for Settings › Compute: how many model kinds ran on the GPU and on the CPU. */
export function modelSummary(reports: Partial<Record<BackendKind, BackendReport>>): string {
  const ran = Object.values(reports).filter((r): r is BackendReport => !!r);
  if (!ran.length) return 'Models: none run yet in this window';
  const gpu = ran.filter((r) => r.gpu).length;
  const cpu = ran.length - gpu;
  return `Models: ${[gpu ? `${gpu} on the GPU` : '', cpu ? `${cpu} on the CPU` : ''].filter(Boolean).join(', ')}`;
}
