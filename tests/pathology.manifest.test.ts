import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parsePathologyManifest } from '../src/lib/pathology/manifest';

const example = JSON.parse(
  readFileSync(join(__dirname, '../examples/pathology/tissue_mask.json'), 'utf8')
) as Record<string, unknown>;

function withChanges(patch: Record<string, unknown>): Record<string, unknown> {
  return { ...structuredClone(example), ...patch };
}

describe('parsePathologyManifest', () => {
  it('accepts the bundled tissue-mask manifest', () => {
    const m = parsePathologyManifest(example);
    expect(m.mpp).toBe(1);
    expect(m.patch).toEqual([256, 256]);
    expect(m.output).toEqual({
      type: 'segmentation',
      labels: { 0: 'background', 1: 'tissue' },
      colors: { 1: '#22c55e' },
    });
    expect(m.preferredEP).toBe('auto');
  });

  it.each([
    [{ mpp: 0 }, /"mpp" must be a positive number/],
    [{ patch: [256] }, /"patch" must be an array of two numbers/],
    [{ patch: [256.5, 256] }, /must be whole numbers/],
    [{ stride: [512, 512] }, /"stride" must not exceed "patch"/],
    [{ channelOrder: 'rbg' }, /"channelOrder" must be one of rgb\|bgr/],
    [{ normalization: { type: 'zscore' } }, /normalization.type/],
    [{ output: { type: 'segmentation', labels: {} } }, /at least one label/],
    [{ output: { type: 'segmentation', labels: { 1: 'x' }, colors: { 1: 'green' } } }, /#rrggbb/],
    [{ output: { type: 'heatmap', label: 'tumour', color: 'red' } }, /#rrggbb/],
    [{ output: { type: 'mask' } }, /output.type/],
    [{ preferredEP: 'cuda' }, /preferredEP/],
    [{ sha256: 'abc' }, /sha256/],
  ])('rejects %j', (patch, message) => {
    expect(() => parsePathologyManifest(withChanges(patch))).toThrow(message);
  });

  it('rejects non-objects', () => {
    expect(() => parsePathologyManifest(null)).toThrow(/JSON object/);
    expect(() => parsePathologyManifest([])).toThrow(/JSON object/);
  });
});
