import { describe, expect, it } from 'vitest';
import { PRESET_SAM_MODELS } from '../src/lib/sam/loader';

// The onnx-community SAM 2.1 exports keep the weights of BOTH graphs in
// `<graph>.onnx_data` sidecars. Without the decoder sidecar ORT fails at
// session creation with "Failed to load external data file".
describe('SAM 2.1 presets', () => {
  const sam2 = PRESET_SAM_MODELS.filter((p) => p.manifest.family === 'sam2');

  it('exist', () => {
    expect(sam2.length).toBeGreaterThan(0);
  });

  it.each(sam2.map((p) => [p.id, p] as const))(
    '%s declares encoder and decoder external data',
    (_, preset) => {
      for (const spec of [preset.manifest.encoder, preset.manifest.decoder]) {
        expect(spec.url).toMatch(/\.onnx$/);
        expect(spec.externalDataUrl).toBe(`${spec.url}_data`);
      }
    }
  );
});

describe('the bring-your-own-URL preset', () => {
  it('does not claim a licence for a model the user supplies', () => {
    const byo = PRESET_SAM_MODELS.find((p) => p.id === 'sam3-byo')!;
    expect(byo.manifest.encoder.url).toBeNull();
    expect(byo.manifest.license).not.toMatch(/Apache|MIT|BSD/i);
    expect(byo.manifest.license).toBe("Your model's licence (check it)");
  });
});
