import { describe, expect, it } from 'vitest';
import { applySegmentOrigins, segmentFingerprints, SegmentProvenance, ALGORITHM_FAMILY } from '../src/lib/ohif/seg-provenance';

describe('segment fingerprints', () => {
  it('change when a voxel moves, not when another label changes', () => {
    const a = segmentFingerprints(new Uint8Array([1, 1, 0, 2]), [1, 2]);
    const moved = segmentFingerprints(new Uint8Array([1, 0, 1, 2]), [1, 2]);
    expect(moved.get(1)).not.toBe(a.get(1));
    expect(moved.get(2)).toBe(a.get(2));
    // Same count, different voxels: still different.
    expect(moved.get(1)!.split(':')[0]).toBe(a.get(1)!.split(':')[0]);
    expect(segmentFingerprints(new Uint8Array(4), [1]).get(1)).toMatch(/^0:/);
  });
});

describe('segment provenance', () => {
  const model = { name: 'Net', version: '1.0' };

  it('keeps untouched model output AUTOMATIC without reading the labels', () => {
    const p = new SegmentProvenance();
    p.recordWrite('s', model, new Uint8Array([1, 2, 0]), [1, 2]);
    expect(p.needsLabels('s')).toBe(false);
    expect([...p.origins('s', [1, 2, 3]).values()].map((o) => o.type)).toEqual(['AUTOMATIC', 'AUTOMATIC', 'MANUAL']);
  });

  it('tells edited from untouched segments once OHIF reports a change', () => {
    const p = new SegmentProvenance();
    p.recordWrite('s', model, new Uint8Array([1, 2, 0, 0]), [1, 2]);
    p.markModified('other');
    expect(p.needsLabels('s')).toBe(false);
    p.markModified('s');
    expect(p.needsLabels('s')).toBe(true);
    const o = p.origins('s', [1, 2, 3], new Uint8Array([1, 2, 2, 3]));
    expect(o.get(1)).toEqual({ type: 'AUTOMATIC', algorithm: model });
    expect(o.get(2)).toEqual({ type: 'SEMIAUTOMATIC', algorithm: model });
    expect(o.get(3)).toEqual({ type: 'MANUAL' });
  });

  it('counts a touched segmentation it cannot read as edited', () => {
    const p = new SegmentProvenance();
    p.recordWrite('s', model, new Uint8Array([1]), [1]);
    p.markModified();
    expect(p.origins('s', [1]).get(1)!.type).toBe('SEMIAUTOMATIC');
  });

  it('keeps an interactive tool SEMIAUTOMATIC and forgets removed segmentations', () => {
    const p = new SegmentProvenance();
    const sam = { name: 'SAM', version: '2.1.0', type: 'SEMIAUTOMATIC' as const };
    p.recordWrite('s', sam, new Uint8Array([1]), [1]);
    expect(p.algorithmOf('s')).toBe(sam);
    expect(p.origins('s', [1]).get(1)!.type).toBe('SEMIAUTOMATIC');
    p.forget('s');
    expect(p.origins('s', [1]).size).toBe(0);
  });

  it('treats a segment the model left empty but a person filled as MANUAL', () => {
    const p = new SegmentProvenance();
    p.recordWrite('s', model, new Uint8Array([1, 0]), [1, 2]);
    expect(p.origins('s', [2]).get(2)!.type).toBe('AUTOMATIC');
    p.markModified('s');
    expect(p.origins('s', [2], new Uint8Array([1, 2])).get(2)!.type).toBe('MANUAL');
  });
});

/**
 * The voxels that differ between two label volumes, as a write's change log
 * gives them (hand-computed on tiny arrays).
 */
function changes(before: ArrayLike<number>, after: ArrayLike<number>) {
  const offsets: number[] = [];
  const was: number[] = [];
  const now: number[] = [];
  for (let i = 0; i < before.length; i++) {
    if (before[i] !== after[i]) {
      offsets.push(i);
      was.push(before[i]!);
      now.push(after[i]!);
    }
  }
  return { length: offsets.length, offsets, before: was, after: now };
}

