/**
 * Where a review-queue item opens (#258 slice Q2): what the viewers are asked
 * to show for it. Pure; the radiology and pathology workspaces call the
 * viewers with what this returns.
 *
 * - Radiology (through V1, `OhifBridge.showFindings`): the unit's reference
 *   and product findings, products in plan order ("Product 1" first), opened
 *   at the image of the first finding that names one: a slice (a box file's
 *   `z`) or a DICOM instance. DICOM UIDs in a study are pseudonyms; the
 *   caller gives the series' own UIDs by their pseudonym, so the finding is
 *   drawn on the instance it names.
 * - Pathology (through V2, the vector layers and `goToRegion`): the slide's
 *   findings, and the region to fit: the item's finding for a finding-level
 *   item, else every finding of the slide, else the whole slide. A region is
 *   at least {@link TASK_FIELD_UM} µm across, so a point or a small box opens
 *   at a reading magnification instead of the highest zoom.
 *
 * In blind mode, before the first look, no marks are shown: only the image,
 * at the slice or region.
 */
import { shapeBox } from '../geometry/shapes';
import type { Finding, ImageRef } from '../geometry/types';
import { paddedRegion, type Region } from '../pathology/vector-layer';
import type { EvalUnit } from './eval-unit';
import type { ReviewItem } from './review-queue';

/** The field a region opens at, at least: 0.5 mm, about a 20× field on a laptop screen. */
export const TASK_FIELD_UM = 500;
/** The field, in level-0 pixels, when the slide's µm per pixel is not known. */
const FIELD_PX_WITHOUT_MPP = 1024;

/** Where to open in the series: an image by index, or a DICOM instance (the series' own UID). */
export type OpenAt = { slice: number } | { sopInstanceUid: string; frame?: number };

/** The unit's findings: the reference's, and each plan product's in plan order. `keys` name each product's entry in `unit.findings`. */
export function unitFindings(unit: EvalUnit, keys: readonly (string | null)[]): { reference: Finding[]; products: Finding[][] } {
  return {
    reference: [...(unit.reference.findings ?? [])],
    products: keys.map((k) => (k === null ? [] : [...(unit.findings?.[k] ?? [])])),
  };
}

/** A finding on its instance: a pseudonymous SOP UID replaced by the series' own one, when the series has it. */
function onSeries(f: Finding, sops: ReadonlyMap<string, string>): Finding {
  const im = f.image;
  if (im.kind !== 'dicom-instance') return f;
  const raw = sops.get(im.sopInstanceUid);
  return raw ? { ...f, image: { ...im, sopInstanceUid: raw } } : f;
}

function atOf(image: ImageRef): OpenAt | null {
  if (image.kind === 'image-file' && image.slice !== undefined) return { slice: image.slice };
  if (image.kind === 'dicom-instance') return { sopInstanceUid: image.sopInstanceUid, ...(image.frame !== undefined ? { frame: image.frame } : {}) };
  return null;
}

export interface RadiologyOpen {
  reference: Finding[];
  products: Finding[][];
  /** Null: the image the viewer shows (a single image, or findings that name no slice). */
  at: OpenAt | null;
}

/**
 * What to show in the radiology viewer for an item. `sops` maps the
 * pseudonym of each SOP Instance UID of the series shown to the UID itself.
 * `shown` false (blind, before the first look): no marks, the slice only.
 */
export function radiologyOpen(unit: EvalUnit, keys: readonly (string | null)[], sops: ReadonlyMap<string, string>, shown: boolean): RadiologyOpen {
  const f = unitFindings(unit, keys);
  const reference = f.reference.map((x) => onSeries(x, sops));
  const products = f.products.map((p) => p.map((x) => onSeries(x, sops)));
  let at: OpenAt | null = null;
  for (const x of [...reference, ...products.flat()]) {
    const a = atOf(x.image);
    // A DICOM instance the series does not have is not a place to open.
    if (a && ('slice' in a || [...sops.values()].includes(a.sopInstanceUid))) {
      at = a;
      break;
    }
  }
  return shown ? { reference, products, at } : { reference: [], products: products.map(() => []), at };
}

/** The level-0 box of findings on one slide, or null when none is on it. */
function boundsOf(findings: readonly Finding[], slideKey: string): Region | null {
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const f of findings) {
    if (f.image.kind !== 'slide-level0' || f.image.slideKey !== slideKey) continue;
    const b = shapeBox(f.shape);
    if (!b) continue;
    x0 = Math.min(x0, b.x0);
    y0 = Math.min(y0, b.y0);
    x1 = Math.max(x1, b.x1);
    y1 = Math.max(y1, b.y1);
  }
  return Number.isFinite(x0) ? { x: x0, y: y0, width: x1 - x0, height: y1 - y0 } : null;
}

/**
 * The level-0 region to fit for an item on a slide of `size` level-0 pixels:
 * the item's finding, or the slide's findings, padded by a quarter of their
 * size and at least {@link TASK_FIELD_UM} µm across; the whole slide when the
 * item has no finding on it.
 */
export function pathologyRegion(
  item: Pick<ReviewItem, 'level' | 'kind' | 'findingId' | 'productIndex'>,
  unit: EvalUnit,
  keys: readonly (string | null)[],
  slideKey: string,
  size: { width: number; height: number },
  mpp: { x: number; y: number } | null,
): { region: Region; whole: boolean } {
  const f = unitFindings(unit, keys);
  let pool: Finding[];
  if (item.level === 'finding') {
    const side = item.kind === 'miss' ? f.reference : (f.products[(item.productIndex ?? 1) - 1] ?? []);
    pool = side.filter((x) => x.id === item.findingId);
  } else pool = [...f.reference, ...f.products.flat()];
  const b = boundsOf(pool, slideKey);
  if (!b) return { region: { x: 0, y: 0, width: size.width, height: size.height }, whole: true };
  const field = mpp ? TASK_FIELD_UM / Math.max(mpp.x, mpp.y) : FIELD_PX_WITHOUT_MPP;
  return { region: paddedRegion(b, 0.25, Math.min(field, Math.max(size.width, size.height))), whole: false };
}

/** The slides an item is on: its own, or the slides of a case or patient. */
export function itemSlides(item: Pick<ReviewItem, 'unitId' | 'slideIds'>): string[] {
  return item.slideIds ?? [item.unitId];
}

/** Findings on one slide, with that slide's key replaced by `as` (the key the open slide's layers use). */
export function onSlide(findings: readonly Finding[], slideKey: string, as: string): Finding[] {
  return findings.flatMap((f) => (f.image.kind === 'slide-level0' && f.image.slideKey === slideKey ? [{ ...f, image: { ...f.image, slideKey: as } }] : []));
}

/** How long an item may take to open before the review bar says so: J, K and the categories keep working meanwhile. */
export const OPEN_TIMEOUT_MS = 10_000;

/** The viewer did not show an item in time. */
export class OpenTimeoutError extends Error {
  constructor(ms: number) {
    super(`The viewer did not show this item within ${Math.round(ms / 1000)} s. Open it again, or move on with J or K.`);
    this.name = 'OpenTimeoutError';
  }
}

/**
 * `p`, or an {@link OpenTimeoutError} after `ms`: an open that stalls (a
 * viewer that never starts, a jump that never ends, a part of the viewer that
 * did not load) never leaves the reviewer waiting with no message.
 */
export function withinTime<T>(p: Promise<T>, ms = OPEN_TIMEOUT_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new OpenTimeoutError(ms)), ms);
  });
  return Promise.race([p, late]).finally(() => clearTimeout(timer));
}
