/**
 * Representation-quality measures that need no labels. These are the tools for
 * comparing a model against another model, or against its own checkpoints and
 * quantisations, on the same inputs.
 *
 *  - RankMe (Garrido et al., ICML 2023): exp(−Σ p_k log p_k), p_k = σ_k / ‖σ‖₁ + ε,
 *    σ the singular values of the N × D embedding matrix. Effective rank.
 *  - Alignment (Wang & Isola 2020): E‖x̂ − ŷ‖² over positive pairs.
 *  - Uniformity: log E_{i<j} exp(−t ‖x̂_i − x̂_j‖²), t = 2.
 *  - Linear CKA (Kornblith et al. 2019): ‖Yᵀ X‖²_F / (‖Xᵀ X‖_F ‖Yᵀ Y‖_F) on centred
 *    columns. 1 means the two representations agree up to rotation and isotropic scale.
 *  - Paired cosine: per-item cos(z_a, z_b), for checkpoints of one model that share
 *    an embedding space.
 */

import {
  centerColumns,
  crossProduct,
  frobeniusSq,
  gramRows,
  l2NormalizeRows,
  singularValues,
  type Embeddings,
} from './linalg';
import { minOf } from '../../stats/extent';

export function rankMe(emb: Embeddings, eps = 1e-7): number {
  const s = singularValues(emb);
  const total = s.reduce((a, b) => a + b, 0);
  if (total === 0) return 0;
  let h = 0;
  for (const v of s) {
    const p = v / total + eps;
    h -= p * Math.log(p);
  }
  return Math.exp(h);
}

function samePairs(a: Embeddings, b: Embeddings): void {
  if (a.n !== b.n) {
    throw new Error(`Both embeddings must come from the same inputs (${a.n} vs ${b.n} items).`);
  }
}

export function alignment(x: Embeddings, y: Embeddings): number {
  samePairs(x, y);
  if (x.d !== y.d) throw new Error('Alignment needs embeddings of the same width.');
  const xn = l2NormalizeRows(x);
  const yn = l2NormalizeRows(y);
  let s = 0;
  for (let i = 0; i < x.n * x.d; i++) s += (xn.data[i]! - yn.data[i]!) ** 2;
  return s / x.n;
}

export function uniformity(x: Embeddings, t = 2): number {
  if (x.n < 2) throw new Error('Uniformity needs at least two items.');
  const xn = l2NormalizeRows(x);
  let s = 0;
  let pairs = 0;
  for (let i = 0; i < x.n; i++) {
    for (let j = i + 1; j < x.n; j++) {
      let d2 = 0;
      for (let k = 0; k < x.d; k++) d2 += (xn.data[i * x.d + k]! - xn.data[j * x.d + k]!) ** 2;
      s += Math.exp(-t * d2);
      pairs++;
    }
  }
  return Math.log(s / pairs);
}

/** Linear CKA between two models' embeddings of the same N inputs (widths may differ). */
export function linearCka(a: Embeddings, b: Embeddings): number {
  if (a.n !== b.n) {
    throw new Error(`Linear CKA needs embeddings of the same inputs (${a.n} vs ${b.n} items).`);
  }
  const x = centerColumns(a);
  const y = centerColumns(b);
  let num: number;
  let den: number;
  if (x.n < Math.max(x.d, y.d)) {
    // Gram form: tr(Kx Ky) / (‖Kx‖ ‖Ky‖), cheaper when N < D.
    const kx = gramRows(x);
    const ky = gramRows(y);
    num = 0;
    for (let i = 0; i < kx.length; i++) num += kx[i]! * ky[i]!;
    den = Math.sqrt(frobeniusSq(kx)) * Math.sqrt(frobeniusSq(ky));
  } else {
    num = frobeniusSq(crossProduct(y, x));
    den = Math.sqrt(frobeniusSq(crossProduct(x, x))) * Math.sqrt(frobeniusSq(crossProduct(y, y)));
  }
  return den === 0 ? NaN : num / den;
}

export interface PairedCosineResult {
  mean: number;
  min: number;
  perItem: number[];
}

export function pairedCosine(a: Embeddings, b: Embeddings): PairedCosineResult {
  samePairs(a, b);
  if (a.d !== b.d) throw new Error('Paired cosine needs embeddings of the same width.');
  const an = l2NormalizeRows(a);
  const bn = l2NormalizeRows(b);
  const perItem: number[] = [];
  for (let i = 0; i < a.n; i++) {
    let s = 0;
    for (let j = 0; j < a.d; j++) s += an.data[i * a.d + j]! * bn.data[i * a.d + j]!;
    perItem.push(s);
  }
  return {
    mean: perItem.reduce((x, y) => x + y, 0) / Math.max(1, perItem.length),
    min: minOf(perItem),
    perItem,
  };
}
