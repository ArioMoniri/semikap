/**
 * Read-only overlays of findings in the viewer (#258, slice V1): what the
 * bridge draws for {@link OhifBridge.showFindings}. Pure, unit-tested; the
 * bridge only adds the annotations this returns and styles them.
 *
 * Findings are the shared geometry types (src/lib/geometry/types.ts), from
 * an importer (src/lib/geometry/*) or a TAMIAS decoder (RF-DETR boxes, SOLO
 * masks). Each is drawn on the image its ImageRef names, in that image's
 * continuous pixels (top-left corner origin):
 *
 *   box2d    a locked rectangle;
 *   polygon  a locked closed outline per ring;
 *   mask     a locked closed outline per ring of its boundary (geometry/outline.ts);
 *   point    a small locked square around it.
 *
 * Findings on a DICOM instance go on that instance's image. Findings on an
 * `image-file` (a PNG, JPEG or exported slice, named by a pseudonymous key)
 * go on the image opened, when its size is the one the file gives: the
 * caller opens the image they belong to (a 2D case has one); one that names
 * its slice (`slice`, from a box file's `z`) goes on that image of the series. 3D shapes and
 * images the open series does not have are counted, not drawn.
 */
import { maskOutline } from '../geometry/outline';
import type { Finding, ImageRef, Shape } from '../geometry/types';
import type { LayerStyle, OverlayLayer } from '../overlays/styles';
import { pixelFrame, rectangleAnnotation, type PixelFrame } from './bridge-core';
import type { ImagePlane } from './geometry';

/** Prefix of every overlay annotation's id: they are told apart from the reader's own marks by it. */
export const OVERLAY_UID_PREFIX = 'tamias-overlay-';

/** Tool whose annotations polygon and mask outlines are drawn as. */
const OUTLINE_TOOL = 'PlanarFreehandROI';

/** Half the side of the square a point is drawn as, in pixels. */
const POINT_HALF = 3;

/** Where to open the series: an image by its index in the series shown, or a DICOM instance (and frame). */
export type OverlayAt = { slice: number } | { sopInstanceUid: string; frame?: number };

/** The series' images, as the viewer holds them. */
export interface OverlayImages {
  imageIds: readonly string[];
  /** SOP Instance UID of each image, by index (undefined when it has none). */
  sopInstanceUids: readonly (string | undefined)[];
  planeOf(imageId: string): (ImagePlane & { frameOfReferenceUID?: string }) | undefined;
}

/** One annotation to add, with the style of its layer. */
export interface PlacedOverlay {
  annotation: Record<string, unknown>;
  layer: string;
  style: LayerStyle;
  /** Index of its image in the series. */
  slice: number;
}

export interface OverlayPlan {
  overlays: PlacedOverlay[];
  /** Findings drawn, per layer key. */
  drawn: Record<string, number>;
  /** Findings not drawn: on an image this series does not have, or a shape that has no 2D outline (3D boxes and points). */
  notShown: { otherImage: number; shape: number };
  /** Index of the image of the first finding drawn (reference first), or null. */
  firstSlice: number | null;
}

/**
 * Index in the series of the image a finding names, or -1. A multi-frame
 * instance lists one image per frame, in order: `frame` (1-based) picks one.
 */
export function imageIndexOf(ref: ImageRef | OverlayAt, sops: readonly (string | undefined)[]): number {
  if (!('kind' in ref) && 'slice' in ref) return Number.isInteger(ref.slice) && ref.slice >= 0 && ref.slice < sops.length ? ref.slice : -1;
  if ('kind' in ref && ref.kind !== 'dicom-instance') return -1;
  const frame = ref.frame ?? 1;
  let seen = 0;
  for (let i = 0; i < sops.length; i++) {
    if (sops[i] === ref.sopInstanceUid && ++seen === frame) return i;
  }
  return -1;
}

