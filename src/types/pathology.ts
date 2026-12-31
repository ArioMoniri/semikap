// Pathology mode type vocabulary. Whole-slide image (WSI) viewing and
// tile-based ONNX inference use a different model than the Radiology
// volumetric path: there is no fixed grid in physical space, no SForm
// matrix; instead the slide is a 2-D pyramid indexed by `microns per pixel`
// (MPP). All coordinates in this module are in level-0 pixels unless the
// type name says otherwise.

import type { Bytes, DetectionOutputSpec, InstanceSegmentationOutputSpec } from './index';

/** Microns per pixel. The single most important pathology calibration
 *  number: AI models are trained at a specific MPP (commonly 0.25 µm/px
 *  for 40× scans, 0.50 µm/px for 20×) and need to be fed tiles at that
 *  resolution. Stored on the slide for measurement, on the manifest for
 *  inference. */
export type Mpp = number;

/** Microns per pixel on each axis. Most scanners give square pixels, but
 *  not all (#282). */
export interface MppPair {
  x: number;
  y: number;
}

/** Pathology-mode source format. Drives which tile-source loader runs
 *  and what error message to show when the file is unsupported. */
export type PathologyFormat =
  | 'ome-tiff'
  | 'png'
  | 'jpeg'
  | 'tiff'
  | 'svs'
  | 'ndpi'
  | 'scn'
  | 'mrxs'
  | 'czi'
  | 'jp2'
  | 'dicom'
  | 'ome-zarr'
  | 'unknown';

export function detectPathologyFormat(filename: string): PathologyFormat {
  const f = filename.toLowerCase();
  if (f.endsWith('.ome.tif') || f.endsWith('.ome.tiff')) return 'ome-tiff';
  if (f.endsWith('.svs')) return 'svs';
  if (f.endsWith('.ndpi')) return 'ndpi';
  if (f.endsWith('.scn')) return 'scn';
  if (f.endsWith('.mrxs')) return 'mrxs';
  if (f.endsWith('.czi')) return 'czi';
  if (f.endsWith('.jp2') || f.endsWith('.j2k') || f.endsWith('.j2c') || f.endsWith('.jpx')) return 'jp2';
  if (f.endsWith('.dcm') || f.endsWith('.dicom')) return 'dicom';
  if (f.endsWith('.zarr') || f.endsWith('.ome.zarr')) return 'ome-zarr';
  if (f.endsWith('.tif') || f.endsWith('.tiff')) return 'tiff';
  if (f.endsWith('.png')) return 'png';
  if (f.endsWith('.jpg') || f.endsWith('.jpeg')) return 'jpeg';
  return 'unknown';
}

/** Why a resolution read from a slide file was not used. */
export interface MppIgnored {
  /** The value the file gives, in µm/px. */
  x: number;
  y: number;
  reason: 'default-dpi' | 'no-unit' | 'out-of-range';
}

/** Scan resolutions a slide scanner can give, in µm/px. Outside it the value is not a scan resolution. */
export const PLAUSIBLE_MPP = { min: 0.05, max: 20 } as const;

export const isPlausibleMpp = (v: number): boolean =>
  Number.isFinite(v) && v >= PLAUSIBLE_MPP.min && v <= PLAUSIBLE_MPP.max;

/** Calibration metadata extracted from the slide. MPP is the only field
 *  that matters for AI inference; vendor/scanner are surfaced in the UI
 *  for user trust but never drive code paths. */
