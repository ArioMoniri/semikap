/**
 * Consensus of two or more readers' segmentations on one grid.
 *
 *  - majority: a voxel takes a label when more than half of the readers
 *    gave it that label.
 *  - intersection: a voxel takes a label when every reader gave it that label.
 *  - union: a voxel is foreground when any reader marked it; it takes the
 *    label most readers gave it there (a tie goes to the lower value).
 *  - staple: Simultaneous Truth and Performance Level Estimation (Warfield,
 *    Zou and Wells 2004, IEEE Trans Med Imaging 23(7):903-921), the binary
 *    form run for each label against the rest. Expectation-maximisation
 *    estimates each reader's sensitivity p and specificity q and, for each
 *    voxel, the probability W that the label is truly there:
 *      E step  W = f·Π p^D (1−p)^(1−D) / (that + (1−f)·Π q^(1−D) (1−q)^D)
 *      M step  p = Σ W·D / Σ W,  q = Σ (1−W)(1−D) / Σ (1−W)
 *    with the prior f fixed at the readers' mean share of labelled voxels
 *    (as ITK's STAPLE filter does). A voxel takes the label with the highest
 *    W at or above the threshold (0.5 by default). Voxels with the same
 *    pattern of decisions share W, so each iteration runs over the patterns
 *    seen, not over the voxels.
 *
 * Pure.
 */

export type ConsensusMethod = 'majority' | 'intersection' | 'union' | 'staple';

export const CONSENSUS_METHODS: ReadonlyArray<{ id: ConsensusMethod; label: string }> = [
  { id: 'majority', label: 'Majority vote' },
  { id: 'staple', label: 'STAPLE' },
  { id: 'intersection', label: 'Intersection' },
  { id: 'union', label: 'Union' },
];

export interface ConsensusInput {
  reader: string;
  /** Label values on the shared grid; 0 is background. */
  mask: ArrayLike<number>;
}

export interface StapleOptions {
  /** Starting sensitivity and specificity of every reader. Default 0.99. */
  initial?: number;
  /** Stop when no estimate moves by more than this. Default 1e-7. */
  tolerance?: number;
  maxIterations?: number;
  /** Posterior a voxel needs to take the label. Default 0.5. */
  threshold?: number;
}

export interface StapleLabel {
  label: number;
  prior: number;
  iterations: number;
  converged: boolean;
  readers: Array<{ reader: string; sensitivity: number; specificity: number }>;
}

export interface ConsensusResult {
  method: ConsensusMethod;
  mask: Uint8Array<ArrayBuffer>;
  labels: number[];
  /** STAPLE only: per-label estimates. */
  staple?: StapleLabel[];
  /** STAPLE only: per label, the probability the label is at each voxel. */
  probability?: Map<number, Float32Array>;
  /** Labels a reader drew that the consensus does not keep anywhere. */
  dropped: Array<{ label: number; readersWhoDrew: number }>;
}

function checkInputs(inputs: readonly ConsensusInput[]): number {
  if (inputs.length < 2) throw new Error('A consensus needs at least two readers.');
  const size = inputs[0]!.mask.length;
  for (const r of inputs) if (r.mask.length !== size) throw new Error(`The mask of "${r.reader}" is not on the same grid as the others.`);
  return size;
}

function labelsOf(inputs: readonly ConsensusInput[]): number[] {
  const set = new Set<number>();
  for (const r of inputs) for (let i = 0; i < r.mask.length; i++) if (r.mask[i] !== 0) set.add(r.mask[i]!);
  return [...set].sort((a, b) => a - b);
}

/** Majority, intersection or union, voxel by voxel. */
function vote(inputs: readonly ConsensusInput[], method: 'majority' | 'intersection' | 'union', size: number): Uint8Array<ArrayBuffer> {
  const R = inputs.length;
  const out = new Uint8Array(size);
  const votes = new Map<number, number>();
  for (let i = 0; i < size; i++) {
    votes.clear();
    for (const r of inputs) {
      const v = r.mask[i]!;
      if (v !== 0) votes.set(v, (votes.get(v) ?? 0) + 1);
    }
    if (votes.size === 0) continue;
    let best = 0;
    let bestVotes = 0;
    for (const [v, n] of votes) {
      if (n > bestVotes || (n === bestVotes && v < best)) {
        best = v;
        bestVotes = n;
      }
    }
    const keep = method === 'union' ? true : method === 'intersection' ? bestVotes === R : bestVotes * 2 > R;
    if (keep) out[i] = best;
  }
  return out;
}

