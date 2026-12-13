/**
 * Where each segment of a viewer segmentation came from, for the DICOM-SEG
 * Segment Algorithm Type (0062,0008):
 *
 *  - AUTOMATIC: model output nobody has changed;
 *  - SEMIAUTOMATIC: model output a person edited, or output of an
 *    interactive tool (SAM prompts, consensus of readers);
 *  - MANUAL: drawn by hand (a segment the model did not write).
 *
 * The bridge records the label volume it wrote for a model, as one
 * fingerprint per segment, and marks the segmentation as possibly edited
 * whenever OHIF reports a data change. At export the current labels are
 * fingerprinted again: a segment whose voxels differ was edited. An edit
 * that is undone exactly reads as untouched, which is the truth.
 *
 * Pure: no OHIF or DOM access.
 */

export type SegmentAlgorithmType = 'AUTOMATIC' | 'SEMIAUTOMATIC' | 'MANUAL';

/** The algorithm behind a segmentation the bridge wrote. */
export interface SegmentAlgorithm {
  /** e.g. the model's name. */
  name: string;
  /** e.g. the model's version; DICOM requires one (Algorithm Version, Type 1). */
  version: string;
  /**
   * What the output is before anyone edits it: AUTOMATIC for a model run on
   * its own (the default), SEMIAUTOMATIC for a tool a person steered.
   */
  type?: 'AUTOMATIC' | 'SEMIAUTOMATIC';
  /** Algorithm Family (CID 7162); defaults to Artificial Intelligence. */
  family?: CodeItem;
}

export interface SegmentOrigin {
  type: SegmentAlgorithmType;
  /** Set unless the segment is MANUAL. */
  algorithm?: SegmentAlgorithm;
  /**
   * True when a person changed the segment after a tool last wrote into it.
   * Only set for segments recorded with {@link SegmentProvenance.recordSegmentWrite};
   * for a whole model result, an edited segment reads SEMIAUTOMATIC instead of AUTOMATIC.
   */
  edited?: boolean;
}

/**
 * One fingerprint per label value present in `indices`: the voxel count and
 * two independent 32-bit hashes of the voxel positions. Equal fingerprints
 * mean the same voxels (a collision needs both hashes and the count to match).
 */
export function segmentFingerprints(labels: ArrayLike<number>, indices: Iterable<number>): Map<number, string> {
  const want = new Set(indices);
  const n = new Map<number, number>();
  const h1 = new Map<number, number>();
  const h2 = new Map<number, number>();
  for (const v of want) {
    n.set(v, 0);
    h1.set(v, 0x811c9dc5);
    h2.set(v, 0x9747b28c);
  }
  for (let i = 0; i < labels.length; i++) {
    const v = labels[i]!;
    if (v === 0 || !want.has(v)) continue;
    n.set(v, n.get(v)! + 1);
    // FNV-1a over the index bytes, and a multiply-xorshift mix.
    let a = h1.get(v)!;
    a = Math.imul(a ^ (i & 0xff), 0x01000193);
    a = Math.imul(a ^ ((i >>> 8) & 0xff), 0x01000193);
    a = Math.imul(a ^ ((i >>> 16) & 0xff), 0x01000193);
    a = Math.imul(a ^ (i >>> 24), 0x01000193);
    h1.set(v, a);
    let b = h2.get(v)! ^ Math.imul(i, 0x5bd1e995);
    b = Math.imul(b ^ (b >>> 15), 0x2c1b3c6d);
    b ^= b >>> 12;
    h2.set(v, b);
  }
  const out = new Map<number, string>();
  for (const v of want) out.set(v, `${n.get(v)}:${(h1.get(v)! >>> 0).toString(16)}:${(h2.get(v)! >>> 0).toString(16)}`);
  return out;
}

interface Tracked {
  /** What wrote the whole label volume; undefined when only single segments were written into. */
  algorithm?: SegmentAlgorithm;
  /** Fingerprints of the segments as the algorithm wrote them. */
  written: Map<number, string>;
  /** OHIF reported a data change since the write. */
  touched: boolean;
  /** Segments a tool wrote into one by one: the tool, and the segment's fingerprint after its last write. */
  bySegment: Map<number, { algorithm: SegmentAlgorithm; written: string }>;
}

