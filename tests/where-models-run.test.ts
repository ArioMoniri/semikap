/**
 * The status bar says where segmentation models run (issue #192, S4): in the desktop app's
 * own process with native ONNX Runtime, or in the web view, and why when native is off.
 */
import { describe, expect, it } from 'vitest';
import { providerLabel, segmentationRuntime } from '../src/lib/inference/where-models-run';

describe('providerLabel', () => {
  it('names each provider as people read it', () => {
    expect(providerLabel('native')).toBe('native ONNX Runtime');
    expect(providerLabel('webgpu')).toBe('WebGPU');
    expect(providerLabel('webnn')).toBe('WebNN');
    expect(providerLabel('wasm')).toBe('WASM');
    expect(providerLabel(undefined)).toBe('unknown');
  });
});

describe('segmentationRuntime (status bar)', () => {
  it('shows nothing in a browser: the web view item already says WebGPU or WASM', () => {
    expect(segmentationRuntime(null, null)).toBeNull();
  });

  it('the desktop app with the runtime loaded: native, with its threads', () => {
    const s = segmentationRuntime({ available: true, threads: 8, error: null }, null)!;
    expect(s.label).toBe('Segmentation: native · 8 threads');
    expect(s.status).toBe('success');
    expect(s.title).toMatch(/app's own process/);
    expect(s.title).toMatch(/SAM, pathology and foundation models run in the web view/);
    expect(s.title).toMatch(/Nothing leaves this computer/);
  });

  it('the runtime did not load: the web view, and the reason', () => {
    const s = segmentationRuntime({ available: false, threads: 0, error: 'libonnxruntime.so not found' }, null)!;
    expect(s.label).toBe('Segmentation: web view');
    expect(s.status).toBe('neutral');
    expect(s.title).toMatch(/libonnxruntime\.so not found/);
  });

  it('the last model ran natively', () => {
    const s = segmentationRuntime({ available: true, threads: 8, error: null }, { provider: 'native', attempted: ['native'] })!;
    expect(s.label).toBe('Segmentation: native · 8 threads');
  });

  it('the last model was refused by the native runtime: it ran in the web view, and says why', () => {
    const s = segmentationRuntime(
      { available: true, threads: 8, error: null },
      { provider: 'wasm', attempted: ['native', 'webgpu', 'webnn', 'wasm'], nativeError: 'opset 23 is not supported' }
    )!;
    expect(s.label).toBe('Segmentation: web view (WASM)');
    expect(s.status).toBe('warning');
    expect(s.title).toMatch(/opset 23 is not supported/);
  });

  it('a manifest that asked for WebGPU ran there: no warning, the label says so', () => {
    const s = segmentationRuntime({ available: true, threads: 8, error: null }, { provider: 'webgpu', attempted: ['webgpu'] })!;
    expect(s.label).toBe('Segmentation: web view (WebGPU)');
    expect(s.status).toBe('neutral');
  });
});
