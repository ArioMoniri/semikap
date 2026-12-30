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
  /** Set unless the segment is MANUAL: the first algorithm that wrote into it (a model before a tool). */
  algorithm?: SegmentAlgorithm;
  /**
   * Every algorithm that wrote into the segment, in the order they first did
   * (a model, then a tool): only when there is more than one.
   */
  algorithms?: SegmentAlgorithm[];
  /**
   * True when the segment holds voxels a person drew or changed as well as
   * a tool's: it held hand-drawn voxels before a tool wrote into it, or a
   * person changed it afterwards. Such a segment reads SEMIAUTOMATIC and
   * stays so. Only set for segments a tool wrote into
   * ({@link SegmentProvenance.recordToolWrite}); for a whole model result,
   * an edited segment reads SEMIAUTOMATIC instead of AUTOMATIC.
   */
  edited?: boolean;
}

/**
 * A segment's voxels, summed up so that one voxel can be added or taken out
 * without reading the rest: the voxel count and two independent 32-bit sums
 * of a hash of each voxel's offset. Equal fingerprints mean the same voxels
 * (a collision needs both sums and the count to match).
 */
interface Fingerprint {
  n: number;
  a: number;
  b: number;
}

/** murmur3's finaliser, twice with different seeds: two independent hashes of a voxel offset. */
function hashA(i: number): number {
  let h = Math.imul(i ^ 0x9e3779b9, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}
function hashB(i: number): number {
  let h = Math.imul((i + 0x7f4a7c15) | 0, 0x2c1b3c6d);
  h ^= h >>> 12;
  h = Math.imul(h, 0x297a2d39);
  return (h ^ (h >>> 15)) >>> 0;
}
const addVoxel = (f: Fingerprint, i: number) => {
  f.n++;
  f.a = (f.a + hashA(i)) >>> 0;
  f.b = (f.b + hashB(i)) >>> 0;
};
const removeVoxel = (f: Fingerprint, i: number) => {
  f.n--;
  f.a = (f.a - hashA(i)) >>> 0;
  f.b = (f.b - hashB(i)) >>> 0;
};
const fingerprintText = (f: Fingerprint) => `${f.n}:${f.a.toString(16)}:${f.b.toString(16)}`;
function parseFingerprint(s: string | undefined): Fingerprint {
  const [n, a, b] = (s ?? '0:0:0').split(':');
  return { n: Number(n), a: parseInt(a ?? '0', 16) >>> 0, b: parseInt(b ?? '0', 16) >>> 0 };
}

/**
 * One fingerprint per label value present in `indices` (see Fingerprint):
 * "count:sumA:sumB". An empty segment is "0:0:0".
 */
export function segmentFingerprints(labels: ArrayLike<number>, indices: Iterable<number>): Map<number, string> {
  const want = new Map<number, Fingerprint>();
  for (const v of indices) want.set(v, { n: 0, a: 0, b: 0 });
  for (let i = 0; i < labels.length; i++) {
    const v = labels[i]!;
    if (v === 0) continue;
    const f = want.get(v);
    if (f) addVoxel(f, i);
  }
  const out = new Map<number, string>();
  for (const [v, f] of want) out.set(v, fingerprintText(f));
  return out;
}

/** Changed voxels as {@link VoxelChangeLog} in planes.ts keeps them. */
export interface VoxelChanges {
  readonly length: number;
  readonly offsets: ArrayLike<number>;
  readonly before: ArrayLike<number>;
  readonly after: ArrayLike<number>;
}

/** A segment a tool wrote into (or changed while writing another). */
interface ToolSegment {
  /** Algorithms that wrote into it, first one first. */
  contributors: SegmentAlgorithm[];
  /**
   * What the segment's fingerprint would be had only the recorded writers
   * changed it: the model's output (or empty), plus and minus every voxel a
   * recorded tool write changed. A person's voxels, before or after, make
   * the real one differ.
   */
  expected: Fingerprint;
  /** A person's voxels are known to be in it (it was kept that way, #152): it reads edited whatever the labels. */
  edited?: true;
}

interface Tracked {
  /** What wrote the whole label volume; undefined when only single segments were written into. */
  algorithm?: SegmentAlgorithm;
  /** Fingerprints of the segments as the algorithm wrote them. */
  written: Map<number, string>;
  /** OHIF reported a data change since the write. */
  touched: boolean;
  /** Segments a tool wrote into (see ToolSegment). */
  bySegment: Map<number, ToolSegment>;
}

const sameAlgorithm = (x: SegmentAlgorithm, y: SegmentAlgorithm) => x.name === y.name && x.version === y.version && (x.type ?? 'AUTOMATIC') === (y.type ?? 'AUTOMATIC');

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
   * Record that a tool wrote into segment `segmentIndex` of `segmentationId`
   * (slice masks kept into a label): `changes` are the voxels the write
   * changed, with their labels before and after. Costs one step per changed
   * voxel; nothing else is read.
   *
   * What was known about the segment is kept, never replaced: a model's
   * segment keeps the model as its first algorithm and gains the tool; a
   * segment that held a person's voxels, or that a person edits later, reads
   * SEMIAUTOMATIC with `edited` and stays so. A tracked segment whose voxels
   * the write overwrote (another label under a `replace`) gains the tool as
   * well. Segments nobody recorded stay unrecorded.
   */
  recordToolWrite(segmentationId: string, segmentIndex: number, algorithm: SegmentAlgorithm, changes: VoxelChanges): void {
    let t = this.tracked.get(segmentationId);
    if (!t) {
      t = { written: new Map(), touched: false, bySegment: new Map() };
      this.tracked.set(segmentationId, t);
    }
    const tracked = t;
    const recordOf = (idx: number, create: boolean): ToolSegment | undefined => {
      let r = tracked.bySegment.get(idx);
      if (r || !create) return r;
      const model = tracked.written.get(idx);
      // Expected from here: what the model wrote, or nothing. Hand voxels already there make the real segment differ.
      r = { contributors: tracked.algorithm && model && !model.startsWith('0:') ? [tracked.algorithm] : [], expected: parseFingerprint(model) };
      tracked.bySegment.set(idx, r);
      return r;
    };
    const join = (r: ToolSegment) => {
      if (!r.contributors.some((c) => sameAlgorithm(c, algorithm))) r.contributors.push(algorithm);
    };
    join(recordOf(segmentIndex, true)!);
    // Other segments the write took voxels from: tracked ones now hold a tool's work too.
    const others = new Set<number>();
    for (let s = 0; s < changes.length; s++) {
      const was = changes.before[s]!;
      if (was !== 0 && was !== segmentIndex) others.add(was);
    }
    for (const idx of others) {
      const r = recordOf(idx, tracked.written.has(idx));
      if (r) join(r);
    }
    this.applyChanges(segmentationId, changes, false);
  }

  /**
   * Record segments put back as they were kept on the device (Restore your
   * work, #152): `origins` as {@link origins} gave them when the masks were
   * kept, `labels` the restored label volume. Each segment an algorithm
   * wrote keeps its algorithms and reads as it did (AUTOMATIC while nobody
   * changes it); a person's change after the restore makes it SEMIAUTOMATIC
   * with `edited`; one already edited stays so. MANUAL segments, and
   * segments with no recorded origin, stay unrecorded (the viewer's MANUAL).
   * Replaces whatever was recorded for the segmentation.
   */
  recordRestored(segmentationId: string, origins: ReadonlyMap<number, SegmentOrigin>, labels: ArrayLike<number>): void {
    const kept = [...origins].filter(([, o]) => o.type !== 'MANUAL' && !!o.algorithm);
    this.tracked.delete(segmentationId);
    if (kept.length === 0) return;
    const now = segmentFingerprints(labels, kept.map(([idx]) => idx));
    const bySegment = new Map<number, ToolSegment>();
    for (const [idx, o] of kept) {
      const contributors = (o.algorithms?.length ? o.algorithms : [o.algorithm!]).map((a) => ({ ...a }));
      const automatic = contributors.every((c) => (c.type ?? 'AUTOMATIC') === 'AUTOMATIC');
      // A model's segment that read SEMIAUTOMATIC had been edited, flagged or not.
      const edited = o.edited === true || (o.type === 'SEMIAUTOMATIC' && automatic);
      bySegment.set(idx, { contributors, expected: parseFingerprint(now.get(idx)), ...(edited ? { edited: true as const } : {}) });
    }
    this.tracked.set(segmentationId, { written: new Map(), touched: false, bySegment });
  }

  /**
   * Follow a recorded write being taken back (`undo`) or made again: the
   * expected fingerprints move with the voxels, so neither reads as a
   * person's edit. Writers stay recorded.
   */
  applyChanges(segmentationId: string, changes: VoxelChanges, undo: boolean): void {
    const t = this.tracked.get(segmentationId);
    if (!t?.bySegment.size) return;
    const n = changes.length;
    for (let s = 0; s < n; s++) {
      const j = undo ? n - 1 - s : s;
      const o = changes.offsets[j]!;
      const from = undo ? changes.after[j]! : changes.before[j]!;
      const to = undo ? changes.before[j]! : changes.after[j]!;
      const rFrom = from ? t.bySegment.get(from) : undefined;
      const rTo = to ? t.bySegment.get(to) : undefined;
      if (rFrom) removeVoxel(rFrom.expected, o);
      if (rTo) addVoxel(rTo.expected, o);
    }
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

  /**
   * True when the current labels must be read to tell edited segments from
   * untouched ones: OHIF reported a change, or a tool wrote into a segment
   * (whether it held a person's voxels before is told from the labels).
   */
  needsLabels(segmentationId: string): boolean {
    const t = this.tracked.get(segmentationId);
    return !!t && (t.touched || t.bySegment.size > 0);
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
    // A segment a tool wrote into is told from the labels even when OHIF reported nothing.
    const fresh = t.bySegment.size && now === null && current ? segmentFingerprints(current, segmentIndices) : null;
    for (const idx of segmentIndices) {
      const own = t.bySegment.get(idx);
      if (own) {
        // Voxels nobody recorded (a person's, before or after the tool) make the segment differ from what was expected.
        const real = now === 'unknown' ? undefined : (now ?? fresh)?.get(idx);
        const edited = own.edited === true || real === undefined || real !== fingerprintText(own.expected);
        const automatic = own.contributors.every((c) => (c.type ?? 'AUTOMATIC') === 'AUTOMATIC');
        const [first] = own.contributors;
        out.set(idx, {
          type: edited || !automatic ? 'SEMIAUTOMATIC' : 'AUTOMATIC',
          ...(first ? { algorithm: first } : {}),
          ...(own.contributors.length > 1 ? { algorithms: [...own.contributors] } : {}),
          ...(edited ? { edited: true } : {}),
        });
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
    // A model's segment a tool then wrote into names both, model first: "<model> <version>, then <tool> <version>".
    const all = origin.algorithms?.length ? origin.algorithms : [origin.algorithm];
    // Both are Type 1 in DICOM: whitespace-only becomes "unknown".
    const named = all.map((a) => ({ family: a.family, name: a.name.trim() || 'unknown', version: a.version.trim() || 'unknown' }));
    // The name OHIF shows for the series keeps the version ("<model> <version>").
    item.SegmentAlgorithmName = lo(named.map((a) => `${a.name} ${a.version}`).join(', then '));
    // The sequence may hold more than one item: one per algorithm, in the order they wrote.
    item.SegmentationAlgorithmIdentificationSequence = named.map((a) => ({
      AlgorithmFamilyCodeSequence: [{ ...(a.family ?? ALGORITHM_FAMILY.artificialIntelligence) }],
      AlgorithmName: lo(a.name),
      AlgorithmVersion: lo(a.version),
    }));
  }
}
