// Public type vocabulary used across the app, workers, and inference layer.

/**
 * Concrete byte buffer alias. We pin the underlying buffer to ArrayBuffer (not
 * SharedArrayBuffer) so values flow into BlobPart, FileSystemWritableFileStream,
 * crypto.subtle.digest, etc. without TypeScript's TS-5.7+ generic narrowing
 * complaints.
 */
export type Bytes = Uint8Array<ArrayBuffer>;

/**
 * Coerce any Uint8Array into a Bytes (ArrayBuffer-backed) by copying when the
 * source is backed by a SharedArrayBuffer. Cheap when already correct.
 */
export function asBytes(input: Uint8Array): Bytes {
  if (input.buffer instanceof ArrayBuffer) {
    return input as Bytes;
  }
  const out = new Uint8Array(new ArrayBuffer(input.byteLength));
  out.set(input);
  return out as Bytes;
}

/**
 * Loose tag for the on-disk format the user picked. Determines which export
 * paths are valid (DICOM-SEG only when the source is DICOM, etc.).
 */
export type SourceFormat = 'dicom' | 'nifti' | 'nrrd' | 'mha' | 'mgz' | 'other';

export function detectSourceFormat(filename: string): SourceFormat {
  const f = filename.toLowerCase();
  if (f.endsWith('.dcm') || f.endsWith('.dicom')) return 'dicom';
  if (f.endsWith('.nii') || f.endsWith('.nii.gz')) return 'nifti';
  if (f.endsWith('.nrrd') || f.endsWith('.nhdr')) return 'nrrd';
  if (f.endsWith('.mha') || f.endsWith('.mhd')) return 'mha';
  if (f.endsWith('.mgz') || f.endsWith('.mgh')) return 'mgz';
  return 'other';
}

export type Modality = 'CT' | 'MR' | 'PT' | 'XR' | 'US' | 'Other';

/**
 * Voxel order a model expects: "native" (the image as stored; default) or a
 * three-letter anatomical axis code such as "RAS" or "LPS". See
 * src/lib/inference/orientation.ts and docs/MODEL_LOADING.md.
 */
export type Orientation = 'native' | 'RAS' | 'LPS' | (string & {});

export type NormalizationSpec =
  | { type: 'window'; level: number; width: number }
  | { type: 'zscore'; mean: number; std: number }
  /** Per-volume z-score (nnU-Net ZScoreNormalization): the volume's own mean and standard deviation, after an optional clip. */
  | { type: 'zscore_volume'; clip?: [number, number] }
  | { type: 'minmax'; min: number; max: number }
  | { type: 'none' };

/**
 * What a sliding-window model's patch holds past the edge of a volume smaller
 * than the patch: a constant in the model's input space (after normalisation;
 * the default is 0, as MONAI and nnU-Net pad), or a copy of the nearest voxel
 * ("edge"). See src/lib/inference/sliding-window.ts and docs/MODEL_LOADING.md.
 */
export type PaddingSpec = { mode: 'constant'; value: number } | { mode: 'edge' };

export type InferenceSpec =
  | { type: 'whole' }
  | {
      type: 'sliding_window';
      patch: [number, number, number];
      overlap: number;
      /** Absent: the constant 0. */
      padding?: PaddingSpec;
    }
  /**
   * A 2D image model (a box detector) run on each slice of the series as
   * shown: the slice, normalised with `normalization` to 0..1, copied to R,
   * G and B, resized to `size` and normalised again with `mean` and `std`
   * (ImageNet by default). See src/lib/boxes/preprocess.ts.
   */
  | {
      type: 'slice';
      /** Model input [width, height] in pixels. */
      inputSize: [number, number];
      resize: 'stretch' | 'letterbox' | 'fit';
      mean: [number, number, number];
      std: [number, number, number];
    };

