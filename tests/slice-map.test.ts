import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearSliceMarks, setSliceMarks, sliceMarksFor, subscribeSliceMarks } from '../src/lib/review/slice-marks';
import { MAX_ROWS, sliceMapRows, sliceMapSummary, sliceMapTable, type SliceMapLabel } from '../src/lib/review/slice-map';

const LESION: SliceMapLabel = {
  segmentationId: 'seg-a',
  segmentIndex: 1,
  name: 'Lesion',
  profile: { label: 1, slices: [40, 44], first: 40, last: 44, count: 2, gaps: [[41, 43]] },
  origin: 'hand',
};
const VESSEL: SliceMapLabel = {
  segmentationId: 'seg-a',
  segmentIndex: 2,
  name: 'Vessel',
  profile: { label: 2, slices: [10, 11, 12], first: 10, last: 12, count: 3, gaps: [] },
  origin: 'not recorded',
};
const EMPTY: SliceMapLabel = { segmentationId: 'seg-a', segmentIndex: 3, name: 'Cyst', profile: null, origin: 'not recorded' };

afterEach(() => clearSliceMarks());

describe('slice map rows', () => {
  it('draws the slices a label is on as filled cells and its gaps as hollow ones, with the gap count at the end', () => {
    const [row] = sliceMapRows([LESION], 2);
    expect(row!.label).toBe('Lesion');
    expect(row!.note).toBe('1 gap');
    expect(row!.cells.filter((c) => (c.mark ?? 'solid') === 'solid').map((c) => c.index)).toEqual([40, 44]);
    expect(row!.cells.filter((c) => c.mark === 'outline').map((c) => [c.index, c.note])).toEqual([
      [41, 'gap'],
      [42, 'gap'],
      [43, 'gap'],
    ]);
  });

  it('says "no gaps" and "not drawn" in the row note', () => {
    const rows = sliceMapRows([VESSEL, EMPTY], 2);
    expect(rows.map((r) => r.note)).toEqual(['no gaps', 'not drawn']);
    expect(rows[1]!.cells).toEqual([]);
  });

  it('names the segmentation when there is more than one', () => {
    const other = { ...VESSEL, segmentationId: 'seg-b', segmentationName: 'Reader 2' };
    const rows = sliceMapRows([{ ...LESION, segmentationName: 'Reader 1' }, other], 2);
    expect(rows.map((r) => r.label)).toEqual(['Reader 1 · Lesion', 'Reader 2 · Vessel']);
  });

  it('keeps at most seven rows', () => {
    const many = Array.from({ length: 10 }, (_, i) => ({ ...VESSEL, segmentIndex: i + 1, name: `L${i + 1}` }));
    expect(MAX_ROWS).toBe(7);
    expect(sliceMapRows(many, 2)).toHaveLength(7);
  });

  it('draws slices marked "to check" hatched, over what was there', () => {
    setSliceMarks({ segmentationId: 'seg-a', segmentIndex: 1, axis: 2, slices: [42, 44, 50] });
    const [row] = sliceMapRows([LESION], 2);
    const hatched = row!.cells.filter((c) => c.mark === 'hatch');
    expect(hatched.map((c) => [c.index, c.note])).toEqual([
      [42, 'to check'],
      [44, 'to check'],
      [50, 'to check'],
    ]);
    // A cell per slice: 40 drawn, 41 and 43 gaps, 42 and 44 to check, 50 to check.
    expect(row!.cells.map((c) => c.index).sort((a, b) => a - b)).toEqual([40, 41, 42, 43, 44, 50]);
    // Marks made along another axis are not drawn on this one.
    expect(sliceMapRows([LESION], 0)[0]!.cells.some((c) => c.mark === 'hatch')).toBe(false);
  });
});

describe('slice marks', () => {
  it('sets, replaces and clears the marks of a label, and tells subscribers', () => {
    const told = vi.fn();
    const off = subscribeSliceMarks(told);
    setSliceMarks({ segmentationId: 's', segmentIndex: 1, axis: 2, slices: [3, 1, 3] });
    expect(sliceMarksFor('s', 1, 2)).toEqual({ slices: [1, 3], note: 'to check' });
    setSliceMarks({ segmentationId: 's', segmentIndex: 1, axis: 2, slices: [7], note: 'carried, check' });
    expect(sliceMarksFor('s', 1, 2)).toEqual({ slices: [7], note: 'carried, check' });
    setSliceMarks({ segmentationId: 's', segmentIndex: 2, axis: 2, slices: [8] });
    clearSliceMarks({ segmentationId: 's', segmentIndex: 1 });
    expect(sliceMarksFor('s', 1, 2)).toBeNull();
    expect(sliceMarksFor('s', 2, 2)).not.toBeNull();
    clearSliceMarks({ segmentationId: 's' });
    expect(sliceMarksFor('s', 2, 2)).toBeNull();
    expect(told).toHaveBeenCalledTimes(5);
    off();
    setSliceMarks({ segmentationId: 's', segmentIndex: 1, axis: 2, slices: [1] });
    expect(told).toHaveBeenCalledTimes(5);
  });
});

describe('slice map table and summary', () => {
  it('lists first, last, count, gaps and origin per label, slices counted from 1', () => {
    const t = sliceMapTable([LESION, VESSEL, EMPTY]);
    expect(t.columns.map((c) => c.label)).toEqual(['Label', 'First slice', 'Last slice', 'Slices', 'Gaps', 'Origin']);
    expect(t.rows).toEqual([
      ['Lesion', 41, 45, 2, '1 (42–44)', 'hand'],
      ['Vessel', 11, 13, 3, '0', 'not recorded'],
      ['Cyst', null, null, 0, '0', 'not recorded'],
    ]);
  });

  it('leaves the origin empty until it has been read', () => {
    expect(sliceMapTable([{ ...LESION, origin: null }]).rows[0]!.at(-1)).toBeNull();
  });

  it('sums up the labels in one line', () => {
    expect(sliceMapSummary([LESION, VESSEL], 154)).toBe('Where each label is drawn on 154 slices: 2 labels, 1 gap.');
    expect(sliceMapSummary([VESSEL], 154)).toBe('Where each label is drawn on 154 slices: 1 label, no gaps.');
  });
});