/** Binary STAPLE for one label (decisions D = reader's mask equals `label`). */
function stapleLabel(inputs: readonly ConsensusInput[], label: number, size: number, opts: StapleOptions): { est: StapleLabel; w: Float32Array } {
  const R = inputs.length;
  if (R > 24) throw new Error('STAPLE here supports up to 24 readers.');
  // Pattern of decisions per voxel, and how many voxels show each pattern.
  const pattern = new Uint32Array(size);
  const count = new Map<number, number>();
  let labelled = 0;
  for (let i = 0; i < size; i++) {
    let p = 0;
    for (let j = 0; j < R; j++) {
      if (inputs[j]!.mask[i] === label) {
        p |= 1 << j;
        labelled++;
      }
    }
    pattern[i] = p;
    count.set(p, (count.get(p) ?? 0) + 1);
  }
  const pats = [...count.keys()];
  const n = pats.map((p) => count.get(p)!);
  const f = labelled / (size * R);
  const sens = new Array<number>(R).fill(opts.initial ?? 0.99);
  const spec = new Array<number>(R).fill(opts.initial ?? 0.99);
  const tol = opts.tolerance ?? 1e-7;
  const maxIt = opts.maxIterations ?? 500;
  const W = new Float64Array(pats.length);
  let iterations = 0;
  let converged = false;
  while (iterations < maxIt) {
    iterations++;
    // E step.
    for (let k = 0; k < pats.length; k++) {
      let a = f;
      let b = 1 - f;
      for (let j = 0; j < R; j++) {
        const d = (pats[k]! >> j) & 1;
        a *= d ? sens[j]! : 1 - sens[j]!;
        b *= d ? 1 - spec[j]! : spec[j]!;
      }
      W[k] = a + b > 0 ? a / (a + b) : 0.5;
    }
    // M step.
    let moved = 0;
    for (let j = 0; j < R; j++) {
      let sw = 0;
      let swd = 0;
      let s1w = 0;
      let s1w1d = 0;
      for (let k = 0; k < pats.length; k++) {
        const d = (pats[k]! >> j) & 1;
        const w = W[k]! * n[k]!;
        const w0 = (1 - W[k]!) * n[k]!;
        sw += w;
        s1w += w0;
        if (d) swd += w;
        else s1w1d += w0;
      }
      const p = sw > 0 ? swd / sw : sens[j]!;
      const q = s1w > 0 ? s1w1d / s1w : spec[j]!;
      moved = Math.max(moved, Math.abs(p - sens[j]!), Math.abs(q - spec[j]!));
      sens[j] = p;
      spec[j] = q;
    }
    if (moved < tol) {
      converged = true;
      break;
    }
  }
  // Posterior per voxel from the final estimates.
  const wByPattern = new Map<number, number>();
  for (let k = 0; k < pats.length; k++) {
    let a = f;
    let b = 1 - f;
    for (let j = 0; j < R; j++) {
      const d = (pats[k]! >> j) & 1;
      a *= d ? sens[j]! : 1 - sens[j]!;
      b *= d ? 1 - spec[j]! : spec[j]!;
    }
    wByPattern.set(pats[k]!, a + b > 0 ? a / (a + b) : 0.5);
  }
  const w = new Float32Array(size);
  for (let i = 0; i < size; i++) w[i] = wByPattern.get(pattern[i]!)!;
  return {
    est: {
      label,
      prior: f,
      iterations,
      converged,
      readers: inputs.map((r, j) => ({ reader: r.reader, sensitivity: sens[j]!, specificity: spec[j]! })),
    },
    w,
  };
}

/** Build a consensus mask from two or more readers' masks on one grid. */
export function buildConsensus(
  inputs: readonly ConsensusInput[],
  method: ConsensusMethod,
  opts: { labels?: readonly number[]; staple?: StapleOptions } = {}
): ConsensusResult {
  const size = checkInputs(inputs);
  const labels = opts.labels ? [...opts.labels].filter((l) => l !== 0).sort((a, b) => a - b) : labelsOf(inputs);
  let mask: Uint8Array<ArrayBuffer>;
  let staple: StapleLabel[] | undefined;
  let probability: Map<number, Float32Array> | undefined;
  if (method === 'staple') {
    staple = [];
    probability = new Map();
    for (const l of labels) {
      const { est, w } = stapleLabel(inputs, l, size, opts.staple ?? {});
      staple.push(est);
      probability.set(l, w);
    }
    const threshold = opts.staple?.threshold ?? 0.5;
    mask = new Uint8Array(size);
    for (let i = 0; i < size; i++) {
      let best = 0;
      let bestW = -1;
      for (const l of labels) {
        const w = probability.get(l)![i]!;
        // Highest posterior at or above the threshold; a tie keeps the lower label.
        if (w >= threshold && w > bestW) {
          best = l;
          bestW = w;
        }
      }
      mask[i] = best;
    }
  } else {
    mask = vote(opts.labels ? inputs.map((r) => ({ reader: r.reader, mask: Array.from(r.mask, (v) => (labels.includes(v) ? v : 0)) })) : inputs, method, size);
  }
  const kept = new Set<number>();
  for (let i = 0; i < size; i++) if (mask[i] !== 0) kept.add(mask[i]!);
  const dropped = labels
    .filter((l) => !kept.has(l))
    .map((l) => ({ label: l, readersWhoDrew: inputs.filter((r) => Array.prototype.some.call(r.mask, (v: number) => v === l)).length }))
    .filter((d) => d.readersWhoDrew > 0);
  return { method, mask, labels, ...(staple ? { staple } : {}), ...(probability ? { probability } : {}), dropped };
}