/**
 * A DETR-family box detector (RF-DETR, Deformable DETR, DETR): per query a box
 * in normalised cx, cy, w, h of the model input and a score per class. No
 * NMS. See src/lib/boxes/detr.ts and docs/MODEL_LOADING.md.
 *   rf-detr, deformable-detr  a sigmoid per class, top-k over queries × classes
 *   detr                      softmax, the last class is "no object", best class per query
 */
export interface DetectionOutputSpec {
  type: 'detection';
  decoder: 'rf-detr' | 'deformable-detr' | 'detr';
  /** Class index → name. Boxes of classes not named here are left out. */
  labels: Record<number, string>;
  colors?: Record<number, string>;
  /** Boxes scoring this or less are left out (0..1). */
  scoreThreshold: number;
  /** At most this many boxes per image (per slice, per tile), before the threshold. */
  topK: number;
  boxFormat: 'cxcywh-normalized';
  /** Output names, when they are not the RF-DETR ones (dets, labels) or the DETR ones (pred_boxes, logits). */
  outputs?: { boxes: string; logits: string };
}

/**
 * A SOLO-family instance segmentation output (SOLO, Decoupled SOLO, SOLOv2),
 * in one of two pinned ONNX layouts. See src/lib/instances/solo.ts and
 * docs/MODEL_LOADING.md.
 */
export interface InstanceSegmentationOutputSpec {
  type: 'instance-segmentation';
  decoder: 'solo' | 'decoupled-solo' | 'solov2';
  /** raw-heads: mmdetection 3.3.0's head outputs; post-processed: masks, scores and labels from the graph. */
  export: 'raw-heads' | 'post-processed';
  /** Class index → name. Instances of classes not named here are left out. */
  labels: Record<number, string>;
  colors?: Record<number, string>;
  /** Grid cells and classes scoring this or less are not candidates (0..1). */
  scoreThreshold: number;
  /** A mask pixel is in when its probability is above this (0..1). */
  maskThreshold: number;
  /** At most this many instances per image. */
  maxInstances: number;
  nms:
    | { type: 'matrix'; kernel: 'gaussian' | 'linear'; sigma: number; preTopK: number; filterThreshold: number }
    | { type: 'mask'; iou: number; preTopK: number };
  /** Grid size per level (raw heads). */
  grids: number[];
  /** Stride per level (raw heads). */
  strides: number[];
}

/** A segmentation output: one channel per label, argmax per voxel. */
export interface SegmentationOutputSpec {
  type: 'segmentation';
  /** Map from output channel index to label name. */
  labels: Record<number, string>;
  /** Optional per-label colors (CSS hex). */
  colors?: Record<number, string>;
}

/** Test-time augmentation. Phase 5: only horizontal-axis flip-and-average. */
export interface TtaSpec {
  /** Whether to flip along each axis and average the predictions. */
  flips: { x?: boolean; y?: boolean; z?: boolean };
}

/** Preferred ONNX execution provider for this model. */
export type PreferredEP = 'auto' | 'webgpu' | 'webnn' | 'wasm';

export interface ModelManifest {
  /** Human-readable name. */
  name: string;
  /** Free-form version string. */
  version: string;
  /** Free-form license identifier (e.g. "Apache-2.0"). */
  license: string;
  /** Modality the model expects. */
  modality: Modality;
  /** Target voxel spacing the input will be resampled to (mm). */
  spacing: [number, number, number];
  /** Voxel order the input is given to the network in (default "native"). */
  orientation: Orientation;
  /** Intensity normalization applied after resampling. */
  normalization: NormalizationSpec;
  /** Patch size or whole-volume strategy. */
  inference: InferenceSpec;
  /** Output kind: a segmentation, or a box detector (with `inference.type` "slice"). */
  output: SegmentationOutputSpec | DetectionOutputSpec | InstanceSegmentationOutputSpec;
  /** Optional preferred execution provider. Defaults to "auto". */
  preferredEP?: PreferredEP;
  /** Optional test-time augmentation. */
  tta?: TtaSpec;
  /** Optional SHA-256 of the .onnx file for verification. */
  sha256?: string;
  /**
   * Present on ensemble manifests (e.g. the 5-fold nnU-Net of the model catalogue). An
   * ensemble has no network of its own: every member is a separate ONNX file sharing this
   * manifest's preprocessing, inference and output settings.
   */
  ensemble?: EnsembleSpec;
}

