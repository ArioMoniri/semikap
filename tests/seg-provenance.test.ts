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

describe('a tool write into one segment', () => {
  const model = { name: 'Net', version: '1.0' };
  const sam = { name: 'SAM', version: '2.1.0', type: 'SEMIAUTOMATIC' as const };

  it('is SEMIAUTOMATIC with the tool as its algorithm, and says nothing about segments nobody recorded', () => {
    const p = new SegmentProvenance();
    // A segmentation drawn by hand: segment 2 was painted, then a tool filled segment 1.
    p.recordSegmentWrite('s', 1, sam, new Uint8Array([1, 1, 2, 0]));
    expect(p.needsLabels('s')).toBe(false);
    const o = p.origins('s', [1, 2]);
    expect(o.get(1)).toEqual({ type: 'SEMIAUTOMATIC', algorithm: sam });
    // Left as the viewer writes it (MANUAL for its brush).
    expect(o.has(2)).toBe(false);
  });

  it('is marked edited once a person changes that segment, not when another segment changes', () => {
    const p = new SegmentProvenance();
    p.recordSegmentWrite('s', 1, sam, new Uint8Array([1, 1, 2, 0]));
    p.markModified('s');
    expect(p.needsLabels('s')).toBe(true);
    expect(p.origins('s', [1], new Uint8Array([1, 1, 2, 2])).get(1)).toEqual({ type: 'SEMIAUTOMATIC', algorithm: sam });
    expect(p.origins('s', [1], new Uint8Array([1, 0, 2, 0])).get(1)).toEqual({ type: 'SEMIAUTOMATIC', algorithm: sam, edited: true });
    // Unreadable labels count as edited.
    expect(p.origins('s', [1]).get(1)).toEqual({ type: 'SEMIAUTOMATIC', algorithm: sam, edited: true });
    // The tool writes again: the record starts over from what is there now.
    p.recordSegmentWrite('s', 1, sam, new Uint8Array([1, 0, 2, 0]));
    expect(p.origins('s', [1], new Uint8Array([1, 0, 2, 0])).get(1)).toEqual({ type: 'SEMIAUTOMATIC', algorithm: sam });
  });

  it('keeps the model as the origin of the other segments of a model result', () => {
    const p = new SegmentProvenance();
    p.recordWrite('s', model, new Uint8Array([1, 2, 0, 0]), [1, 2]);
    p.recordSegmentWrite('s', 1, sam, new Uint8Array([1, 2, 1, 0]));
    p.recordSegmentWrite('s', 4, sam, new Uint8Array([1, 2, 1, 4]));
    p.markModified('s');
    const o = p.origins('s', [1, 2, 3, 4], new Uint8Array([1, 2, 1, 4]));
    expect(o.get(1)).toEqual({ type: 'SEMIAUTOMATIC', algorithm: sam });
    expect(o.get(2)).toEqual({ type: 'AUTOMATIC', algorithm: model });
    expect(o.get(3)).toEqual({ type: 'MANUAL' });
    expect(o.get(4)).toEqual({ type: 'SEMIAUTOMATIC', algorithm: sam });
    expect(p.algorithmOf('s')).toBe(model);
    // The model's own segment, edited by hand, reads as before.
    expect(p.origins('s', [2], new Uint8Array([1, 0, 1, 4])).get(2)).toEqual({ type: 'SEMIAUTOMATIC', algorithm: model });
  });

  it('is replaced by a later whole-volume write and forgotten with the segmentation', () => {
    const p = new SegmentProvenance();
    p.recordSegmentWrite('s', 1, sam, new Uint8Array([1, 0]));
    expect(p.algorithmOf('s')).toBeUndefined();
    p.recordWrite('s', model, new Uint8Array([1, 1]), [1]);
    expect(p.origins('s', [1]).get(1)).toEqual({ type: 'AUTOMATIC', algorithm: model });
    p.recordSegmentWrite('s', 1, sam, new Uint8Array([1, 1]));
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
});