/** Per-segmentation record of what an algorithm wrote and whether it may have changed since. */
export class SegmentProvenance {
  private tracked = new Map<string, Tracked>();

  /** Record the label volume an algorithm wrote into `segmentationId`. */
  recordWrite(segmentationId: string, algorithm: SegmentAlgorithm, labels: ArrayLike<number>, segmentIndices: readonly number[]): void {
    this.tracked.set(segmentationId, {
      algorithm,
      written: segmentFingerprints(labels, segmentIndices),
      touched: false,
      bySegment: new Map(),
    });
  }

  /**
   * Record that a tool wrote into one segment of `segmentationId` (a slice
   * mask kept into a label). `labels` is the label volume after the write.
   * The other segments keep what is known about them: a model's stay the
   * model's, and segments nobody recorded stay unrecorded.
   */
  recordSegmentWrite(segmentationId: string, segmentIndex: number, algorithm: SegmentAlgorithm, labels: ArrayLike<number>): void {
    let t = this.tracked.get(segmentationId);
    if (!t) {
      t = { written: new Map(), touched: false, bySegment: new Map() };
      this.tracked.set(segmentationId, t);
    }
    t.bySegment.set(segmentIndex, { algorithm, written: segmentFingerprints(labels, [segmentIndex]).get(segmentIndex)! });
  }

  /** OHIF reported changed data; without an id, every tracked segmentation may have changed. */
  markModified(segmentationId?: string): void {
    if (segmentationId === undefined) {
      for (const t of this.tracked.values()) t.touched = true;
      return;
    }
    const t = this.tracked.get(segmentationId);
    if (t) t.touched = true;
  }

  forget(segmentationId: string): void {
    this.tracked.delete(segmentationId);
  }

  algorithmOf(segmentationId: string): SegmentAlgorithm | undefined {
    return this.tracked.get(segmentationId)?.algorithm;
  }

  /** True when the current labels must be read to tell edited segments from untouched ones. */
  needsLabels(segmentationId: string): boolean {
    return this.tracked.get(segmentationId)?.touched ?? false;
  }

  /**
   * Origin of every segment in `segmentIndices`. `current` is the label
   * volume as it is now; it is needed only when {@link needsLabels} is true.
   * Without it, a touched segmentation's segments count as edited.
   * Segmentations the bridge did not write give an empty map (OHIF's own
   * values stand: MANUAL for its brush); so do the segments nobody recorded
   * of a segmentation a tool only wrote single segments into.
   */
  origins(segmentationId: string, segmentIndices: readonly number[], current?: ArrayLike<number>): Map<number, SegmentOrigin> {
    const out = new Map<number, SegmentOrigin>();
    const t = this.tracked.get(segmentationId);
    if (!t) return out;
    const whole = t.algorithm;
    const base = whole?.type ?? 'AUTOMATIC';
    // null: untouched since the write; 'unknown': touched, but the labels could not be read.
    const now = !t.touched ? null : current ? segmentFingerprints(current, segmentIndices) : 'unknown';
    for (const idx of segmentIndices) {
      const own = t.bySegment.get(idx);
      if (own) {
        // A tool wrote into this segment after (or without) a whole-volume write.
        const edited = now === 'unknown' ? true : now ? now.get(idx) !== own.written : false;
        const type = edited ? 'SEMIAUTOMATIC' : (own.algorithm.type ?? 'AUTOMATIC');
        out.set(idx, { type, algorithm: own.algorithm, ...(edited ? { edited: true } : {}) });
        continue;
      }
      // Only single segments were recorded: the rest is left as the viewer writes it.
      if (!whole) continue;
      const before = t.written.get(idx);
      // A segment the algorithm never wrote (or wrote empty) was added by hand.
      if (before === undefined || before.startsWith('0:')) {
        const after = now === 'unknown' ? undefined : now?.get(idx);
        if (before !== undefined && now !== 'unknown' && (!after || after === before)) {
          out.set(idx, { type: base, algorithm: whole });
        } else {
          out.set(idx, { type: 'MANUAL' });
        }
        continue;
      }
      const edited = now === 'unknown' ? true : now ? now.get(idx) !== before : false;
      out.set(idx, { type: edited ? 'SEMIAUTOMATIC' : base, algorithm: whole });
    }
    return out;
  }
}

