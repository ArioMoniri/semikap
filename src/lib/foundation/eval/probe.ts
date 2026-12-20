/**
 * Linear probe: multinomial logistic regression with an L2 penalty, trained on frozen
 * embeddings and scored by stratified k-fold cross-validation.
 *
 *   min_{W,b} (1/N) Σ_i CE(softmax(W z_i + b), y_i) + λ ‖W‖²₂      (b is not penalised)
 *
 * Equivalent scikit-learn LogisticRegression: C = 1 / (2 λ N) for three or more classes
 * (multinomial); C = 1 / (λ N) for two classes, because sklearn then fits one weight
 * vector w and the two softmax rows settle at ±w/2, so λ(‖w₀‖² + ‖w₁‖²) = (λ/2)‖w‖².
 * The solver is L-BFGS with a backtracking Armijo line search.
 */

import {
  applyStandardizer,
  fitStandardizer,
  selectRows,
  type Embeddings,
} from './linalg';
import { maxOf } from '../../stats/extent';

export interface LogisticModel {
  classes: number;
  d: number;
  /** classes × d, row-major. */
  W: Float64Array;
  b: Float64Array;
  iterations: number;
  converged: boolean;
}

export interface FitOptions {
  lambda: number;
  maxIter?: number;
  /** Stop when the largest gradient component falls below this. */
  gradTol?: number;
  memory?: number;
}

function softmaxRow(logits: Float64Array): void {
  let m = -Infinity;
  for (const v of logits) m = Math.max(m, v);
  let s = 0;
  for (let k = 0; k < logits.length; k++) {
    logits[k] = Math.exp(logits[k]! - m);
    s += logits[k]!;
  }
  for (let k = 0; k < logits.length; k++) logits[k]! /= s;
}

/** Loss and gradient over the packed parameter vector [W (C·D) | b (C)]. */
function lossGrad(
  theta: Float64Array,
  X: Embeddings,
  y: readonly number[],
  C: number,
  lambda: number,
  grad: Float64Array,
): number {
  const { n, d, data } = X;
  grad.fill(0);
  let loss = 0;
  const logits = new Float64Array(C);
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < C; k++) {
      let v = theta[C * d + k]!;
      for (let j = 0; j < d; j++) v += theta[k * d + j]! * data[i * d + j]!;
      logits[k] = v;
    }
    let m = -Infinity;
    for (const v of logits) m = Math.max(m, v);
    let s = 0;
    for (let k = 0; k < C; k++) s += Math.exp(logits[k]! - m);
    const lse = m + Math.log(s);
    loss += lse - logits[y[i]!]!;
    for (let k = 0; k < C; k++) {
      const r = Math.exp(logits[k]! - lse) - (k === y[i] ? 1 : 0);
      for (let j = 0; j < d; j++) grad[k * d + j]! += r * data[i * d + j]!;
      grad[C * d + k]! += r;
    }
  }
  loss /= n;
  for (let p = 0; p < grad.length; p++) grad[p]! /= n;
  for (let p = 0; p < C * d; p++) {
    loss += lambda * theta[p]! ** 2;
    grad[p]! += 2 * lambda * theta[p]!;
  }
  return loss;
}

function dot(a: Float64Array, b: Float64Array): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i]! * b[i]!;
  return s;
}