export interface SlideMetadata {
  /** Slide width at level 0 (pixels). */
  width: number;
  /** Slide height at level 0 (pixels). */
  height: number;
  /** Microns per pixel at level 0. Null when the file has no spacing
   *  metadata — the user is asked to enter it before any measurement
   *  or inference can run. */
  mppX: number | null;
  mppY: number | null;
  /** Number of pyramid levels (1 for non-pyramidal sources). */
  levels: number;
  /** Per-level downsample factor relative to level 0. levels[0] === 1. */
  downsamples: number[];
  /** Per-level (width, height) in pixels. */
  levelDims: Array<[number, number]>;
  /** A resolution the file states but that is not used (#262): only a
   *  default of the program that wrote it (72 or 96 dpi), without an
   *  absolute unit, or outside 0.05 to 20 µm/px. mppX and mppY are then
   *  null and the user is asked for the value. */
  mppIgnored?: MppIgnored;
  /** Vendor / scanner string, if the format exposes one. Display-only. */
  vendor?: string;
  /** The colour profile embedded in the file (TIFF tag 34675), if any (#286). */
  colourProfile?: ColourProfileInfo;
  /** Original file name, for the audit log. */
  sourceName: string;
  /** A DICOM whole-slide image: the UIDs and slide frame of its base level,
   *  for DICOM exports that refer to it (A4). No patient attribute. */
  dicomRef?: {
    studyUid: string;
    seriesUid: string;
    sopInstanceUid: string;
    frameOfReferenceUid: string | null;
    origin?: { x: number; y: number };
    orientation?: number[];
  };
  /** Present only when the file holds more than one channel (#284). */
  channels?: SlideChannels;
  /** Present only when the file holds more than one focal plane (#284). */
  focalPlanes?: SlideFocalPlanes;
}

/** The channels of a slide that has more than one (fluorescence MRXS, CZI,
 *  OME-TIFF, DICOM optical paths). `shown` says which are on screen and given
 *  to a model; the channel panel changes it (stack-view.ts). */
export interface SlideChannels {
  /** Channel names in file order, as the file gives them ("DAPI 02");
   *  "Channel n" when it gives none. */
  names: string[];
  /** 0-based indices of the channels shown: one, or every channel the file
   *  stores together in the colours of one image (3DHISTECH fluorescence),
   *  or the channels the user turned on. */
  shown: number[];
  /** Display colour per channel as the file gives it (sRGB 0..255), null
   *  where it gives none. */
  colours?: Array<[number, number, number] | null>;
}

/** The focal planes of a z-stack (CZI, OME-TIFF, NDPI, DICOM). One plane is
 *  shown, or every plane fused into one image of best focus. */
export interface SlideFocalPlanes {
  count: number;
  /** 0-based index of the plane shown: in Z order for CZI, OME-TIFF and
   *  DICOM, in order of focus depth for NDPI. With `projection` set, the
   *  plane the slide opened with. */
  shown: number;
  /** Set when every plane is fused per pixel into the sharpest one. */
  projection?: 'extended-focus';
}

/** Opens the image of one channel and focal plane of a slide that has
 *  several (A1). The loader returned shows that one image as the file
 *  stores it: greyscale for a channel of its own, colour for a colour plane. */
export interface SlidePlanes {
  /** `channel` indexes meta.channels.names (0 without channels), `plane`
   *  0..focalPlanes.count-1 (0 without planes). */
  open(channel: number, plane: number): Promise<TileLoader>;
  /** False for a channel or plane this reader cannot read (it is listed but
   *  not offered). */
  readable(channel: number, plane: number): boolean;
}

/** An embedded ICC profile, from its header and description tag. */
export interface ColourProfileInfo {
  /** Size of the profile in bytes. */
  bytes: number;
  /** ICC version, for example "2.4" or "4.3". */
  version: string;
  /** Profile class: "scnr" (input device), "mntr" (display), … */
  profileClass: string;
  /** Data colour space: "RGB", "GRAY", "CMYK", … */
  colourSpace: string;
  /** The rendering intent the header names; the slide view converts with it. */
  intent: 'perceptual' | 'relative colorimetric' | 'saturation' | 'absolute colorimetric';
  /** The profile's own description, as text (at most 120 characters). */
  description: string | null;
}

/** Images of a slide file besides the slide itself (A2). A label or macro
 *  image can show a patient name, a number or a barcode. */
export type AssociatedImageKind = 'label' | 'macro' | 'overview' | 'thumbnail';

/** The associated images a file holds. Listing them reads only their tags or
 *  header; their pixels are decoded only by `read`, which the app calls only
 *  while the user has turned the label and macro switch on. Never exported. */
export interface SlideAssociatedImages {
  kinds: AssociatedImageKind[];
  /** Decode one, shrunk to at most `maxSide` pixels on its longer side. */
  read(kind: AssociatedImageKind, maxSide: number): Promise<TileBitmap>;
}

