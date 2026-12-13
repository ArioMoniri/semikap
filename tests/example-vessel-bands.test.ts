/**
 * Guard for the label mapping test model (examples/label-mapping/vessel_bands):
 * the manifest parses and names five labels, the ONNX validates, and the
 * manifest's sha256 is that of the ONNX bytes (the app checks it on load).
 * Built by scripts/build_vessel_bands_onnx.py; about a thousand bytes of
 * thresholds for the real example scan (examples/CT_AVM.nii.gz), not a
 * trained model.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { webcrypto } from 'node:crypto';
import { parseManifest } from '../src/lib/inference/manifest';
import { modelLabelsOf } from '../src/lib/labels/mapping';
import { validateOnnx } from '../src/lib/registry/onnx-validate';

const ONNX = 'examples/label-mapping/vessel_bands.onnx';
const MANIFEST = 'examples/label-mapping/vessel_bands.json';

describe('vessel_bands test model', () => {
  const raw = JSON.parse(readFileSync(MANIFEST, 'utf8')) as { sha256: string };
  const bytes = new Uint8Array(readFileSync(ONNX));

  it('the manifest parses and names five labels beside the background', () => {
    const m = parseManifest(raw);
    expect(m.output.type).toBe('segmentation');
    expect(modelLabelsOf(m.output.labels).map((l) => l.name)).toEqual(['small_vessels', 'veins', 'arteries', 'nidus', 'bleed']);
    // The grid and order of the example scan, so it runs there without resampling.
    expect(m.spacing).toEqual([0.72, 0.72, 1]);
    expect(m.orientation).toBe('native');
  });

  it('the ONNX file is a tiny graph that validates', () => {
    const v = validateOnnx(bytes);
    expect(v.ok).toBe(true);
    expect(v.inputs).toContain('voxels');
    expect(v.outputs).toContain('seg');
    expect(bytes.length).toBeLessThan(4096);
  });

  it("the manifest's sha256 is that of the ONNX bytes", async () => {
    const digest = await webcrypto.subtle.digest('SHA-256', bytes);
    const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
    expect(hex).toBe(raw.sha256);
  });
});