export function fitLogisticRegression(
  X: Embeddings,
  y: readonly number[],
  classes: number,
  opts: FitOptions,
): LogisticModel {
  if (y.length !== X.n) throw new Error(`Linear probe: ${y.length} labels for ${X.n} items.`);
  if (!(opts.lambda >= 0)) throw new Error('Linear probe: λ must be ≥ 0.');
  for (const v of y) {
    if (!Number.isInteger(v) || v < 0 || v >= classes) throw new Error(`Linear probe: label ${v} outside 0…${classes - 1}.`);
  }
  const { d } = X;
  const P = classes * d + classes;
  const maxIter = opts.maxIter ?? 5000;
  const gradTol = opts.gradTol ?? 1e-10;
  const mem = opts.memory ?? 10;

  let theta = new Float64Array(P);
  let g = new Float64Array(P);
  let f = lossGrad(theta, X, y, classes, opts.lambda, g);
  const S: Float64Array[] = [];
  const Yv: Float64Array[] = [];
  const rho: number[] = [];
  let iter = 0;
  let converged = false;
  const gNew = new Float64Array(P);

  for (; iter < maxIter; iter++) {
    let gmax = 0;
    for (const v of g) gmax = Math.max(gmax, Math.abs(v));
    if (gmax < gradTol) {
      converged = true;
      break;
    }
    // Two-loop recursion: direction = −H·g
    const q = Float64Array.from(g);
    const alpha: number[] = new Array(S.length);
    for (let i = S.length - 1; i >= 0; i--) {
      alpha[i] = rho[i]! * dot(S[i]!, q);
      for (let p = 0; p < P; p++) q[p]! -= alpha[i]! * Yv[i]![p]!;
    }
    const gamma = S.length > 0 ? dot(S[S.length - 1]!, Yv[Yv.length - 1]!) / dot(Yv[Yv.length - 1]!, Yv[Yv.length - 1]!) : 1 / Math.max(1, gmax);
    for (let p = 0; p < P; p++) q[p]! *= gamma;
    for (let i = 0; i < S.length; i++) {
      const beta = rho[i]! * dot(Yv[i]!, q);
      for (let p = 0; p < P; p++) q[p]! += S[i]![p]! * (alpha[i]! - beta);
    }
    const dir = q.map((v) => -v);
    let slope = dot(g, dir);
    if (slope >= 0) {
      // Not a descent direction: reset memory and use steepest descent.
      S.length = 0;
      Yv.length = 0;
      rho.length = 0;
      for (let p = 0; p < P; p++) dir[p] = -g[p]!;
      slope = dot(g, dir);
    }
    let step = 1;
    let fNew = Infinity;
    const next = new Float64Array(P);
    for (let ls = 0; ls < 60; ls++) {
      for (let p = 0; p < P; p++) next[p] = theta[p]! + step * dir[p]!;
      fNew = lossGrad(next, X, y, classes, opts.lambda, gNew);
      if (fNew <= f + 1e-4 * step * slope) break;
      step *= 0.5;
    }
    if (!(fNew < f) && !(fNew <= f + 1e-4 * step * slope)) {
      converged = true; // no further progress possible in floating point
      break;
    }
    const s = new Float64Array(P);
    const yy = new Float64Array(P);
    for (let p = 0; p < P; p++) {
      s[p] = next[p]! - theta[p]!;
      yy[p] = gNew[p]! - g[p]!;
    }
    const sy = dot(s, yy);
    if (sy > 1e-18) {
      S.push(s);
      Yv.push(yy);
      rho.push(1 / sy);
      if (S.length > mem) {
        S.shift();
        Yv.shift();
        rho.shift();
      }
    }
    const fPrev = f;
    theta = next;
    g = Float64Array.from(gNew);
    f = fNew;
    if (Math.abs(fPrev - f) < 1e-16 * Math.max(1, Math.abs(f))) {
      converged = true;
      break;
    }
  }
  return {
    classes,
    d,
    W: theta.slice(0, classes * d),
    b: theta.slice(classes * d),
    iterations: iter,
    converged,
  };
}

/** Class probabilities per item. */
export function predictProba(model: LogisticModel, X: Embeddings): Float64Array[] {
  if (X.d !== model.d) throw new Error(`Linear probe: model expects width ${model.d}, got ${X.d}.`);
  const out: Float64Array[] = [];
  for (let i = 0; i < X.n; i++) {
    const logits = new Float64Array(model.classes);
    for (let k = 0; k < model.classes; k++) {
      let v = model.b[k]!;
      for (let j = 0; j < X.d; j++) v += model.W[k * X.d + j]! * X.data[i * X.d + j]!;
      logits[k] = v;
    }
    softmaxRow(logits);
    out.push(logits);
  }
  return out;
}

function argmax(p: Float64Array): number {
  let best = 0;
  for (let k = 1; k < p.length; k++) if (p[k]! > p[best]!) best = k;
  return best;
}

/**
 * Deterministic stratified fold assignment: within each class, items are dealt to
 * folds 0, 1, …, k−1, 0, … in input order.
 */
export function stratifiedFolds(labels: readonly number[], k: number): number[] {
  if (!Number.isInteger(k) || k < 2) throw new Error(`Cross-validation needs at least 2 folds, got ${k}.`);
  const seen = new Map<number, number>();
  return labels.map((c) => {
    const i = seen.get(c) ?? 0;
    seen.set(c, i + 1);
    return i % k;
  });
}

