/**
 * Values that are not numbers (NaN, +Infinity, -Infinity) in a model's input
 * or output (#172). Either one used to end as background, with no message: a
 * NaN in the image poisons the model's output around it, and a NaN in the
 * output poisons the blended sum, whose argmax then picks class 0. The
 * inference worker stops the run instead, in every path that runs a model
 * (single run, batch, Evaluate, pre-labelling), with one of these sentences.
 */

/** How many values are NaN or infinite. */
export function countNonFinite(values: Float32Array | Float64Array): number {
  // v - v is 0 for every finite v and NaN for NaN and for +-Infinity, so the
  // sum stays 0 unless one is there: one quick pass without a branch, and a
  // second, counting pass only then.
  let probe = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i]!;
    probe += v - v;
  }
  if (probe === 0) return 0;
  let n = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i]!;
    if (v - v !== 0) n++;
  }
  return n;
}

const voxels = (n: number) => `${n.toLocaleString('en-US')} ${n === 1 ? 'voxel' : 'voxels'}`;

/** The image has values that are not numbers: said before the model runs. */
export function nonFiniteImageMessage(n: number): string {
  return `The image has values that are not finite numbers (NaN or infinite) in ${voxels(n)}, so the model did not run. Check the image file.`;
}

/**
 * The model's output, blended over the tiles, is not finite somewhere: no mask
 * is made. The model may have returned NaN or Infinity, or finite values whose
 * blended sum overflowed, so the sentence names the output, not the model.
 */
export function nonFiniteOutputMessage(n: number): string {
  return `The model's output gave values that are not finite numbers (NaN or infinite) for ${voxels(n)}, so no mask was made: it would not be reliable there.`;
}
