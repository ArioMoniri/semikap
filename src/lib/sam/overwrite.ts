/**
 * The overwrite rule of Keep in SAM annotate (#127): a kept mask fills empty
 * voxels and voxels already of the chosen label; voxels of any other label
 * under the mask are left as they are. The bridge's `fill-empty-and-same`
 * plane write does exactly this; `keptAfterWrite` counts, from the plane read
 * back after the write, how many voxels were left so, for the panel to say.
 */
import type { PlaneWriteMode } from '../ohif/planes';

/** The plane write mode Keep uses: never erases or overwrites another label. */
export const KEEP_MODE: PlaneWriteMode = 'fill-empty-and-same';

/**
 * What a Keep of `mask` (1 inside, 0 outside) left on its plane, read back
 * after the write as `label`: 1 where the voxel holds the chosen label, 0
 * elsewhere. `kept`: voxels of the mask that hold the label now; `skipped`:
 * voxels of the mask that stayed as they were, another label or a value
 * that is no segment.
 */
export function keptAfterWrite(label: ArrayLike<number>, mask: ArrayLike<number>): { kept: number; skipped: number } {
  if (label.length !== mask.length) throw new Error('The mask and the plane are not the same size');
  let kept = 0;
  let skipped = 0;
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] !== 1) continue;
    if (label[i] === 1) kept++;
    else skipped++;
  }
  return { kept, skipped };
}
