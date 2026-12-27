/**
 * Box coordinates: the one place where detector boxes become the findings
 * TAMIAS keeps, draws and exports, in the canonical format of decision 3 on
 * #258: continuous pixels on a named image, the origin at the top-left corner
 * of the top-left pixel (as DICOM SCOORD), x right, y down, stored as
 * x0, y0, x1, y1.
 *
 *   radiology  the image (DICOM instance) of the series shown, named by its
 *              SOP Instance UID, with its index in the series as the viewer
 *              shows it (the numbering goToSlice takes) for drawing;
 *   pathology  level-0 pixels of a named slide, with its µm per pixel.
 *
 * The types below are drafts of src/lib/geometry/types.ts (slice G0); when it
 * lands they are replaced by its ImageRef, Shape and Finding and only this file
 * changes. Exports are the JSON the box import reads (src/lib/datasets/boxes.ts)
 * so a run can be scored in Evaluate › Detection: x, y, w, h from the xyxy,
 * the slice index as z with d = 1 (radiology), `mpp` (pathology). The file
 * carries the case key only: no UID, file name or patient text.
 */
import type { Box } from '../datasets/boxes';
import type { DecodedBox } from './detr';

/** Draft of geometry/types.ts `Shape` 'box2d': x0 < x1, y0 < y1. */
export interface Box2d {
  kind: 'box2d';
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** Draft of geometry/types.ts `ImageRef`, the two kinds the detectors emit. */
export type ImageRef =
  | { kind: 'dicom-instance'; sopInstanceUid: string; frame?: number }
  | {
      kind: 'slide-level0';
      /** Pseudonymous key of the slide (its SHA-256). */
      slideKey: string;
      dims: [number, number];
      mppX: number;
      mppY: number;
      mppSource: 'file' | 'sidecar' | 'manual';
      reader: 'tamias';
    };

/** Draft of geometry/types.ts `Finding`, for a box. */
export interface BoxFinding {
  /** Stable within the run: image, then rank. */
  id: string;
  image: ImageRef;
  shape: Box2d;
  /** The manifest's name for the class, and its index in the model output. */
  label: string;
  labelIndex: number;
  score: number;
  /** The model, as "TAMIAS run of <name> <version>". */
  product: string;
  /** The model file's SHA-256. */
  version: string;
  source: 'tamias-run';
}

/** A radiology finding, with the index of its image in the series shown (for drawing and export). */
export interface SliceBoxFinding extends BoxFinding {
  slice: number;
}

export interface ProductRef {
  name: string;
  version: string;
  sha256: string;
}

const productOf = (m: ProductRef) => `TAMIAS run of ${m.name} ${m.version}`;

/**
 * Decoded boxes of one slice (pixels of the image, top-left corner origin)
 * → findings on that image. Classes the manifest does not name are left out;
 * empty boxes too.
 */
export function sliceFindings(
  boxes: readonly DecodedBox[],
  at: { slice: number; sopInstanceUid: string },
  labels: Readonly<Record<number, string>>,
  model: ProductRef
): SliceBoxFinding[] {
  const out: SliceBoxFinding[] = [];
  for (const b of boxes) {
    const label = labels[b.label];
    if (label === undefined || !(b.x1 > b.x0 && b.y1 > b.y0)) continue;
    out.push({
      id: `${at.slice}:${out.length}`,
      image: { kind: 'dicom-instance', sopInstanceUid: at.sopInstanceUid },
      slice: at.slice,
      shape: { kind: 'box2d', x0: b.x0, y0: b.y0, x1: b.x1, y1: b.y1 },
      label,
      labelIndex: b.label,
      score: b.score,
      product: productOf(model),
      version: model.sha256,
      source: 'tamias-run',
    });
  }
  return out;
}

/**
 * Decoded boxes of one tile → level-0 boxes of the slide. The tile's top-left
 * corner is at (`x`, `y`) level-0 pixels; `scale` is tile pixels per level-0
 * pixel (slide µm/px ÷ model µm/px). Ids are given after the merge.
 */
export function tileBoxes(
  boxes: readonly DecodedBox[],
  tile: { x: number; y: number; scale: number },
  labels: Readonly<Record<number, string>>
): { shape: Box2d; label: string; labelIndex: number; score: number }[] {
  const out: { shape: Box2d; label: string; labelIndex: number; score: number }[] = [];
  for (const b of boxes) {
    const label = labels[b.label];
    if (label === undefined || !(b.x1 > b.x0 && b.y1 > b.y0)) continue;
    out.push({
      shape: {
        kind: 'box2d',
        x0: tile.x + b.x0 / tile.scale,
        y0: tile.y + b.y0 / tile.scale,
        x1: tile.x + b.x1 / tile.scale,
        y1: tile.y + b.y1 / tile.scale,
      },
      label,
      labelIndex: b.label,
      score: b.score,
    });
  }
  return out;
}

/** Rows for the box import: the slice index as z, one image thick. */
export function sliceBoxRecords(caseId: string, findings: readonly SliceBoxFinding[]): Box[] {
  return findings.map((f) => ({ caseId, ...xywh(f.shape), z: f.slice, d: 1, score: f.score, label: f.label }));
}

/** Rows for the box import, level-0 pixels, with the slide's µm per pixel. */
export function slideBoxRecords(caseId: string, boxes: readonly { shape: Box2d; label: string; score: number }[], mpp: number): (Box & { mpp: number })[] {
  return boxes.map((b) => ({ caseId, ...xywh(b.shape), score: b.score, label: b.label, mpp }));
}

function xywh(s: Box2d): { x: number; y: number; w: number; h: number } {
  return { x: s.x0, y: s.y0, w: s.x1 - s.x0, h: s.y1 - s.y0 };
}

/**
 * The corners of a box as continuous voxel indices (column, row) of its
 * image, for drawing: a pixel's centre is at its index, so the top-left
 * corner of the image is at (-0.5, -0.5). Order: top-left, top-right,
 * bottom-left, bottom-right (the order the viewer's rectangle tool keeps).
 */
export function boxCornersAsIndices(s: Box2d): [number, number][] {
  return [
    [s.x0 - 0.5, s.y0 - 0.5],
    [s.x1 - 0.5, s.y0 - 0.5],
    [s.x0 - 0.5, s.y1 - 0.5],
    [s.x1 - 0.5, s.y1 - 0.5],
  ];
}