export interface ProbeOptions {
  folds: number;
  /** Candidate penalties; with more than one, λ is picked by inner CV on each training split. */
  lambdas?: number[];
  /** z-score features with statistics of the training split only (default true). */
  standardize?: boolean;
}

export interface ProbeResult {
  accuracy: number;
  balancedAccuracy: number;
  foldAccuracies: number[];
  predictions: number[];
  /** Out-of-fold class probabilities. */
  probabilities: Float64Array[];
  correct: number[];
  /** λ used (most frequent choice across outer folds when several were offered). */
  lambda: number;
}

function fitPredict(
  emb: Embeddings,
  labels: readonly number[],
  classes: number,
  train: number[],
  test: number[],
  lambda: number,
  standardize: boolean,
): Float64Array[] {
  let Xtr = selectRows(emb, train);
  let Xte = selectRows(emb, test);
  if (standardize) {
    const s = fitStandardizer(Xtr);
    Xtr = applyStandardizer(Xtr, s);
    Xte = applyStandardizer(Xte, s);
  }
  const model = fitLogisticRegression(Xtr, train.map((i) => labels[i]!), classes, { lambda });
  return predictProba(model, Xte);
}

function balancedAccuracy(labels: readonly number[], predictions: readonly number[]): number {
  const classes = [...new Set(labels)];
  let sum = 0;
  for (const c of classes) {
    let tp = 0;
    let n = 0;
    labels.forEach((l, i) => {
      if (l === c) {
        n++;
        if (predictions[i] === c) tp++;
      }
    });
    sum += tp / n;
  }
  return sum / classes.length;
}

export function crossValidateProbe(emb: Embeddings, labels: readonly number[], opts: ProbeOptions): ProbeResult {
  if (labels.length !== emb.n) throw new Error(`Linear probe: ${labels.length} labels for ${emb.n} items.`);
  const classes = maxOf(labels) + 1;
  const folds = stratifiedFolds(labels, opts.folds);
  const lambdas = opts.lambdas && opts.lambdas.length > 0 ? opts.lambdas : [1e-4, 1e-3, 1e-2, 1e-1, 1];
  const standardize = opts.standardize ?? true;
  const predictions = new Array<number>(emb.n).fill(-1);
  const probabilities = new Array<Float64Array>(emb.n);
  const foldAccuracies: number[] = [];
  const chosen: number[] = [];

  for (let f = 0; f < opts.folds; f++) {
    const train: number[] = [];
    const test: number[] = [];
    folds.forEach((fi, i) => (fi === f ? test : train).push(i));
    if (test.length === 0) continue;
    let lambda = lambdas[0]!;
    if (lambdas.length > 1) {
      // Inner CV on the training split only.
      const trLabels = train.map((i) => labels[i]!);
      const inner = stratifiedFolds(trLabels, Math.min(3, opts.folds));
      let best = -1;
      for (const lam of lambdas) {
        let hits = 0;
        for (let g = 0; g < Math.min(3, opts.folds); g++) {
          const itr = train.filter((_, j) => inner[j] !== g);
          const ite = train.filter((_, j) => inner[j] === g);
          if (ite.length === 0) continue;
          const p = fitPredict(emb, labels, classes, itr, ite, lam, standardize);
          ite.forEach((idx, j) => {
            if (argmax(p[j]!) === labels[idx]) hits++;
          });
        }
        if (hits > best) {
          best = hits;
          lambda = lam;
        }
      }
    }
    chosen.push(lambda);
    const p = fitPredict(emb, labels, classes, train, test, lambda, standardize);
    let hits = 0;
    test.forEach((idx, j) => {
      probabilities[idx] = p[j]!;
      predictions[idx] = argmax(p[j]!);
      if (predictions[idx] === labels[idx]) hits++;
    });
    foldAccuracies.push(hits / test.length);
  }
  const correct = predictions.map((p, i) => (p === labels[i] ? 1 : 0));
  const counts = new Map<number, number>();
  for (const l of chosen) counts.set(l, (counts.get(l) ?? 0) + 1);
  const lambda = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]![0];
  return {
    accuracy: correct.reduce<number>((a, b) => a + b, 0) / emb.n,
    balancedAccuracy: balancedAccuracy(labels, predictions),
    foldAccuracies,
    predictions,
    probabilities,
    correct,
    lambda,
  };
}