describe('a tool write into one segment', () => {
  const model = { name: 'Net', version: '1.0' };
  const sam = { name: 'SAM', version: '2.1.0', type: 'SEMIAUTOMATIC' as const };
  const prop = { name: 'Prop', version: '1', type: 'AUTOMATIC' as const };

  /** A tool write from `before` to `after` into segment `idx`; returns the labels after. */
  function write(p: SegmentProvenance, idx: number, tool: typeof sam | typeof prop, before: number[], after: number[]) {
    p.recordToolWrite('s', idx, tool, changes(before, after));
    return new Uint8Array(after);
  }

  it("into an empty segment of a hand-drawn segmentation: the tool's type; segments nobody recorded say nothing", () => {
    const p = new SegmentProvenance();
    // Segment 2 was painted by hand, then a tool filled segment 1.
    const now = write(p, 1, sam, [0, 0, 2, 0], [1, 1, 2, 0]);
    expect(p.needsLabels('s')).toBe(true);
    const o = p.origins('s', [1, 2], now);
    expect(o.get(1)).toEqual({ type: 'SEMIAUTOMATIC', algorithm: sam });
    // Left as the viewer writes it (MANUAL for its brush).
    expect(o.has(2)).toBe(false);
    // An automatic tool into an empty segment stays automatic.
    const q = new SegmentProvenance();
    q.recordToolWrite('s', 1, prop, changes([0, 0], [1, 1]));
    expect(q.origins('s', [1], new Uint8Array([1, 1])).get(1)).toEqual({ type: 'AUTOMATIC', algorithm: prop });
  });

  it("into a segment that held a person's voxels: SEMIAUTOMATIC and edited, never AUTOMATIC (#149 review, H2)", () => {
    const p = new SegmentProvenance();
    // Two hand voxels of segment 1 were there before the automatic write.
    const now = write(p, 1, prop, [1, 1, 0, 0], [1, 1, 1, 1]);
    expect(p.origins('s', [1], now).get(1)).toEqual({ type: 'SEMIAUTOMATIC', algorithm: prop, edited: true });
    // Even when the write replaced every hand voxel (they are gone, but a person's work was there).
    const q = new SegmentProvenance();
    q.recordToolWrite('s', 1, prop, changes([1, 1, 0, 0], [0, 0, 1, 1]));
    expect(q.origins('s', [1], new Uint8Array([0, 0, 1, 1])).get(1)).toEqual({ type: 'SEMIAUTOMATIC', algorithm: prop, edited: true });
  });

  it("into a model's segment: the model stays first and the tool is added; AUTOMATIC only while both are automatic and nobody edited", () => {
    const p = new SegmentProvenance();
    p.recordWrite('s', model, new Uint8Array([1, 2, 0, 0]), [1, 2]);
    let now = write(p, 1, prop, [1, 2, 0, 0], [1, 2, 1, 0]);
    expect(p.origins('s', [1, 2], now).get(1)).toEqual({ type: 'AUTOMATIC', algorithm: model, algorithms: [model, prop] });
    expect(p.origins('s', [1, 2], now).get(2)).toEqual({ type: 'AUTOMATIC', algorithm: model });
    // A steered tool makes it SEMIAUTOMATIC, not edited; the same tool twice is listed once.
    now = write(p, 1, sam, [...now], [1, 2, 1, 1]);
    now = write(p, 1, sam, [...now], [1, 2, 1, 1]);
    expect(p.origins('s', [1], now).get(1)).toEqual({ type: 'SEMIAUTOMATIC', algorithm: model, algorithms: [model, prop, sam] });
    expect(p.algorithmOf('s')).toBe(model);
  });

  it("into a model's segment a person had edited: SEMIAUTOMATIC and edited, the model kept (#149 review, H2)", () => {
    const p = new SegmentProvenance();
    p.recordWrite('s', model, new Uint8Array([1, 1, 0, 0]), [1]);
    // A person removed a voxel of the model's segment, then a model-free automatic tool wrote into it.
    p.markModified('s');
    const now = write(p, 1, prop, [1, 0, 0, 0], [1, 0, 1, 0]);
    expect(p.origins('s', [1], now).get(1)).toEqual({ type: 'SEMIAUTOMATIC', algorithm: model, algorithms: [model, prop], edited: true });
  });

  it("a person's change after the tool marks it edited, and it stays so after the tool writes again", () => {
    const p = new SegmentProvenance();
    let now = write(p, 1, sam, [0, 0, 2, 0], [1, 1, 2, 0]);
    p.markModified('s');
    // Another segment changing is not an edit of segment 1.
    expect(p.origins('s', [1], new Uint8Array([1, 1, 2, 2])).get(1)).toEqual({ type: 'SEMIAUTOMATIC', algorithm: sam });
    now = new Uint8Array([1, 0, 2, 0]);
    expect(p.origins('s', [1], now).get(1)).toEqual({ type: 'SEMIAUTOMATIC', algorithm: sam, edited: true });
    // Unreadable labels count as edited.
    expect(p.origins('s', [1]).get(1)).toEqual({ type: 'SEMIAUTOMATIC', algorithm: sam, edited: true });
    // The tool writes again: the person's voxel is still not the tool's.
    now = write(p, 1, sam, [...now], [1, 0, 2, 1]);
    expect(p.origins('s', [1], now).get(1)).toEqual({ type: 'SEMIAUTOMATIC', algorithm: sam, edited: true });
    // A person's change undone exactly reads as untouched again.
    const q = new SegmentProvenance();
    const kept = write(q, 1, sam, [0, 0, 0, 0], [1, 1, 0, 0]);
    q.markModified('s');
    expect(q.origins('s', [1], new Uint8Array([1, 1, 1, 0])).get(1)!.edited).toBe(true);
    expect(q.origins('s', [1], kept).get(1)).toEqual({ type: 'SEMIAUTOMATIC', algorithm: sam });
  });

  it("a model's segment the tool wrote over gains the tool; a hand-drawn one it wrote over stays unrecorded", () => {
    const p = new SegmentProvenance();
    p.recordWrite('s', model, new Uint8Array([2, 2, 0, 0, 0]), [1, 2]);
    // Voxel 4 is a person's segment 3; a replace of segment 1 takes voxel 1 from 2 and voxel 4 from 3.
    const now = write(p, 1, prop, [2, 2, 0, 0, 3], [2, 1, 1, 0, 1]);
    const o = p.origins('s', [1, 2, 3], now);
    expect(o.get(1)).toEqual({ type: 'AUTOMATIC', algorithm: prop });
    expect(o.get(2)).toEqual({ type: 'AUTOMATIC', algorithm: model, algorithms: [model, prop] });
    expect(o.get(3)).toEqual({ type: 'MANUAL' });
  });

  it('a model segment written empty and drawn in by hand, then a tool: SEMIAUTOMATIC, edited, the tool only', () => {
    const p = new SegmentProvenance();
    p.recordWrite('s', model, new Uint8Array([0, 0, 0]), [1]);
    p.markModified('s');
    expect(p.origins('s', [1], new Uint8Array([1, 0, 0])).get(1)).toEqual({ type: 'MANUAL' });
    const now = write(p, 1, prop, [1, 0, 0], [1, 1, 0]);
    expect(p.origins('s', [1], now).get(1)).toEqual({ type: 'SEMIAUTOMATIC', algorithm: prop, edited: true });
  });

  it("follows the write being undone and made again without counting it as a person's edit", () => {
    const p = new SegmentProvenance();
    const before = [0, 2, 2, 0];
    const after = [1, 1, 2, 0];
    const log = changes(before, after);
    p.recordToolWrite('s', 1, sam, log);
    p.markModified('s');
    p.applyChanges('s', log, true);
    expect(p.origins('s', [1], new Uint8Array(before)).get(1)).toEqual({ type: 'SEMIAUTOMATIC', algorithm: sam });
    p.applyChanges('s', log, false);
    expect(p.origins('s', [1], new Uint8Array(after)).get(1)).toEqual({ type: 'SEMIAUTOMATIC', algorithm: sam });
    // Undone by the history but the labels kept the write: that is somebody else's change.
    p.applyChanges('s', log, true);
    expect(p.origins('s', [1], new Uint8Array(after)).get(1)!.edited).toBe(true);
  });

  it('is kept by a later whole-volume write only until it replaces the record, and forgotten with the segmentation', () => {
    const p = new SegmentProvenance();
    p.recordToolWrite('s', 1, sam, changes([0, 0], [1, 0]));
    expect(p.algorithmOf('s')).toBeUndefined();
    p.recordWrite('s', model, new Uint8Array([1, 1]), [1]);
    expect(p.origins('s', [1]).get(1)).toEqual({ type: 'AUTOMATIC', algorithm: model });
    p.recordToolWrite('s', 1, sam, changes([1, 1], [1, 1]));
    p.forget('s');
    expect(p.origins('s', [1]).size).toBe(0);
  });
});

