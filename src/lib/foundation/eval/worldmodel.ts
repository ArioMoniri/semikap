/**
 * World-model (JEPA predictor) evaluation in latent space.
 *
 * Tokens are row-major float arrays of shape [K, D]. With target set T, predictor
 * output ŝ_i and target s_i = LN(z̄_i) (layer norm over D, no affine):
 *
 *   E_L1  = (1 / (|T| D)) Σ_{i∈T} ‖ŝ_i − s_i‖₁
 *   E_cos = (1 / |T|) Σ_{i∈T} (1 − cos(ŝ_i, s_i))
 *
 * Normalisation (`norm`):
 *  - 'target': only the target is layer-normed, exactly the V-JEPA training loss
 *    L1(ŝ, LN(z̄)). Use it for predictors trained that way.
 *  - 'layernorm' (default): prediction and target are both layer-normed. This measures
 *    direction and relative scale per token and stays meaningful for predictors whose
 *    output scale differs from LN(z̄) (no final norm, other training losses); it is not
 *    the training loss, so its values are not comparable to V-JEPA loss curves.
 *  - 'none': raw tokens.
 * The ratio
 * R = E_model / E_baseline against the mean-context predictor shows whether the
 * predictor uses its context: R < 1 means it does better than the trivial guess.
 */

export interface TokenGrid {
  /** Token rows along time (frames / tubelet size). */
  t: number;
  h: number;
  w: number;
}

export interface MaskSpec {
  context: number[];
  target: number[];
}

export interface LatentError {
  l1: number;
  cosine: number;
  perTokenL1: number[];
  perTokenCosine: number[];
}

export function layerNorm(tokens: Float32Array | Float64Array, d: number, eps = 1e-6): Float64Array {
  if (tokens.length % d !== 0) throw new Error(`Token array length ${tokens.length} is not a multiple of ${d}.`);
  const out = new Float64Array(tokens.length);
  for (let r = 0; r < tokens.length / d; r++) {
    let mean = 0;
    for (let j = 0; j < d; j++) mean += tokens[r * d + j]!;
    mean /= d;
    let v = 0;
    for (let j = 0; j < d; j++) v += (tokens[r * d + j]! - mean) ** 2;
    const inv = 1 / Math.sqrt(v / d + eps);
    for (let j = 0; j < d; j++) out[r * d + j] = (tokens[r * d + j]! - mean) * inv;
  }
  return out;
}

export function latentPredictionError(
  predicted: Float32Array | Float64Array,
  target: Float32Array | Float64Array,
  d: number,
  opts: { norm?: 'layernorm' | 'target' | 'none' } = {},
): LatentError {
  if (predicted.length !== target.length) {
    throw new Error(`Prediction and target must hold the same number of values (${predicted.length} vs ${target.length}).`);
  }
  if (predicted.length % d !== 0) throw new Error(`Token arrays must be a multiple of the token width ${d}.`);
  const norm = opts.norm ?? 'layernorm';
  const p = norm === 'layernorm' ? layerNorm(predicted, d) : predicted;
  const t = norm === 'none' ? target : layerNorm(target, d);
  const k = predicted.length / d;
  const perTokenL1: number[] = [];
  const perTokenCosine: number[] = [];
  for (let r = 0; r < k; r++) {
    let l1 = 0;
    let dot = 0;
    let np = 0;
    let nt = 0;
    for (let j = 0; j < d; j++) {
      const a = p[r * d + j]!;
      const b = t[r * d + j]!;
      l1 += Math.abs(a - b);
      dot += a * b;
      np += a * a;
      nt += b * b;
    }
    perTokenL1.push(l1 / d);
    perTokenCosine.push(np === 0 || nt === 0 ? 0 : dot / Math.sqrt(np * nt));
  }
  const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);
  return {
    l1: mean(perTokenL1),
    cosine: mean(perTokenCosine.map((c) => 1 - c)),
    perTokenL1,
    perTokenCosine,
  };
}

/** The trivial predictor: every target gets the mean of the context tokens. */
export function meanContextBaseline(contextTokens: Float32Array | Float64Array, d: number, targets: number): Float64Array {
  const k = contextTokens.length / d;
  const mean = new Float64Array(d);
  for (let r = 0; r < k; r++) for (let j = 0; j < d; j++) mean[j]! += contextTokens[r * d + j]! / k;
  const out = new Float64Array(targets * d);
  for (let r = 0; r < targets; r++) out.set(mean, r * d);
  return out;
}

export function gatherTokens(tokens: Float32Array | Float64Array, d: number, idx: readonly number[]): Float64Array {
  const out = new Float64Array(idx.length * d);
  idx.forEach((i, r) => {
    for (let j = 0; j < d; j++) out[r * d + j] = tokens[i * d + j]!;
  });
  return out;
}

/** Context = token frames [0, contextFrames), target = the remaining frames. */
export function causalFutureMask(grid: TokenGrid, contextFrames: number): MaskSpec {
  if (!Number.isInteger(contextFrames) || contextFrames < 1 || contextFrames >= grid.t) {
    throw new Error(`Causal-future masking needs 1 … ${grid.t - 1} context frames, got ${contextFrames}.`);
  }
  const per = grid.h * grid.w;
  const context = Array.from({ length: contextFrames * per }, (_, i) => i);
  const target = Array.from({ length: (grid.t - contextFrames) * per }, (_, i) => contextFrames * per + i);
  return { context, target };
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * V-JEPA style tube mask: a seeded random subset of spatial positions is hidden in
 * every frame. `ratio` is the hidden fraction of positions (clamped so that at least
 * one position stays visible and one is hidden).
 */
export function randomTubeMask(grid: TokenGrid, ratio: number, seed: number): MaskSpec {
  const per = grid.h * grid.w;
  const count = Math.min(per - 1, Math.max(1, Math.round(ratio * per)));
  const rng = mulberry32(seed);
  const order = Array.from({ length: per }, (_, i) => i);
  for (let i = per - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [order[i], order[j]] = [order[j]!, order[i]!];
  }
  const hidden = new Set(order.slice(0, count));
  const context: number[] = [];
  const target: number[] = [];
  for (let f = 0; f < grid.t; f++) {
    for (let p = 0; p < per; p++) (hidden.has(p) ? target : context).push(f * per + p);
  }
  return { context, target };
}
