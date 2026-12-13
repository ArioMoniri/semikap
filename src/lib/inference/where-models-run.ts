/**
 * Where models run, in words for the status bar, the inspector and the export panel
 * (issue #192, S4). Kept apart from ort.ts so the interface does not load the runtime.
 */
import type { NativeOrtStatus } from './native-backend';

type ProviderName = 'native' | 'webgpu' | 'webnn' | 'wasm';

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

/** What the last segmentation run used (RunMeta). */
export interface LastRun {
  provider: ProviderName;
  attempted: readonly string[];
  nativeError?: string;
}

export interface RuntimeItem {
  label: string;
  title: string;
  status: 'success' | 'neutral' | 'warning';
}

const ELSEWHERE = 'SAM, pathology and foundation models run in the web view.';
const LOCAL = 'Nothing leaves this computer.';

/**
 * The status-bar item for segmentation models in the desktop app, or null in a browser
 * (`native` is null until the desktop app's bridge has asked the runtime).
 */
export function segmentationRuntime(native: NativeOrtStatus | null, last: LastRun | null): RuntimeItem | null {
  if (!native) return null;
  if (last && last.provider !== 'native') {
    const where = `Segmentation: web view (${providerLabel(last.provider)})`;
    if (last.attempted.includes('native')) {
      return {
        label: where,
        status: 'warning',
        title: `The native runtime could not run the last model${last.nativeError ? ` (${last.nativeError})` : ''}, so it ran in the web view with ${providerLabel(last.provider)}. ${LOCAL}`,
      };
    }
    return { label: where, status: 'neutral', title: `The model asked for ${providerLabel(last.provider)}, so it ran in the web view. ${LOCAL}` };
  }
  if (native.available) {
    return {
      label: `Segmentation: native · ${native.threads} threads`,
      status: 'success',
      title: `Segmentation models run in the desktop app's own process with ONNX Runtime on ${native.threads} threads, not in the web view. ${ELSEWHERE} ${LOCAL}`,
    };
  }
  return {
    label: 'Segmentation: web view',
    status: 'neutral',
    title: `ONNX Runtime did not load in the desktop app${native.error ? ` (${native.error})` : ''}, so segmentation models run in the web view, as in the browser. ${LOCAL}`,
  };
}
