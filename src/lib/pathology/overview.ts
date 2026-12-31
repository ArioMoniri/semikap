// The slide overview panel (A2): a thumbnail of the whole slide with the
// part on screen drawn on it, the slide's properties, and the label and macro
// images behind a privacy switch. Geometry and text only; the panel draws.

import type { AssociatedImageKind, SlideMetadata } from '../../types';
import type { MppSource } from './mpp-source';
import { slideMppText } from './mpp-source';

export interface LevelRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Thumbnail size: the slide's aspect ratio, at most `maxSide` on its longer side. */
export function thumbnailSize(meta: Pick<SlideMetadata, 'width' | 'height'>, maxSide: number): { width: number; height: number } {
  const s = maxSide / Math.max(meta.width, meta.height);
  return { width: Math.max(1, Math.round(meta.width * s)), height: Math.max(1, Math.round(meta.height * s)) };
}

/** A level-0 rectangle in thumbnail pixels. */
export function toThumbnail(r: LevelRect, meta: Pick<SlideMetadata, 'width' | 'height'>, tw: number, th: number): LevelRect {
  const sx = tw / meta.width;
  const sy = th / meta.height;
  return { x: r.x * sx, y: r.y * sy, width: r.width * sx, height: r.height * sy };
}

/** A thumbnail pixel as a level-0 point, clamped to the slide. */
export function fromThumbnail(
  px: number,
  py: number,
  meta: Pick<SlideMetadata, 'width' | 'height'>,
  tw: number,
  th: number
): { x: number; y: number } {
  const clamp = (v: number, hi: number) => Math.min(hi, Math.max(0, v));
  return { x: clamp((px / tw) * meta.width, meta.width), y: clamp((py / th) * meta.height, meta.height) };
}

const KIND_NAMES: Record<AssociatedImageKind, string> = {
  label: 'label',
  macro: 'macro',
  overview: 'overview',
  thumbnail: 'thumbnail',
};

/** "label and macro", "label, overview and thumbnail". */
export function associatedList(kinds: AssociatedImageKind[]): string {
  const names = kinds.map((k) => KIND_NAMES[k]);
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** The privacy warning beside the switch. */
export const ASSOCIATED_WARNING =
  'Label and macro images can show a patient name, a case number or a barcode. They are read only while this is on, ' +
  'are never put into an export, and are hidden again when another slide opens.';

/** The slide's properties as label and value pairs, for the overview panel. */
export function slideProperties(
  meta: SlideMetadata,
  mpp: { x: number; y: number; source: MppSource | null } | null,
  associated: AssociatedImageKind[]
): Array<[string, string]> {
  const rows: Array<[string, string]> = [
    ['Size', `${meta.width.toLocaleString('en')} × ${meta.height.toLocaleString('en')} px`],
    ['Resolution', mpp ? slideMppText(mpp, 3) : 'unknown'],
  ];
  if (mpp) {
    rows.push(['Area', `${((meta.width * mpp.x) / 1000).toFixed(2)} × ${((meta.height * mpp.y) / 1000).toFixed(2)} mm`]);
  }
  if (meta.vendor) rows.push(['Format', meta.vendor]);
  rows.push(['Pyramid levels', String(meta.levels)]);
  meta.levelDims.forEach(([w, h], i) => {
    rows.push([`Level ${i}`, `${w.toLocaleString('en')} × ${h.toLocaleString('en')} px, ×${(meta.downsamples[i] ?? 1).toFixed(2)}`]);
  });
  if (meta.channels) rows.push(['Channels', meta.channels.names.join(', ')]);
  if (meta.focalPlanes) rows.push(['Focal planes', String(meta.focalPlanes.count)]);
  if (meta.colourProfile) {
    rows.push(['Colour profile', meta.colourProfile.description ? `present (${meta.colourProfile.description})` : 'present']);
  }
  rows.push(['Label and macro images', associated.length > 0 ? `${associatedList(associated)} in the file` : 'none in the file']);
  return rows;
}
