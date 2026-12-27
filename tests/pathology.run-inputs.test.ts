import { describe, expect, it } from 'vitest';
import { validatePathologyRunInputs } from '../src/lib/pathology/run-inputs';
import type { PathologyManifest } from '../src/types';

const manifest: PathologyManifest = {
  name: 'm',
  version: '1',
  license: 'MIT',
  mpp: 1,
  patch: [8, 8],
  stride: [8, 8],
  channelOrder: 'rgb',
  normalization: { type: 'none' },
  output: { type: 'segmentation', labels: { 0: 'a', 1: 'b' } },
};

const run = (over: Record<string, unknown> = {}) =>
  validatePathologyRunInputs({
    slideBytes: new Uint8Array([1]),
    slideName: 's.tif',
    modelBytes: new Uint8Array([1]),
    manifest,
    roi: { x: 0, y: 0, width: 10, height: 10 },
    ...over,
  } as never);

describe('validatePathologyRunInputs', () => {
  it('accepts a well-formed request', () => {
    expect(run().name).toBe('m');
  });

  it.each([
    [{ slideBytes: new Uint8Array() }, /no slide data/],
    [{ modelBytes: undefined }, /no model data/],
    [{ manifest: { ...manifest, mpp: -1 } }, /invalid manifest.*mpp/],
    [{ roi: { x: 0, y: 0, width: 0, height: 10 } }, /positive size/],
    [{ roi: { x: NaN, y: 0, width: 1, height: 1 } }, /finite/],
    [{ mppOverride: { x: 0, y: 0.5 } }, /µm per pixel/],
    [{ mppOverride: 0.5 }, /µm per pixel/],
    [{ displayRange: { low: 5, high: 5 } }, /minimum below/],
  ])('rejects %j', (over, message) => {
    expect(() => run(over)).toThrow(message);
  });
});