/** How one channel is drawn in the channel view (A1). */
export interface ChannelView {
  /** Name shown in the panel; the user may rename it. Starts as the file's. */
  name: string;
  visible: boolean;
  /** sRGB 0..255. The channel's intensity, after `range`, scales it. */
  colour: [number, number, number];
  /** Intensity window in stored sample values (0..255 for 8-bit channels);
   *  null for the automatic one (the channel's own display window, or the
   *  whole 0..255 of an 8-bit channel). */
  range: DisplayRange | null;
}

/** What a slide with several channels or focal planes shows (A1). */
export interface StackView {
  /** One per channel of meta.channels, in file order; empty without channels. */
  channels: ChannelView[];
  /** The focal plane shown (0-based), or every plane fused at best focus. */
  plane: number | 'extended-focus';
}

/** The view of a slide with several channels or focal planes (A1). Like the
 *  display window, tiles read after `set` resolves use the new view. */
export interface SlideStackControl {
  /** The view the slide opened with. */
  readonly initial: StackView;
  current(): StackView;
  /** Opens what the view needs, then uses it; meta.channels.shown and
   *  meta.focalPlanes follow. Rejects (and keeps the old view) when a
   *  channel or plane cannot be read. */
  set(view: StackView): Promise<void>;
  /** The automatic window and the largest stored value of a channel. */
  channelRange(channel: number): Promise<{ auto: DisplayRange; max: number }>;
  /** False for a channel or plane the reader cannot read. */
  readable(channel: number, plane: number): boolean;
}

/** A single image tile served by a `TileLoader`. RGBA pixels are flat
 *  packed in row-major order. */
export interface TileBitmap {
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
}

/** Intensity window, in stored sample values, mapped to display 0..255. */
export interface DisplayRange {
  low: number;
  high: number;
}

/** Display window of a slide stored with more than 8 bits per sample
 *  (fluorescence, float exports). One window applies to the whole slide
 *  so neighbouring tiles match. */
export interface SlideDisplayWindow {
  /** Computed once per slide from the coarsest pyramid level. */
  readonly auto: DisplayRange;
  current(): DisplayRange;
  /** Tiles read after this call use the new window. */
  set(range: DisplayRange): void;
}

/** Tile-source contract. The OpenSeadragon tile source, the inference
 *  worker and SAM all read pixels through `readRegion`. */
export interface TileLoader {
  meta: SlideMetadata;
  /** Present only for slides with more than 8 bits per sample. */
  display?: SlideDisplayWindow;
  /** Label, macro, overview or thumbnail images the file holds (A2). */
  associated?: SlideAssociatedImages;
  /** Present only for slides with several channels or focal planes whose
   *  reader can open each one (A1). */
  planes?: SlidePlanes;
  /** Present on the loader openSlide returns for such slides: what is shown
   *  (stack-view.ts). */
  stack?: SlideStackControl;
  /** Read a level-0 rectangle resampled to `targetW × targetH`. The loader
   *  picks the stored pyramid level that best matches the downsample.
   *  Parts of the rectangle outside the slide come back transparent.
   *  When `read.signal` is aborted the read may stop early and reject with
   *  an AbortError (the slide view does this for tiles that left the view). */
  readRegion(
    level0X: number,
    level0Y: number,
    level0W: number,
    level0H: number,
    targetW: number,
    targetH: number,
    read?: {
      signal?: AbortSignal;
      /** Display only (#286): convert through the slide's colour profile,
       *  when it has one. Readers without profiles ignore it. Never set for
       *  model input or exports. */
      colourProfile?: boolean;
    }
  ): Promise<TileBitmap>;
  /** Release any GPU/CPU resources. Called when the slide is replaced
   *  or pathology mode is exited. */
  dispose(): void;
}

// ── Pathology manifest ──────────────────────────────────────────────────

/** What kind of output the pathology model produces.
 *  - `segmentation`: per-pixel class map (HoVer-Net-style nuclei mask,
 *    tissue / background, gland boundaries). Stitched into a slide-wide
 *    label image at the model's MPP.
 *  - `classification`: one class per patch (CLAM tumor/normal). The
 *    output overlay is a heatmap, not a mask.
 *  - `detection`: zero or more (x, y, class, score) per patch. Rendered
 *    as points/boxes; not exported as a mask.
 *  - `heatmap`: continuous 0..1 score per patch (e.g. tumor probability).
 *    Stitched into a coarse heatmap. */