/* ---------------------------- DICOM-SEG dataset --------------------------- */

/** A coded concept as DICOM writes it in a code sequence item. */
/** A code sequence item: CodeValue (SH, up to 16 characters) or, for longer codes, LongCodeValue (0008,0119). */
export type CodeItem = ({ CodeValue: string } | { LongCodeValue: string }) & {
  CodingSchemeDesignator: string;
  CodeMeaning: string;
};

/**
 * CID 7162 (Surface Processing Algorithm Family), DICOM PS3.16. Both codes
 * were checked against the code dictionary of pydicom 3.0.2.
 */
export const ALGORITHM_FAMILY = {
  artificialIntelligence: { CodeValue: '123110', CodingSchemeDesignator: 'DCM', CodeMeaning: 'Artificial Intelligence' },
  manualProcessing: { CodeValue: '123109', CodingSchemeDesignator: 'DCM', CodeMeaning: 'Manual Processing' },
} as const satisfies Record<string, CodeItem>;

/** LO values (SegmentAlgorithmName, AlgorithmName, AlgorithmVersion) hold at most 64 characters. */
export const lo = (v: string) => v.trim().slice(0, 64);

/** Items of a (naturalized) sequence attribute, whether dcmjs gave an array or one object. */
export function sequenceItems(seq: unknown): Record<string, unknown>[] {
  return (Array.isArray(seq) ? seq : seq && typeof seq === 'object' ? [seq] : []) as Record<string, unknown>[];
}

/** SegmentNumber of a SegmentSequence item (OHIF writes it as a string). */
function segmentNumberOf(item: Record<string, unknown>): number {
  const v = Array.isArray(item.SegmentNumber) ? item.SegmentNumber[0] : item.SegmentNumber;
  return Number(v);
}

/**
 * Write each segment's origin into a naturalized DICOM-SEG dataset:
 * Segment Algorithm Type, and for AUTOMATIC / SEMIAUTOMATIC segments the
 * Segment Algorithm Name (Type 1C) and the Segmentation Algorithm
 * Identification Sequence (family, name and version: the Algorithm
 * Identification Macro, PS3.3 Table 10-19). MANUAL segments lose any
 * algorithm the model left on them. Segments with no known origin are left
 * as OHIF wrote them.
 */
export function applySegmentOrigins(dataset: Record<string, unknown>, origins: ReadonlyMap<number, SegmentOrigin>): void {
  for (const item of sequenceItems(dataset.SegmentSequence)) {
    const origin = origins.get(segmentNumberOf(item));
    if (!origin) continue;
    item.SegmentAlgorithmType = origin.type;
    if (origin.type === 'MANUAL' || !origin.algorithm) {
      delete item.SegmentationAlgorithmIdentificationSequence;
      // OHIF's own name for hand-drawn segments is kept; a model's is not.
      if (typeof item.SegmentAlgorithmName === 'string' && item.SegmentAlgorithmName !== 'OHIF Brush') delete item.SegmentAlgorithmName;
      continue;
    }
    const { family } = origin.algorithm;
    // Both are Type 1 in DICOM: whitespace-only becomes "unknown".
    const name = origin.algorithm.name.trim() || 'unknown';
    const version = origin.algorithm.version.trim() || 'unknown';
    // The name OHIF shows for the series keeps the version ("<model> <version>").
    item.SegmentAlgorithmName = lo(`${name} ${version}`);
    item.SegmentationAlgorithmIdentificationSequence = [
      {
        AlgorithmFamilyCodeSequence: [{ ...(family ?? ALGORITHM_FAMILY.artificialIntelligence) }],
        AlgorithmName: lo(name),
        AlgorithmVersion: lo(version),
      },
    ];
  }
}
