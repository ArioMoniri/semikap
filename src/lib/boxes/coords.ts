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

/**
 * Draft of geometry/types.ts `Shape` 'mask': the mask cropped to its box, as
 * COCO run lengths (column-major, starting with a run of 0), and the box.
 */
export interface MaskShape {
  kind: 'mask';
  bbox: Box2d;
  rle: { size: [number, number]; counts: number[] };
}

/** A radiology instance: its mask on one image of the series shown. */
export interface SliceMaskFinding extends Omit<BoxFinding, 'shape'> {
  shape: MaskShape;
  slice: number;
}

/** COCO run lengths (column-major, first run of 0) of a row-major `w` × `h` 0/1 mask. */
export function maskRle(mask: Uint8Array, w: number, h: number): number[] {
  const counts: number[] = [];
  let cur = 0;
  let n = 0;
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) {
      const v = mask[y * w + x] ? 1 : 0;
      if (v !== cur) {
        counts.push(n);
        cur = v;
        n = 0;
      }
      n++;
    }
  }
  counts.push(n);
  return counts;
}

/** The row-major 0/1 mask of COCO run lengths of a `w` × `h` crop. */
export function rleMask(counts: readonly number[], w: number, h: number): Uint8Array {
  const out = new Uint8Array(w * h);
  let p = 0;
  counts.forEach((len, k) => {
    if (k % 2 === 1) for (let q = p; q < p + len; q++) out[(q % h) * w + Math.floor(q / h)] = 1;
    p += len;
  });
  return out;
}

/** Decoded instances of one slice → findings on that image; classes the manifest does not name, and empty masks, are left out. */
export function sliceInstanceFindings(
  instances: readonly { label: number; score: number; x0: number; y0: number; x1: number; y1: number; mask: Uint8Array }[],
  at: { slice: number; sopInstanceUid: string },
  labels: Readonly<Record<number, string>>,
  model: ProductRef
): SliceMaskFinding[] {
  const out: SliceMaskFinding[] = [];
  for (const d of instances) {
    const label = labels[d.label];
    if (label === undefined || !(d.x1 > d.x0 && d.y1 > d.y0)) continue;
    const w = d.x1 - d.x0;
    const h = d.y1 - d.y0;
    out.push({
      id: `${at.slice}:${out.length}`,
      image: { kind: 'dicom-instance', sopInstanceUid: at.sopInstanceUid },
      slice: at.slice,
      shape: { kind: 'mask', bbox: { kind: 'box2d', x0: d.x0, y0: d.y0, x1: d.x1, y1: d.y1 }, rle: { size: [h, w], counts: maskRle(d.mask, w, h) } },
      label,
      labelIndex: d.label,
      score: d.score,
      product: productOf(model),
      version: model.sha256,
      source: 'tamias-run',
    });
  }
  return out;
}

/**
 * Instances as a label map on the series shown ([columns, rows, images],
 * i fastest): instance n is value n + 1, the better instance kept where two
 * overlap. Findings must come best first.
 */
export function instanceLabelmap(findings: readonly SliceMaskFinding[], dims: [number, number, number]): Uint16Array {
  const [w, h] = dims;
  const out = new Uint16Array(dims[0] * dims[1] * dims[2]);
  findings.forEach((f, n) => {
    const b = f.shape.bbox;
    const [mh, mw] = f.shape.rle.size;
    const m = rleMask(f.shape.rle.counts, mw, mh);
    const base = f.slice * w * h;
    for (let y = 0; y < mh; y++) {
      for (let x = 0; x < mw; x++) {
        if (!m[y * mw + x]) continue;
        const i = base + (b.y0 + y) * w + b.x0 + x;
        if (out[i] === 0) out[i] = n + 1;
      }
    }
  });
  return out;
}