export type PathologyOutputKind = 'segmentation' | 'classification' | 'detection' | 'heatmap' | 'instance-segmentation';

export type PathologyNormalization =
  | { type: 'none' }
  /** Subtract `mean` and divide by `std`; channel order RGB. Values are
   *  given on the [0, 1] scale (after dividing pixels by 255). */
  | { type: 'imagenet'; mean: [number, number, number]; std: [number, number, number] }
  /** Min-max scaling to [0, 1] then optional centring on 0.5. */
  | { type: 'minmax'; min: number; max: number };

export type PathologyActivation = 'softmax' | 'sigmoid' | 'none';

/** A manifest's stain normalisation: the method, and the target fit when not the default. */
export interface PathologyStainNormalization {
  method: 'macenko' | 'reinhard';
  /** Macenko: two unit OD vectors (haematoxylin, then eosin) and the 99th percentile of each stain's amount. */
  target?: { vectors: [[number, number, number], [number, number, number]]; maxC: [number, number] } | { mean: [number, number, number]; std: [number, number, number] };
}

export interface PathologyManifest {
  /** Human-readable name. */
  name: string;
  /** Free-form version string. */
  version: string;
  /** Free-form license identifier. */
  license: string;

  // Calibration -----------------------------------------------------------
  /** Microns per pixel the model was trained at. The slide is rescaled
   *  to this MPP before any patch is cropped. */
  mpp: Mpp;
  /** Patch size the model expects, in pixels at `mpp`. */
  patch: [number, number];
  /** Stride between patches, in pixels at `mpp`. Smaller than `patch`
   *  produces overlap; equal to `patch` produces no overlap. */
  stride: [number, number];

  // Pre-processing --------------------------------------------------------
  /** Channel order of the model input. `rgb` is the convention; `bgr`
   *  is needed for some Detectron2 / OpenCV-trained backbones. */
  channelOrder: 'rgb' | 'bgr';
  /** Normalisation applied to each channel after dividing by 255. */
  normalization: PathologyNormalization;
  /** Colour given to the part of an edge patch that lies outside the
   *  slide, before normalisation. Default '#ffffff' (empty glass). */
  padColor?: string;
  /** Stain normalisation of every patch before `normalization` (#391):
   *  fitted once on the run's region and mapped to `target` (default: the
   *  example section's fit). Recorded in the run's provenance. */
  stainNormalization?: PathologyStainNormalization;

  // Output ----------------------------------------------------------------
  /** How raw outputs become probabilities, for classification and heatmap
   *  models: `softmax` over the class axis, `sigmoid` per value, or `none`
   *  when the model already outputs probabilities. Default: `softmax` for
   *  classification, `none` for heatmap (TAMIAS 0.x behaviour). */
  activation?: PathologyActivation;
  output:
    | {
        type: 'segmentation';
        /** Output channels = number of classes. */
        labels: Record<number, string>;
        /** Optional CSS hex per label. */
        colors?: Record<number, string>;
        /** Label drawn transparent on the overlay. Default 0 (background);
         *  null paints every label. */
        transparentLabel?: number | null;
      }
    | {
        type: 'classification';
        labels: Record<number, string>;
        colors?: Record<number, string>;
        /** Default null: every class, including 0, is painted. */
        transparentLabel?: number | null;
      }
    | {
        type: 'heatmap';
        /** Display label (single channel). */
        label: string;
        /** Optional colour for high-probability regions. */
        color?: string;
      }
    | {
        type: 'detection';
        labels: Record<number, string>;
        colors?: Record<number, string>;
      }
    /** A DETR-family box detector (RF-DETR) run on each patch; `patch` is
     *  the model's input size. A box found twice where patches overlap is
     *  merged (`mergeOverlap`). See src/lib/boxes/detr.ts. */
    | (DetectionOutputSpec & {
        /** Two boxes of one class from neighbouring patches are one box when
         *  their overlap covers this share of the smaller (default 0.5). */
        mergeOverlap: number;
      })
    /** A SOLO-family instance segmenter run on each patch; `patch` is the
     *  model's input size. An instance found twice where patches overlap is
     *  merged by its box (`mergeOverlap`). See src/lib/instances/solo.ts. */
    | (InstanceSegmentationOutputSpec & { mergeOverlap: number });

