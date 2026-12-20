/**
 * Values that are not numbers (NaN, +Infinity, -Infinity) in a model's input
 * or output (#172). Either one used to end as background, with no message: a
 * NaN in the image poisons the model's output around it, and a NaN in the
 * output poisons the blended sum, whose argmax then picks class 0. The
 * inference worker, which every path that runs a model goes through (single
 * run, batch, Evaluate, pre-labelling), stops the run on the output's, and on
 * the image's +-Infinity, with one of these sentences. NaN in the image is
 * "no value" (#218): filled with the image's lowest value, and said on the result.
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

/**
 * Most of the image has no value: past this share of NaN voxels the run is
 * refused (#218). A skull-stripped MR keeps the brain, well under this.
 */
export const MAX_NO_VALUE_FRACTION = 0.9;

/** What a float image holds that is not a number: NaN (no value) and +-Infinity, counted apart. */
export function countImageNonFinite(values: Float32Array | Float64Array): { nan: number; infinite: number } {
  if (countNonFinite(values) === 0) return { nan: 0, infinite: 0 };
  let nan = 0;
  let infinite = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i]!;
    if (v !== v) nan++;
    else if (v - v !== 0) infinite++;
  }
  return { nan, infinite };
}

/**
 * NaN in an image means "no value here": SPM, AFNI and skull-stripping tools
 * write it outside the brain (#218). Such an image runs: each NaN is filled
 * with the image's lowest finite value (about 0 for a skull-stripped MR, air
 * for a CT), so the run is exactly the run of the same image with NaN already
 * filled that way, whatever the normalisation. +-Infinity points to a damaged
 * file or an overflow, and an image that is almost all NaN has nothing to run
 * on: both are refused, before the model runs.
 *
 * The fill is IN PLACE: the inference worker owns its copy of the voxels (a
 * structured clone), so no second copy and no mask are made. A float image
 * without NaN is not touched, and the run stays bit-identical.
 */
export function imageForModel<T extends Float32Array | Float64Array>(values: T): { voxels: T; noValueVoxels: number } {
  const { nan, infinite } = countImageNonFinite(values);
  if (infinite > 0) throw new Error(infiniteImageMessage(infinite));
  if (nan === 0) return { voxels: values, noValueVoxels: 0 };
  if (nan > MAX_NO_VALUE_FRACTION * values.length) throw new Error(mostlyNoValueMessage(nan));
  let lowest = Infinity;
  for (let i = 0; i < values.length; i++) {
    const v = values[i]!;
    if (v < lowest) lowest = v;
  }
  for (let i = 0; i < values.length; i++) {
    const v = values[i]!;
    if (v !== v) values[i] = lowest;
  }
  return { voxels: values, noValueVoxels: nan };
}

/**
 * Where an image has no value (NaN), one bit per voxel, or null when it has none: kept before
 * {@link imageForModel} fills them, so the inference worker can hand an image back as it came
 * (a run sent without the model, whose kept session failed: see runKept).
 */
export function noValuePositions(values: Float32Array | Float64Array): Uint8Array | null {
  if (countNonFinite(values) === 0) return null;
  const at = new Uint8Array(Math.ceil(values.length / 8));
  let nan = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i]!;
    if (v === v) continue;
    at[i >> 3] = at[i >> 3]! | (1 << (i & 7));
    nan++;
  }
  return nan > 0 ? at : null;
}

/** NaN back where {@link noValuePositions} found it: the image as it was before the fill. */
export function restoreNoValue(values: Float32Array | Float64Array, at: Uint8Array): void {
  for (let i = 0; i < values.length; i++) if (at[i >> 3]! & (1 << (i & 7))) values[i] = Number.NaN;
}

/** The image has +-Infinity: said before the model runs. */
export function infiniteImageMessage(n: number): string {
  return `The image has infinite values in ${voxels(n)}, so the model did not run. Check the image file.`;
}

/** More than MAX_NO_VALUE_FRACTION of the image has no value (NaN): said before the model runs. */
export function mostlyNoValueMessage(n: number): string {
  return `More than ${Math.round(MAX_NO_VALUE_FRACTION * 100)} % of the image (${voxels(n)}) has no value (NaN), so the model did not run. Check the image file.`;
}

/** The warning on a result whose image had NaN voxels, filled as background (#218). */
export function noValueWarning(n: number): string {
  return `${voxels(n)} had no value (NaN) and ${n === 1 ? 'was' : 'were'} filled with the image's lowest value, as background.`;
}

/**
 * The model's output, blended over the tiles, is not finite somewhere: no mask
 * is made. The model may have returned NaN or Infinity, or finite values whose
 * blended sum overflowed, so the sentence names the output, not the model.
 */
export function nonFiniteOutputMessage(n: number): string {
  return `The model's output gave values that are not finite numbers (NaN or infinite) for ${voxels(n)}, so no mask was made: it would not be reliable there.`;
}

/**
 * Over a comparison's results: the cases whose image had voxels with no value
 * (NaN, filled as background; #218), in one sentence, or null when none had.
 * Both models of a case ran on the same image, so a case counts once.
 */
export function noValueCasesNote(records: readonly { case: { caseId: string }; noValueVoxels?: number }[]): string | null {
  const byCase = new Map<string, number>();
  for (const r of records) if (r.noValueVoxels) byCase.set(r.case.caseId, Math.max(byCase.get(r.case.caseId) ?? 0, r.noValueVoxels));
  if (byCase.size === 0) return null;
  const total = [...byCase.values()].reduce((s, n) => s + n, 0);
  const cases = byCase.size === 1 ? 'In 1 case' : `In ${byCase.size.toLocaleString('en-US')} cases`;
  return `${cases} the image had voxels with no value (NaN): ${voxels(total)} in all, filled with the image's lowest value, as background.`;
}
