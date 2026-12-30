/*
 * SAM annotate (#153, #127): the rules the Segment step follows, kept out of
 * the panel so each one is checked on its own.
 */
import { describe, expect, it } from 'vitest';
import {
  formatMegabytes,
  labelIndexForKey,
  nextStructureValue,
  previewColor,
  propagationText,
  structureColor,
  structureName,
} from '../src/lib/sam/annotate';
import { KEEP_MODE, keptAfterWrite } from '../src/lib/sam/overwrite';
import { readPlaneFromSlices, writePlaneIntoSlices } from '../src/lib/ohif/planes';

describe('one named segment per structure (F-11)', () => {
  it('names structures "Structure 1, 2, ..." by their value', () => {
    expect(structureName(1)).toBe('Structure 1');
    expect(structureName(7)).toBe('Structure 7');
  });

  it('gives a new structure the next free value of the working segmentation', () => {
    expect(nextStructureValue([])).toBe(1);
    expect(nextStructureValue([{ index: 1 }, { index: 2 }])).toBe(3);
    expect(nextStructureValue([{ index: 4 }, { index: 1 }])).toBe(5);
  });

  it('gives each structure its own colour', () => {
    const colours = [1, 2, 3, 4, 5, 6].map(structureColor);
    expect(new Set(colours).size).toBe(6);
    expect(structureColor(1)).toMatch(/^#[0-9a-f]{6}$/);
  });
});

describe('the preview has a colour not already in use (F-05)', () => {
  it('differs from the colour of the label being kept and from every colour in use', () => {
    const used = ['#22C55E', '#ff00ff'];
    const c = previewColor(used);
    expect(c).toMatch(/^#[0-9a-f]{6}$/);
    expect(used.map((u) => u.toLowerCase())).not.toContain(c);
  });

  it('still returns a colour when every preview colour is taken', () => {
    expect(previewColor(['#ff00ff', '#00ffff', '#ffff00', '#ff8000', '#ffffff'])).toMatch(/^#[0-9a-f]{6}$/);
  });
});

describe('keys 1 to 9 choose a label (#127 item 7)', () => {
  it('maps a digit to a label index when there is such a label', () => {
    expect(labelIndexForKey('1', 3)).toBe(0);
    expect(labelIndexForKey('3', 3)).toBe(2);
    expect(labelIndexForKey('4', 3)).toBeNull();
    expect(labelIndexForKey('0', 3)).toBeNull();
    expect(labelIndexForKey('a', 3)).toBeNull();
    expect(labelIndexForKey('9', 12)).toBe(8);
  });
});

describe('real download sizes (F-25)', () => {
  it('never shows "0.0 MB": nothing for no bytes, real sizes otherwise', () => {
    expect(formatMegabytes(0)).toBeNull();
    expect(formatMegabytes(undefined)).toBeNull();
    expect(formatMegabytes(40_000)).toBe('under 0.1 MB');
    expect(formatMegabytes(5.25 * 1024 * 1024)).toBe('5.3 MB');
    expect(formatMegabytes(134 * 1024 * 1024)).toBe('134 MB');
  });
});

describe('honest propagation progress (F-12)', () => {
  it('says slices done of the total, and the time left once there is one', () => {
    expect(propagationText(0, 10, null)).toBe('0 of 10 slices done');
    expect(propagationText(3, 10, 'about 2 min left')).toBe('3 of 10 slices done · about 2 min left');
    expect(propagationText(1, 1, null)).toBe('1 of 1 slice done');
  });
});

describe('overwrite rule: Keep never changes another label (#127 item 5)', () => {
  it('writes in the fill-empty-and-same mode', () => {
    expect(KEEP_MODE).toBe('fill-empty-and-same');
  });

  it('keeps only voxels that are empty or already this label; other labels, and values no segment has, stay', () => {
    // A 4 × 2 plane: label 2 on the left two voxels of row 0, label 1 on the last voxel, a value 9 that is no segment.
    const slices = [Uint8Array.from([2, 2, 0, 1, 9, 0, 0, 0])];
    const mask = [1, 1, 1, 1, 1, 1, 1, 0];
    const plane = { axis: 2 as const, index: 0 };
    writePlaneIntoSlices(slices, [4, 2, 1], plane, mask, 1, KEEP_MODE);
    expect(Array.from(slices[0]!)).toEqual([2, 2, 1, 1, 9, 1, 1, 0]);
    // Read back as the label (1 where it is label 1): the 9 counts as left alone, not as kept.
    const after = readPlaneFromSlices(slices, [4, 2, 1], plane, 1);
    expect(keptAfterWrite(after, mask)).toEqual({ kept: 4, skipped: 3 });
  });

  it('refuses masks of another size', () => {
    expect(() => keptAfterWrite([0, 0], [1])).toThrow();
  });
});