  /** Optional preferred ONNX execution provider. */
  preferredEP?: 'auto' | 'webgpu' | 'webnn' | 'wasm';
  /** Optional SHA-256 of the .onnx file. */
  sha256?: string;

  // Slides with several channels or focal planes (#284) -----------------
  /** The channel the model takes, by name as the slide gives it ("DAPI"
   *  matches "DAPI 02"), or "all" for channels stored together in one
   *  colour image. Without it the model is not run on a multi-channel slide. */
  inputChannel?: string;
  /** The focal plane the model takes (1 = the first), or "any" for any one
   *  plane. Without it the model is not run on a z-stack. */
  inputFocalPlane?: number | 'any';
}

// ── Picked file (mirrors radiology PickedFile, kept separate so the
//    pathology code never depends on the radiology FS layer) ─────────────

/** One file of a slide stored as several files (the MRXS data folder). */
export interface SlideFile {
  /** Path relative to the picked or dropped folder, '/'-separated. */
  path: string;
  bytes: Uint8Array;
}

export interface PickedSlide {
  name: string;
  /** The slide file. For MRXS: Slidedat.ini, which carries the scan's
   *  unique SLIDE_ID, so the slide SHA-256 identifies the scan. */
  bytes: Bytes;
  format: PathologyFormat;
  /** Display-only path hint (browsers don't expose absolute paths). */
  hint: string;
  /** Microns per pixel from a sidecar file (e.g. the example kit). Used
   *  only when the slide itself carries no calibration. */
  mpp?: number;
  /** The other files of a multi-file slide (MRXS: Index.dat, Data*.dat). */
  files?: SlideFile[];
}

// ── Inference outputs ──────────────────────────────────────────────────

export interface PathologyROI {
  /** Region of interest at level 0, in source pixels. */
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PathologyRunOutput {
  /** What kind of output this is — drives how the UI renders it. */
  kind: PathologyOutputKind;
  /** ROI the run covered, level-0 source pixels. */
  roi: PathologyROI;
  /** MPP the result is sampled at on both axes (= manifest.mpp). */
  mpp: Mpp;
  /** Level-0 resolution of the slide the run resampled each axis by. */
  slideMpp?: MppPair;
  /** Result image dimensions at `mpp`. */
  resultWidth: number;
  resultHeight: number;
  /** For segmentation: per-pixel label index (0 .. numClasses-1).
   *  For heatmap: per-pixel score, scaled 0..255 for compact transfer. */
  buffer: Uint8Array;
  /** Buffer value drawn transparent on the overlay: the manifest's
   *  background label for segmentation (default 0), 255 for detection
   *  (no detection), null when every value is a class. A box detector's
   *  buffer holds the box outlines, painted with the class index. */
  transparentLabel: number | null;
  /** For classification / detection: structured per-patch results. For
   *  a box detector: one row per box, its level-0 rectangle, merged across
   *  patches. */
  patches?: Array<{
    /** Top-left of the patch at level 0. */
    x: number;
    y: number;
    /** Patch size at level 0. */
    width: number;
    height: number;
    /** Class index (or -1 for detection without label). */
    label: number;
    score: number;
    /** Classification: the probability of every class, when the model's activation gives them (#374). */
    probs?: number[];
  }>;
  /** For an instance segmenter: each instance, its level-0 box and its
   *  mask at the model's µm/px, cropped to the box and run-length coded
   *  (column-major, starting with a run of 0, as COCO RLE). The box, label
   *  and score are also in `patches`. */
  instances?: Array<{ x0: number; y0: number; x1: number; y1: number; label: number; score: number; mask: { width: number; height: number; counts: number[] } }>;
  /** Slide calibration the run used (µm/px at level 0), added by the UI
   *  so exports record it even if the calibration changes later. */
  calibration?: { x: number; y: number; source: 'file' | 'sidecar' | 'manual' };
  /** The stain normalisation the run applied (#391): method, target and the region's own fit. */
  stainNormalization?: { method: 'macenko' | 'reinhard'; target: unknown; fit: unknown };
  /** ONNX provider that serviced the run. */
  provider: 'webgpu' | 'webnn' | 'wasm' | 'native';
  attempted: string[];
  /** Wall-clock duration in milliseconds. */
  durationMs: number;
}
