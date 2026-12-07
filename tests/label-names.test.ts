import { describe, expect, it } from 'vitest';
import { labelName, segmentNameMap } from '../src/lib/benchmark/label-names';

describe('segment names for the per-label score table', () => {
  it('maps viewer segments by their index', () => {
    expect(segmentNameMap([{ index: 1, label: 'bright_voxels' }, { index: 2, label: ' ' }])).toEqual({ 1: 'bright_voxels' });
  });

  it('prefers the prediction’s name, then the reference’s, then "Label n"', () => {
    const pred = { 0: 'background', 1: 'bright_voxels' };
    const ref = { 1: 'vessel', 2: 'nidus' };
    expect(labelName(1, [pred, ref])).toBe('bright_voxels');
    expect(labelName(2, [pred, ref])).toBe('nidus');
    expect(labelName(3, [pred, undefined, ref])).toBe('Label 3');
  });
});
