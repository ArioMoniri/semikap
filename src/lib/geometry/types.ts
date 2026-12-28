/**
 * Shared geometry types for boxes, points, polygons and masks, in radiology
 * and pathology (#258, decision 3). Types only: validators, converters and
 * the matcher come in later slices (G1, G2).
 *
 * The one coordinate convention:
 * - Coordinates are continuous pixels (2D) or voxel indices (3D) on a named
 *   image, the {@link ImageRef}. They are never normalised, and never
 *   millimetres or micrometres.
 * - The origin is the top-left corner of the top-left pixel (not its centre),
 *   x runs right and y runs down. Pixel (0, 0) covers [0, 1) × [0, 1), so its
 *   centre is (0.5, 0.5). This is the DICOM SCOORD convention; COCO and
 *   QuPath GeoJSON at level 0 follow it in practice.
 * - Boxes are stored as corners (x0, y0, x1, y1), never as x, y, width, height.
 * - Physical units are used only for match tolerances ({@link Tolerance}),
 *   derived from the series spacing or the slide's mpp recorded in the plan.
 *
 * Every importer and every TAMIAS decoder (RF-DETR, the SOLO family) emits
 * exactly these types, so all producers share one matcher, one review queue
 * and one overlay path.
 */

/** A 4×4 matrix in row-major order, 16 numbers. */
export type Affine4x4 = readonly [
  number, number, number, number,
  number, number, number, number,
  number, number, number, number,
  number, number, number, number,
];

/** Where the mpp of a slide came from. */
export type MppSource = 'file' | 'sidecar' | 'manual';

/**
 * The image a shape is drawn on: its coordinate frame.
 *
 * - `dicom-instance`: radiology 2D (DX, MG, one CT or MR slice). `frame` is
 *   the 1-based DICOM frame number of a multi-frame instance; leave it out
 *   for a single-frame one.
 * - `dicom-series`: radiology 3D. Coordinates are continuous voxel indices
 *   (i, j, k) of the named series; `affineIjkToLps` maps the corner-origin
 *   voxel index to patient LPS millimetres.
 * - `image-file`: a PNG, JPEG or NIfTI slice with no DICOM identity, named by
 *   a pseudonymous key (a SHA-256 or the case key).
 * - `slide-level0`: pathology. Level-0 pixels of a named slide as TAMIAS's
 *   own reader sees them, with the microns per pixel along x and y.
 *
 * All identifiers here are pseudonymous keys or DICOM UIDs: they stay on the
 * device and out of logs and file names.
 */
export type ImageRef =
  | { kind: 'dicom-instance'; sopInstanceUid: string; seriesInstanceUid?: string; frame?: number }
  | {
      kind: 'dicom-series';
      seriesInstanceUid: string;
      frameOfReferenceUid?: string;
      affineIjkToLps: Affine4x4;
      /** Voxel counts along i, j, k. */
      dims: readonly [number, number, number];
    }
  | {
      kind: 'image-file';
      imageKey: string;
      /** Width, height in pixels. */
      dims: readonly [number, number];
      /**
       * 0-based index of the image in the exam's series, when the file gives
       * it (the `z` column of a TAMIAS box file): where the viewer opens the
       * finding. Without it the finding goes on the image the viewer shows.
       */
      slice?: number;
    }
  | {
      kind: 'slide-level0';
      slideKey: string;
      /** Width, height of level 0 in pixels. */
      dims: readonly [number, number];
      mppX: number;
      mppY: number;
      mppSource: MppSource;
      /** The reader whose level-0 frame the coordinates are in (decision 3: frames are declared). */
      reader: 'tamias';
    };

/** A 2D box by its corners, x0 < x1 and y0 < y1. Centre tests treat it as closed. */
export interface Box2D {
  kind: 'box2d';
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** A 3D box in voxel indices of a `dicom-series`, i0 < i1, j0 < j1, k0 < k1. */
export interface Box3D {
  kind: 'box3d';
  i0: number;
  j0: number;
  k0: number;
  i1: number;
  j1: number;
  k1: number;
}

/** A point in 2D pixels. */
export interface Point2D {
  kind: 'point';
  x: number;
  y: number;
}

/** A point in 3D voxel indices of a `dicom-series`. */
export interface Point3D {
  kind: 'point3d';
  i: number;
  j: number;
  k: number;
}

/**
 * A polygon in 2D pixels. Each ring is a flat list x0, y0, x1, y1, … and is
 * not closed (the last vertex is not a copy of the first). Ring 0 is the
 * outer boundary; the rest are holes.
 */
export interface Polygon {
  kind: 'polygon';
  rings: Float32Array[];
}

/**
 * A run-length encoded binary mask, COCO-compatible: `size` is [height,
 * width], runs go down the columns (column-major), and the first run counts
 * zeros (it may be 0). `counts` is the plain list of run lengths, or COCO's
 * compressed string form.
 */
export interface Rle {
  size: readonly [number, number];
  counts: number[] | string;
}

/**
 * An instance mask, cropped to its box (SOLO instances, vendor masks). The
 * box is pixel-aligned (whole-number corners) and the RLE's size equals its
 * height and width, so the mask's top-left cell is pixel (bbox.x0, bbox.y0).
 */
export interface Mask {
  kind: 'mask';
  bbox: Box2D;
  rle: Rle;
}

/** A shape, always in its {@link ImageRef}'s pixel or voxel space. */
export type Shape = Box2D | Box3D | Point2D | Point3D | Polygon | Mask;

/** The file formats findings are read from, plus TAMIAS's own decoders. */
export type FindingFormat = 'tamias-json' | 'tamias-csv' | 'coco' | 'geojson' | 'dicom-sr' | 'tamias-decoder';

/** Where a finding came from: enough to find it again, with no file name. */
export interface FindingSource {
  format: FindingFormat;
  /** SHA-256 of the file's bytes (or of the decoder's model file). */
  fileSha256: string;
  /** 0-based row, annotation or feature index in that file. */
  index: number;
}

/** One reference or product finding. */
export interface Finding {
  /** Stable across re-imports of the same file: derived from the source file and index. */
  id: string;
  image: ImageRef;
  shape: Shape;
  label?: string;
  /** The product's score or probability; reference findings have none. */
  score?: number;
  /** Who made it: a product id, or the reference. */
  product: string;
  version: string;
  source: FindingSource;
}

/** Units for a match tolerance: millimetres, micrometres (µm) or pixels. */
export type ToleranceUnit = 'mm' | 'um' | 'px';

/**
 * How close a product finding must be to a reference finding to match, as
 * locked in the plan. mm needs the series spacing, um needs the slide's mpp.
 */
export interface Tolerance {
  value: number;
  unit: ToleranceUnit;
}
