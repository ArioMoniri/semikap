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
    [{ activation: 'relu' }, /"activation" must be one of softmax\|sigmoid\|none/],
    [{ padColor: 'white' }, /"padColor" must be a #rrggbb colour/],
    [{ padColor: 'ffffff' }, /"padColor" must be a #rrggbb colour/],
    [
      { output: { type: 'segmentation', labels: { 0: 'a' }, transparentLabel: 3 } },
      /transparentLabel.*declared label/,
    ],
    [
      { output: { type: 'heatmap', label: 'x', transparentLabel: 0 } },
      /transparentLabel.*segmentation or classification/,
    ],
  ])('rejects %j', (patch, message) => {
    expect(() => parsePathologyManifest(withChanges(patch))).toThrow(message);
  });

  it('accepts activation, padColor and transparentLabel', () => {
    const m = parsePathologyManifest(
      withChanges({
        activation: 'sigmoid',
        padColor: '#f0f0f0',
        output: {
          type: 'classification',
          labels: { 0: 'normal', 1: 'tumour' },
          transparentLabel: null,
        },
      })
    );
    expect(m.activation).toBe('sigmoid');
    expect(m.padColor).toBe('#f0f0f0');
    expect(m.output).toEqual({
      type: 'classification',
      labels: { 0: 'normal', 1: 'tumour' },
      transparentLabel: null,
    });
  });

  it('rejects non-objects', () => {
    expect(() => parsePathologyManifest(null)).toThrow(/JSON object/);
    expect(() => parsePathologyManifest([])).toThrow(/JSON object/);
  });
});
