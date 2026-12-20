/**
 * The overwrite rule of Keep in SAM annotate (#127): a kept mask fills empty
 * voxels and voxels already of the chosen label; voxels of any other label
 * under the mask are left as they are. The bridge's `fill-empty-and-same`
 * plane write does exactly this; `keptMask` works out the same answer
 * beforehand, so the panel can say how many voxels were left to another label.
 */
import type { PlaneWriteMode } from '../ohif/planes';

/** The plane write mode Keep uses: never erases or overwrites another label. */
export const KEEP_MODE: PlaneWriteMode = 'fill-empty-and-same';

/**
 * The part of `mask` (1 inside, 0 outside) that Keep writes into label
 * `value`, given the labels on that plane now. `kept`: voxels of the result;
 * `skipped`: voxels of the mask that hold another label and stay so.
 */
export function keptMask(
  current: ArrayLike<number>,
  mask: ArrayLike<number>,
  value: number
): { mask: Uint8Array; kept: number; skipped: number } {
  if (current.length !== mask.length) throw new Error('The mask and the plane are not the same size');
  const out = new Uint8Array(mask.length);
  let kept = 0;
  let skipped = 0;
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] !== 1) continue;
    const c = current[i]!;
    if (c === 0 || c === value) {
      out[i] = 1;
      kept++;
    } else skipped++;
  }
  return { mask: out, kept, skipped };
}