/**
 * How ensemble members are combined on each sliding-window patch before the Gaussian blend:
 * 'logit-mean' averages the raw outputs (as nnUNetv2_predict does), 'softmax-mean' the
 * per-member (and per-mirror) softmax probabilities.
 */
export type EnsembleAggregation = 'softmax-mean' | 'logit-mean';

export interface EnsembleMember {
  /** Model id; its ONNX file is `<id>.onnx` unless `file` says otherwise. */
  id: string;
  /** File name, when it differs from `<id>.onnx`. */
  file?: string;
  /** SHA-256 of the member's ONNX file (lower-case hex), checked before it is loaded. */
  sha256: string;
}

export interface EnsembleSpec {
  members: EnsembleMember[];
  aggregation: EnsembleAggregation;
  /** 'mirror': flip over every subset of the 3 axes (8 variants), flip each output back, average. */
  tta?: 'mirror';
}

export interface VolumeMetadata {
  dims: [number, number, number];
  spacing: [number, number, number];
  origin: [number, number, number];
  /**
   * Source NIfTI sform/qform rows, when the loader exposed them, expressed as
   * three rows of four floats each (srow_x, srow_y, srow_z). Carries the full
   * voxel→world affine including any RAS axis flips/rotations. When absent we
   * fall back to spacing*identity + origin in the mask writer, which is only
   * correct for axis-aligned RAS volumes — every other case mis-overlays the
   * AI mask in the 3D / MPR view, which is what we hit on CT_AVM.nii.gz.
   */
  srowX?: [number, number, number, number];
  srowY?: [number, number, number, number];
  srowZ?: [number, number, number, number];
  /** Voxel data type as reported by the loader. */
  dtype: 'int16' | 'uint16' | 'int32' | 'float32' | 'uint8';
  modality?: Modality;
}

export interface BackendInfo {
  /** Resolved execution provider. */
  provider: 'webgpu' | 'wasm';
  /** WebGPU adapter info if available. */
  adapter?: {
    vendor: string;
    architecture: string;
    device: string;
    description: string;
  } | undefined;
  /** WASM thread count actually negotiated. */
  wasmThreads?: number | undefined;
  /** True when the page has cross-origin isolation. */
  crossOriginIsolated: boolean;
}

export interface RunResult {
  /** Linearized label map, length = dims[0]*dims[1]*dims[2]. */
  mask: Bytes;
  dims: [number, number, number];
  spacing: [number, number, number];
  origin: [number, number, number];
  /** Map from label index to voxel count. */
  labelCounts: Record<number, number>;
  /** Wall-clock time in ms. */
  elapsedMs: number;
  /** OHIF segmentation the result was written to, when shown in the viewer. */
  segmentationId?: string;
  /**
   * Voxels of the image that had no value (NaN) and were filled as background
   * before the run (#218). Absent when there were none.
   */
  noValueVoxels?: number;
}

// Pathology types live in their own file so the radiology bundle never
// imports geotiff/openseadragon transitively.
export type {
  ColourProfileInfo,
  DisplayRange,
  MppIgnored,
  MppPair,
  PathologyActivation,
  PathologyManifest,
  PathologyNormalization,
  PathologyStainNormalization,
  PathologyROI,
  PathologyRunOutput,
  PickedSlide,
  SlideDisplayWindow,
  SlideFile,
  SlideChannels,
  SlideFocalPlanes,
  SlideAssociatedImages,
  AssociatedImageKind,
  SlidePlanes,
  SlideStackControl,
  StackView,
  ChannelView,
  SlideMetadata,
  TileBitmap,
  TileLoader,
} from './pathology';
export { detectPathologyFormat, isPlausibleMpp, PLAUSIBLE_MPP } from './pathology';