function outlineAnnotation(uid: string, imageId: string, f: PixelFrame, ring: ArrayLike<number>, label: string): Record<string, unknown> {
  const polyline = [];
  for (let i = 0; i + 1 < ring.length; i += 2) polyline.push(f.at(ring[i]!, ring[i + 1]!));
  return {
    annotationUID: uid,
    highlighted: false,
    invalidated: true,
    isLocked: true,
    isVisible: true,
    metadata: {
      toolName: OUTLINE_TOOL,
      referencedImageId: imageId,
      ...(f.frameOfReferenceUID ? { FrameOfReferenceUID: f.frameOfReferenceUID } : {}),
      viewPlaneNormal: f.viewPlaneNormal,
      viewUp: f.viewUp,
    },
    data: {
      label,
      contour: { polyline, closed: true },
      handles: { points: [], activeHandleIndex: null, textBox: { hasMoved: false } },
      cachedStats: {},
    },
  };
}

/** The 2D pieces of a shape: boxes and rings in pixels. Null for a shape with no 2D outline. */
function piecesOf(s: Shape): { boxes: { x0: number; y0: number; x1: number; y1: number }[]; rings: ArrayLike<number>[] } | null {
  switch (s.kind) {
    case 'box2d':
      return { boxes: [s], rings: [] };
    case 'point':
      return { boxes: [{ x0: s.x - POINT_HALF, y0: s.y - POINT_HALF, x1: s.x + POINT_HALF, y1: s.y + POINT_HALF }], rings: [] };
    case 'polygon':
      return { boxes: [], rings: s.rings.filter((r) => r.length >= 6) };
    case 'mask':
      return { boxes: [], rings: maskOutline(s) };
    default:
      return null;
  }
}

/** Index of the image a finding is drawn on, or -1 (see the top of this file). */
function sliceOf(ref: ImageRef, images: OverlayImages, opened: number | null): number {
  if (ref.kind !== 'image-file') return imageIndexOf(ref, images.sopInstanceUids);
  // A file that names its slice (z) goes there; otherwise on the image opened.
  const at = ref.slice !== undefined ? (Number.isInteger(ref.slice) && ref.slice >= 0 && ref.slice < images.imageIds.length ? ref.slice : null) : opened;
  const id = at === null ? undefined : images.imageIds[at];
  const p = id ? images.planeOf(id) : undefined;
  return p && p.columns === ref.dims[0] && p.rows === ref.dims[1] ? at! : -1;
}

/**
 * The annotations for overlay layers on a series, with `opened` the index
 * of the image the viewer opens (null when it is not known yet). `run`
 * makes the ids unique to this showing: `${OVERLAY_UID_PREFIX}${run}-${layer}-${n}`.
 */
export function planOverlays(layers: readonly OverlayLayer[], images: OverlayImages, opened: number | null, run: string): OverlayPlan {
  const plan: OverlayPlan = { overlays: [], drawn: {}, notShown: { otherImage: 0, shape: 0 }, firstSlice: null };
  for (const layer of layers) {
    plan.drawn[layer.key] = 0;
    let n = 0;
    for (const finding of layer.findings as readonly Finding[]) {
      const pieces = piecesOf(finding.shape);
      if (!pieces || pieces.boxes.length + pieces.rings.length === 0) {
        plan.notShown.shape++;
        continue;
      }
      const slice = sliceOf(finding.image, images, opened);
      const imageId = slice >= 0 ? images.imageIds[slice] : undefined;
      if (!imageId) {
        plan.notShown.otherImage++;
        continue;
      }
      const f = pixelFrame(images.planeOf(imageId));
      const uid = () => `${OVERLAY_UID_PREFIX}${run}-${layer.key}-${n++}`;
      const add = (annotation: Record<string, unknown>) => plan.overlays.push({ annotation, layer: layer.key, style: layer.style, slice });
      for (const b of pieces.boxes) add(rectangleAnnotation(uid(), imageId, f, b, layer.name));
      for (const r of pieces.rings) add(outlineAnnotation(uid(), imageId, f, r, layer.name));
      plan.drawn[layer.key]!++;
      plan.firstSlice ??= slice;
    }
  }
  return plan;
}

/** The style the viewer applies to an overlay: the same colour in every state (it is locked, and never selected). */
export function annotationStyle(s: LayerStyle): Record<string, unknown> {
  return {
    color: s.color,
    colorHighlighted: s.color,
    colorSelected: s.color,
    colorLocked: s.color,
    lineWidth: s.lineWidth,
    lineDash: s.lineDash,
    textBoxVisibility: false,
  };
}
