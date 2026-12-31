/**
 * Where models run, in plain words (issue #40; was the segmentation-only item of #192 S4):
 * Settings › Compute's "Graphics card" line follows the desktop app's native runtime, not only
 * the web view's WebGPU; the status bar has an item per model kind that ran.
 */
import { describe, expect, it } from 'vitest';
import { graphicsCard, modelLines, modelRuntimeItems, modelSummary, providerLabel } from '../src/lib/inference/where-models-run';
import type { BackendReport } from '../src/lib/inference/backend-plan';
import type { NativeOrtStatus } from '../src/lib/inference/native-backend';
import type { BackendInfo } from '../src/types';

const cpuWeb: BackendInfo = { provider: 'wasm', crossOriginIsolated: true, wasmThreads: 8 };
const gpuWeb: BackendInfo = {
  provider: 'webgpu',
  crossOriginIsolated: true,
  adapter: { vendor: 'apple', architecture: 'metal-3', device: '', description: '' },
};
const coreml: NativeOrtStatus = { available: true, threads: 8, error: null, providers: ['coreml', 'cpu'], skipped: [] };
const cpuOnly: NativeOrtStatus = {
  available: true,
  threads: 8,
  error: null,
  providers: ['cpu'],
  skipped: [{ provider: 'webgpu', reason: 'this build has no GPU provider for Linux' }],
};

describe('providerLabel', () => {
  it('names each provider as people read it', () => {
    expect(providerLabel('native')).toBe('native ONNX Runtime');
    expect(providerLabel('webgpu')).toBe('WebGPU');
    expect(providerLabel('webnn')).toBe('WebNN');
    expect(providerLabel('wasm')).toBe('WASM');
    expect(providerLabel(undefined)).toBe('unknown');
  });
});

describe('graphicsCard (Settings › Compute)', () => {
  it('a browser: WebGPU and the vendor, or the CPU', () => {
    expect(graphicsCard(gpuWeb, null).text).toBe('WebGPU · apple');
    expect(graphicsCard(cpuWeb, null)).toMatchObject({ text: 'Not available: models run on the CPU', status: 'neutral' });
  });

  it('the desktop app follows its native runtime, whatever the web view offers', () => {
    const g = graphicsCard(cpuWeb, coreml);
    expect(g.text).toBe("GPU through CoreML, in the app's own runtime");
    expect(g.status).toBe('success');
    expect(g.detail).toMatch(/web view: no WebGPU/i);
    expect(graphicsCard(cpuWeb, { ...coreml, providers: ['directml', 'webgpu', 'cpu'] }).text).toBe(
      "GPU through DirectML, in the app's own runtime"
    );
  });

  it('a native runtime with no GPU provider says why', () => {
    expect(graphicsCard(cpuWeb, cpuOnly).text).toBe(
      'Not available: models run on the CPU, because this build has no GPU provider for Linux'
    );
  });

  it('a native runtime that did not load: the web view decides', () => {
    const off: NativeOrtStatus = { available: false, threads: 0, error: 'libonnxruntime not found', providers: [], skipped: [] };
    expect(graphicsCard(gpuWeb, off).text).toBe('WebGPU · apple, in the web view');
    expect(graphicsCard(cpuWeb, off).text).toBe('Not available: models run on the CPU');
  });
});

const report = (r: Partial<BackendReport>): BackendReport => ({ kind: 'segmentation', provider: 'wasm', gpu: false, fallbacks: [], at: 1, ...r });

describe('modelRuntimeItems (status bar)', () => {
  it('a browser before any run: nothing (the first item already says WebGPU or the CPU)', () => {
    expect(modelRuntimeItems(null, {})).toEqual([]);
  });

  it('the desktop app before any run: where models will run', () => {
    const [i] = modelRuntimeItems(coreml, {});
    expect(i!.label).toBe('Models: GPU (CoreML)');
    expect(i!.status).toBe('success');
    expect(i!.title).toMatch(/Nothing leaves this computer/);
    expect(modelRuntimeItems(cpuOnly, {})[0]!.label).toBe('Models: CPU, because this build has no GPU provider for Linux');
  });

  it('one item per model kind that ran, newest first, at most three', () => {
    const items = modelRuntimeItems(coreml, {
      segmentation: report({ provider: 'native', gpu: true, native: { provider: 'coreml', label: 'CoreML', gpu: true, fallbacks: [], skipped: [] }, at: 1 }),
      sam: report({ kind: 'sam', provider: 'webgpu', gpu: true, at: 3 }),
      pathology: report({ kind: 'pathology', fallbacks: [{ backend: 'webgpu', reason: 'the graphics card was not available' }], at: 2 }),
      foundation: report({ kind: 'foundation', at: 0 }),
    });
    expect(items.map((i) => i.label)).toEqual([
      'SAM: WebGPU',
      'Pathology: CPU, because the graphics card was not available',
      'Segmentation: GPU (CoreML)',
    ]);
  });
});

describe('modelLines (Settings › Compute › Models)', () => {
  it('every model kind, with where it last ran or that it has not run', () => {
    const lines = modelLines({ sam: report({ kind: 'sam', provider: 'webgpu', gpu: true }) });
    expect(lines.find((l) => l.kind === 'sam')!.text).toBe('SAM: WebGPU');
    expect(lines.find((l) => l.kind === 'segmentation')!.text).toBe('Segmentation: not run yet');
    expect(lines).toHaveLength(6);
  });
});

describe('nativeGpuLabel and the first status-bar item', () => {
  it('names the native GPU provider, or null', async () => {
    const { nativeGpuLabel } = await import('../src/lib/inference/where-models-run');
    const { backendItem } = await import('../src/lib/ui/notices');
    expect(nativeGpuLabel(null)).toBeNull();
    expect(nativeGpuLabel(cpuOnly)).toBeNull();
    expect(nativeGpuLabel(coreml)).toBe('CoreML');
    expect(backendItem(cpuWeb, 8, 'CoreML')).toMatchObject({ label: "Runs on this computer's graphics card", status: 'success' });
    expect(backendItem(cpuWeb, 8, null).label).toBe("Runs on this computer's CPU");
  });
});

describe('modelSummary (the one line under Graphics card)', () => {
  it('counts the kinds that ran on the GPU and on the CPU', () => {
    expect(modelSummary({})).toBe('Models: none run yet in this window');
    expect(modelSummary({ sam: report({ kind: 'sam', provider: 'webgpu', gpu: true }) })).toBe('Models: 1 on the GPU');
    expect(
      modelSummary({
        sam: report({ kind: 'sam', provider: 'webgpu', gpu: true }),
        segmentation: report({}),
        pathology: report({ kind: 'pathology' }),
      })
    ).toBe('Models: 1 on the GPU, 2 on the CPU');
  });
});