describe('DICOM-SEG segment origins', () => {
  it('writes type, name and the algorithm identification macro', () => {
    const ds: Record<string, unknown> = {
      SegmentSequence: [
        { SegmentNumber: '1', SegmentAlgorithmType: 'MANUAL', SegmentAlgorithmName: 'OHIF Brush' },
        { SegmentNumber: 2, SegmentAlgorithmType: 'AUTOMATIC', SegmentAlgorithmName: 'Net 1.0' },
        { SegmentNumber: 3, SegmentAlgorithmType: 'MANUAL' },
      ],
    };
    const fused = { name: 'Consensus (STAPLE)', version: '0.15.0', family: ALGORITHM_FAMILY.manualProcessing };
    applySegmentOrigins(
      ds,
      new Map([
        [1, { type: 'SEMIAUTOMATIC' as const, algorithm: fused }],
        [2, { type: 'MANUAL' as const }],
      ])
    );
    const [a, b, c] = ds.SegmentSequence as Array<Record<string, unknown>>;
    expect(a).toMatchObject({
      SegmentAlgorithmType: 'SEMIAUTOMATIC',
      SegmentAlgorithmName: 'Consensus (STAPLE) 0.15.0',
      SegmentationAlgorithmIdentificationSequence: [
        {
          AlgorithmFamilyCodeSequence: [{ CodeValue: '123109', CodingSchemeDesignator: 'DCM', CodeMeaning: 'Manual Processing' }],
          AlgorithmName: 'Consensus (STAPLE)',
          AlgorithmVersion: '0.15.0',
        },
      ],
    });
    expect(b).toEqual({ SegmentNumber: 2, SegmentAlgorithmType: 'MANUAL' });
    expect(c).toEqual({ SegmentNumber: 3, SegmentAlgorithmType: 'MANUAL' });
  });

  it('names a model and the tool that wrote into its segment after it, model first', () => {
    const ds: Record<string, unknown> = { SegmentSequence: [{ SegmentNumber: 1, SegmentAlgorithmType: 'AUTOMATIC' }] };
    const net = { name: 'Net', version: '1.0' };
    const prop = { name: 'Propagate', version: '2', type: 'SEMIAUTOMATIC' as const, family: ALGORITHM_FAMILY.manualProcessing };
    applySegmentOrigins(ds, new Map([[1, { type: 'SEMIAUTOMATIC' as const, algorithm: net, algorithms: [net, prop], edited: true }]]));
    const [item] = ds.SegmentSequence as Array<Record<string, unknown>>;
    expect(item).toEqual({
      SegmentNumber: 1,
      SegmentAlgorithmType: 'SEMIAUTOMATIC',
      SegmentAlgorithmName: 'Net 1.0, then Propagate 2',
      SegmentationAlgorithmIdentificationSequence: [
        { AlgorithmFamilyCodeSequence: [ALGORITHM_FAMILY.artificialIntelligence], AlgorithmName: 'Net', AlgorithmVersion: '1.0' },
        { AlgorithmFamilyCodeSequence: [ALGORITHM_FAMILY.manualProcessing], AlgorithmName: 'Propagate', AlgorithmVersion: '2' },
      ],
    });
  });
});
