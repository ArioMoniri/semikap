/**
 * The STAPLE consensus as first written (one Float32 probability volume per
 * label, a pattern volume per label), kept frozen so tests can check that the
 * memory-lean version in src/lib/consensus/fusion.ts gives the same masks and
 * estimates. Not used by the app.
 */
import type { ConsensusInput, StapleLabel, StapleOptions } from '../../src/lib/consensus/fusion';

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

/** The first version's STAPLE consensus: estimates, mask and probabilities. */
export function stapleV1(
  inputs: readonly ConsensusInput[],
  labels: readonly number[],
  opts: StapleOptions = {}
): { staple: StapleLabel[]; mask: Uint8Array; probability: Map<number, Float32Array> } {
  const size = inputs[0]!.mask.length;
  const staple: StapleLabel[] = [];
  const probability = new Map<number, Float32Array>();
  for (const l of labels) {
    const { est, w } = stapleLabel(inputs, l, size, opts);
    staple.push(est);
    probability.set(l, w);
  }
  const threshold = opts.threshold ?? 0.5;
  const mask = new Uint8Array(size);
  for (let i = 0; i < size; i++) {
    let best = 0;
    let bestW = -1;
    for (const l of labels) {
      const w = probability.get(l)![i]!;
      if (w >= threshold && w > bestW) {
        best = l;
        bestW = w;
      }
    }
    mask[i] = best;
  }
  return { staple, mask, probability };
}
