/**
 * A linear probe: multinomial logistic regression on patch embeddings,
 * trained in the app on the regions the user labels (issue #373).
 *
 * Objective, over n labelled rows x_i with classes y_i and per-row weights
 * w_i (each class weighs the same in total when `balanced`):
 *
 *   J(W, b) = (1 / Σw) Σ w_i · −log softmax(W x_i + b)_{y_i} + (λ / 2) ‖W‖²
 *
 * minimised by full-batch gradient descent with a backtracking (Armijo) step,
 * from zero, to a gradient norm below `tol`: convex, so the optimum is the
 * one any solver finds, and the run is deterministic. The bias is not
 * penalised.
 */

export interface ProbeOptions {
  /** L2 penalty on the weights. */
  lambda?: number;
  maxIter?: number;
  tol?: number;
  /** Weigh each class the same in total, however many rows it has (default true). */
  balanced?: boolean;
}

export interface Probe {
  classes: string[];
  dim: number;
  /** C × dim, row-major. */
  weights: Float32Array;
  bias: Float32Array;
  lambda: number;
  iterations: number;
  /** Objective at the end. */
  loss: number;
  /** Rows per class it was trained on. */
  counts: number[];
}

function softmaxRow(z: Float64Array): void {
  let max = -Infinity;
  for (const v of z) max = Math.max(max, v);
  let s = 0;
  for (let c = 0; c < z.length; c++) {
    z[c] = Math.exp(z[c]! - max);
    s += z[c]!;
  }
  for (let c = 0; c < z.length; c++) z[c]! /= s;
}

/** Train on `x` (n × dim) with class indices `y` into `classes`. */
export function trainProbe(x: Float32Array, y: readonly number[], classes: readonly string[], opts: ProbeOptions = {}): Probe {
  const n = y.length;
  const C = classes.length;
  if (C < 2) throw new Error('A classifier needs at least two classes.');
  if (n === 0 || x.length % n !== 0) throw new Error('Every labelled row needs an embedding.');
  const d = x.length / n;
  const counts = Array.from({ length: C }, (_, c) => y.filter((v) => v === c).length);
  const missing = classes.filter((_, c) => counts[c] === 0);
  if (missing.length) throw new Error(`No region is labelled ${missing.join(', ')} yet.`);
  const lambda = opts.lambda ?? 1e-3;
  const maxIter = opts.maxIter ?? 2000;
  const tol = opts.tol ?? 1e-6;
  const rowW = y.map((c) => (opts.balanced === false ? 1 : n / (C * counts[c]!)));
  const wSum = rowW.reduce((a, b) => a + b, 0);

  const W = new Float64Array(C * d);
  const b = new Float64Array(C);
  const z = new Float64Array(C);

  const objective = (Wt: Float64Array, bt: Float64Array, grad?: { gW: Float64Array; gb: Float64Array }): number => {
    let loss = 0;
    if (grad) {
      grad.gW.fill(0);
      grad.gb.fill(0);
    }
    for (let i = 0; i < n; i++) {
      for (let c = 0; c < C; c++) {
        let s = bt[c]!;
        for (let j = 0; j < d; j++) s += Wt[c * d + j]! * x[i * d + j]!;
        z[c] = s;
      }
      softmaxRow(z);
      const wi = rowW[i]! / wSum;
      loss -= wi * Math.log(Math.max(z[y[i]!]!, 1e-300));
      if (grad) {
        for (let c = 0; c < C; c++) {
          const r = wi * (z[c]! - (c === y[i] ? 1 : 0));
          grad.gb[c]! += r;
          for (let j = 0; j < d; j++) grad.gW[c * d + j]! += r * x[i * d + j]!;
        }
      }
    }
    let reg = 0;
    for (let k = 0; k < Wt.length; k++) reg += Wt[k]! * Wt[k]!;
    if (grad) for (let k = 0; k < Wt.length; k++) grad.gW[k]! += lambda * Wt[k]!;
    return loss + (lambda / 2) * reg;
  };

  const g = { gW: new Float64Array(C * d), gb: new Float64Array(C) };
  const W2 = new Float64Array(C * d);
  const b2 = new Float64Array(C);
  let loss = objective(W, b, g);
  let step = 1;
  let it = 0;
  for (; it < maxIter; it++) {
    let gg = 0;
    for (const v of g.gW) gg += v * v;
    for (const v of g.gb) gg += v * v;
    if (Math.sqrt(gg) < tol) break;
    // Backtracking: shrink until the Armijo condition holds, then try a larger step next time.
    for (;;) {
      for (let k = 0; k < W.length; k++) W2[k] = W[k]! - step * g.gW[k]!;
      for (let c = 0; c < C; c++) b2[c] = b[c]! - step * g.gb[c]!;
      const next = objective(W2, b2);
      if (next <= loss - 0.5 * step * gg || step < 1e-12) {
        W.set(W2);
        b.set(b2);
        break;
      }
      step /= 2;
    }
    loss = objective(W, b, g);
    step *= 2;
  }
  return { classes: [...classes], dim: d, weights: Float32Array.from(W), bias: Float32Array.from(b), lambda, iterations: it, loss, counts };
}

/** Class probabilities for each row of `x` (n × dim): n × C, row-major. */
export function predictProbe(p: Probe, x: Float32Array): Float32Array {
  const d = p.dim;
  const C = p.classes.length;
  const n = x.length / d;
  const out = new Float32Array(n * C);
  const z = new Float64Array(C);
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < C; c++) {
      let s = p.bias[c]!;
      for (let j = 0; j < d; j++) s += p.weights[c * d + j]! * x[i * d + j]!;
      z[c] = s;
    }
    softmaxRow(z);
    for (let c = 0; c < C; c++) out[i * C + c] = z[c]!;
  }
  return out;
}
