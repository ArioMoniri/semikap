/**
 * The cross-backend accuracy cases (tests/parity/cases.ts, issue #40) cover every bundled example
 * model, from real images, with inputs that match their shapes; and the measures behave.
 */
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { argmaxMask, dice, measureOutput, minRowCosine, parityCases } from './parity/cases';

function onnxFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? onnxFiles(join(dir, e.name)) : e.name.endsWith('.onnx') ? [join(dir, e.name)] : []
  );
}

describe('parity cases', () => {
  it('cover every example model the app ships, with inputs of the right size', async () => {
    const cases = await parityCases();
    expect(new Set(cases.map((c) => c.model))).toEqual(new Set(onnxFiles('examples')));
    for (const c of cases) {
      expect(['examples/CT_AVM.nii.gz', 'examples/pathology/colon_he_cptac_coad.jpg']).toContain(c.image);
      for (const t of c.inputs) expect(t.data.length, `${c.id} ${t.name}`).toBe(t.dims.reduce((a, b) => a * b, 1));
      for (const f of c.from ?? []) expect(cases.findIndex((x) => x.id === f.case)).toBeLessThan(cases.indexOf(c));
    }
  }, 60_000);

  it('the real images give inputs that are not flat', async () => {
    for (const c of await parityCases()) {
      for (const t of c.inputs) {
        if (t.type !== 'float32' || t.data.length < 100) continue;
        const d = t.data as Float32Array;
        let min = Infinity;
        let max = -Infinity;
        for (const v of d) {
          min = Math.min(min, v);
          max = Math.max(max, v);
        }
        expect(max - min, `${c.id} ${t.name}`).toBeGreaterThan(0.1);
      }
    }
  }, 60_000);

  it('measures masks with Dice and embeddings with the smallest row cosine', () => {
    expect(dice([0, 1, 1, 2], [0, 1, 0, 2])).toBeCloseTo(0.8);
    expect(dice([0, 0], [0, 0])).toBe(1);
    expect(Array.from(argmaxMask([0, 5, 1, 1, 2, 0], [1, 2, 3]))).toEqual([1, 0, 0]);
    expect(minRowCosine([1, 0, 0, 1], [1, 0, 1, 1], [2, 2])).toBeCloseTo(Math.SQRT1_2);
    const m = measureOutput('cosine', { data: [1, 2, 3], dims: [3] }, { data: [1, 2, 3.01], dims: [3] });
    expect(m.ok).toBe(true);
    expect(measureOutput('threshold', { data: [1, -1, 1, 1], dims: [4] }, { data: [-1, -1, 1, 1], dims: [4] }).ok).toBe(false);
  });
});
