/**
 * Stain normalisation for a run or the view (#391): a low-power picture of
 * the region's tissue is fitted once, then each patch or tile is mapped to
 * the target with that fit.
 */
import type { PathologyROI, PathologyStainNormalization, TileLoader } from '../../../types';
import { applyStainNorm, EXAMPLE_TARGETS, fitStains, stainNormRecord, type StainFit, type StainNorm } from './stain-norm';

/** Longest side of the picture the fit is made on, pixels. */
const FIT_SIDE = 1024;

/** The target of a manifest's or the view's normalisation: its own, or the example section's fit. */
export function stainTarget(s: PathologyStainNormalization): StainFit {
  const t = s.target;
  if (!t) return EXAMPLE_TARGETS[s.method];
  if (s.method === 'macenko' && 'vectors' in t) return { method: 'macenko', vectors: t.vectors, maxC: t.maxC };
  if (s.method === 'reinhard' && 'mean' in t) return { method: 'reinhard', mean: t.mean, std: t.std };
  throw new Error('The stain normalisation target does not fit its method.');
}

/** Fit the region and return the normalisation, its record, and the in-place apply. */
export async function runStainNorm(
  loader: Pick<TileLoader, 'readRegion'>,
  roi: PathologyROI,
  s: PathologyStainNormalization,
): Promise<{ norm: StainNorm; record: ReturnType<typeof stainNormRecord>; apply(rgba: Uint8ClampedArray | Uint8Array): void }> {
  const k = Math.min(1, FIT_SIDE / Math.max(roi.width, roi.height));
  const pic = await loader.readRegion(roi.x, roi.y, roi.width, roi.height, Math.max(1, Math.round(roi.width * k)), Math.max(1, Math.round(roi.height * k)));
  const norm: StainNorm = { source: fitStains(pic.rgba, s.method), target: stainTarget(s) };
  return { norm, record: stainNormRecord(norm), apply: (rgba) => applyStainNorm(rgba, norm) };
}
