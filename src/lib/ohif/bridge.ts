/**
 * Typed bridge from the TAMIAS shell to the OHIF viewer running in a
 * same-origin iframe at /ohif/.
 *
 * OHIF 3.13 exposes its service registry and cornerstone on its window
 * (extensions/cornerstone/src/init.tsx): `services`, `commandsManager`,
 * `extensionManager`, `cornerstone`, `cornerstoneTools`. Everything here goes
 * through those public APIs:
 *   - studies open by in-app navigation to /ohif/<mode>/<dataSource>?…
 *     (local studies: DICOM-JSON manifests served from memory by
 *     ohif/tamias-boot.js; IDC: the `idc` DICOMweb data source),
 *   - volumes are read slice by slice through cornerstone's image loader,
 *   - model output becomes an OHIF labelmap via
 *     segmentationService.createLabelmapForDisplaySet, whose derived images
 *     are then filled and announced with triggerSegmentationDataModified.
 */

import {
  bufferSignature,
  measurementsPart,
  noteSegmentationEdited,
  noteSegmentationsEdited,
  segmentationKey,
  segmentationPart,
  type MarkForWork,
  type WorkPart,
} from '../state/unsaved-work';
import {
  manifestUrlFor,
  annotationSeriesLabel,
  studyTextOf,
  type StudyText,
  annotationsToPrompts,
  assembleVolume,
  buildViewerPath,
  copyLabelSlice,
  gatherLabelSlices,
  hexToRgba,
  looksUndrawn,
  type AnnotationLike,
  type OhifMode,
  type OhifVolume,
  type SegmentSpec,
  type MeasurementValue,
  type VoxelPrompt,
  dropPreviewLabels,
  measurementText,
  measurementValues,
  worldToVoxel,
  boxAnnotations,
  type DrawnBox,
} from './bridge-core';
import type { DicomJsonManifest } from './dicom-json';
import type { Finding } from '../geometry/types';
import { overlayLayers, type LayerStyle, type OverlayLayer } from '../overlays/styles';
import { annotationStyle, imageIndexOf, OVERLAY_UID_PREFIX, planOverlays, type OverlayAt, type OverlayPlan } from './overlays';
import { proxyFailure, type IdcProxyError } from '../idc/proxy-errors';
import { watchWindow } from '../diagnostics/crash-log';
import { OfflineAssetsError } from '../offline/assets';
import type { ViewerStartDiagnostics, ViewerStartProgress } from './viewer-start';
// The DICOM writers (dcmjs) load on first use, not with the shell (#160).
import type { LocalStudy, LocalStudyFile } from './local-study';
import type { ConvertModality } from './nifti-to-dicom';
import {
  checkPlaneWrite,
  netChangedVoxels,
  normalAxis,
  planeFromCamera,
  readPlaneFromSlices,
  replayChanges,
  VoxelChangeLog,
  writePlaneIntoSlices,
  type LabelSlices,
  type PlaneRef,
  type PlaneWriteMode,
  type ViewPlane,
  type VoxelAxis,
} from './planes';
import { geometryFromImagePlanes, sliceSpacingWarning, type ImagePlane, type Vec3, type VolumeGeometry } from './geometry';
import { resetToolsAfterMpr } from './mpr-tools';
import { nextTask } from './next-task';
import { createPixelReader, type PixelReader } from './canvas-read';
import { applySegmentOrigins, lo, SegmentProvenance, type SegmentAlgorithm, type SegmentOrigin } from './seg-provenance';
import type { SegmentLabelRef } from '../labels/dicom';
import type { LabelList } from '../labels/lists';
import type { LabelSchema } from '../labels/schema';
import { dicomSegSaveOptions, dicomSegTypeOf, type DicomSegType } from '../export/dicom-seg-type';
import { maxOf } from '../stats/extent';

/* ----------------------------- OHIF surface ------------------------------ */

interface PubSub {
  EVENTS: Record<string, string>;
  subscribe(event: string, cb: (payload: unknown) => void): { unsubscribe(): void };
}

export interface OhifDisplaySet {
  displaySetInstanceUID: string;
  StudyInstanceUID: string;
  SeriesInstanceUID: string;
  SeriesDescription?: string;
  SeriesNumber?: number | string;
  Modality?: string;
  imageIds?: string[];
  isReconstructable?: boolean;
  /** Metadata of the series' first instance (SEG: its SegmentSequence). */
  instance?: Record<string, unknown>;
}

interface OhifSegment {
  segmentIndex?: number;
  label?: string;
  /** The segment OHIF's own tools paint with. */
  active?: boolean;
  /** Cornerstone's lock: a brush or eraser leaves the segment's voxels as they are. */
  locked?: boolean;
  /** OHIF's statistics of the segment; `center` once it has computed one. */
  cachedStats?: { center?: unknown; namedStats?: { center?: unknown } };
}

export interface OhifSegmentation {
  segmentationId: string;
  label?: string;
  segments: Record<string, OhifSegment | undefined>;
  representationData: {
    Labelmap?: {
      imageIds?: string[];
      referencedImageIds?: string[];
      volumeId?: string;
      /** OHIF 3.13 can keep overlapping segments in further labelmaps; `imageIds` is the primary one. */
      primaryLabelmapId?: string;
      /** By segment index: the labelmap that holds the segment, and the value it is stored as. */
      segmentBindings?: Record<string, { labelmapId?: string; labelValue?: number } | undefined>;
    };
  };
}

interface CsImage {
  getPixelData(): ArrayLike<number>;
  rows?: number;
  columns?: number;
  rowPixelSpacing?: number;
  columnPixelSpacing?: number;
  slope?: number;
  intercept?: number;
  preScale?: { scaled?: boolean };
  voxelManager?: { getScalarData(): { [i: number]: number; length: number } };
}

/** The part of OHIF's DICOMweb data source used to add series to an open study. */
interface OhifDataSource {
  retrieve?: {
    series?: { metadata?(opts: { StudyInstanceUID: string; filters?: { seriesInstanceUID?: string[] } }): Promise<unknown> };
  };
  /** Forget the study's cached metadata request (OHIF keys it `<data source name>:<StudyInstanceUID>`). */
  deleteStudyMetadataPromise?(key: string): void;
}

export interface OhifWindowLike {
  services?: {
    displaySetService: PubSub & {
      getDisplaySetByUID(uid: string): OhifDisplaySet | undefined;
      getActiveDisplaySets(): OhifDisplaySet[];
    };
    viewportGridService: PubSub & {
      getActiveViewportId(): string;
      getDisplaySetsUIDsForViewport(viewportId: string): string[] | undefined;
      setDisplaySetsForViewport?(opts: { viewportId: string; displaySetInstanceUIDs: string[] }): void;
      /** The grid as OHIF holds it: `viewports` by viewport id. */
      getState?(): { viewports?: Map<string, unknown> | Record<string, unknown> } | undefined;
    };
    segmentationService: PubSub & {
      createLabelmapForDisplaySet(
        ds: OhifDisplaySet,
        options: { label?: string; segments?: Record<number, { label: string; active?: boolean }>; segmentationId?: string }
      ): Promise<string>;
      addSegmentationRepresentation(viewportId: string, opts: { segmentationId: string }): Promise<void>;
      getSegmentation(id: string): OhifSegmentation | undefined;
      getSegmentations(): OhifSegmentation[];
      /** The segmentations a viewport shows. */
      getSegmentationRepresentations?(viewportId: string): Array<{ segmentationId: string }>;
      setSegmentColor(viewportId: string, segmentationId: string, index: number, color: number[]): void;
      setActiveSegmentation?(viewportId: string, segmentationId: string): void;
      /** The segmentation a viewport's brush paints into. */
      getActiveSegmentation?(viewportId: string): OhifSegmentation | null | undefined;
      getViewportIdsWithSegmentation?(segmentationId: string): string[];
      /** Adds a segment and makes it the active one. `color` is RGBA, 0 to 255. */
      addSegment?(segmentationId: string, config?: { segmentIndex?: number; label?: string; color?: number[]; isLocked?: boolean }): void;
      setActiveSegment?(segmentationId: string, segmentIndex: number): void;
      setSegmentLocked?(segmentationId: string, segmentIndex: number, isLocked: boolean): void;
      /** Renames a segment, as a rename in OHIF's segmentation panel does. */
      setSegmentLabel?(segmentationId: string, segmentIndex: number, label: string): void;
      /**
       * What OHIF's segmentation panel calls to delete a segment. Pushes a step
       * on the undo history unless `skipRecordingHistory`.
       */
      removeSegment?(segmentationId: string, segmentIndex: number, options?: { skipRecordingHistory?: boolean }): void;
      /** Removes a segmentation and its representations from every viewport. */
      remove?(segmentationId: string): void;
      jumpToSegmentCenter?(
        segmentationId: string,
        segmentIndex: number,
        viewportId?: string,
        highlightAlpha?: number,
        highlightSegment?: boolean
      ): void;
    };
    measurementService?: PubSub & {
      getMeasurements(): Array<Record<string, unknown>>;
      /** Takes a measurement out of the viewer (its mark too), as the measurement panel's Delete does. */
      remove?(measurementUID: string): void;
    };
    cornerstoneViewportService?: Partial<PubSub> & {
      /** What a viewport was last mounted with (`getViewportData().data`: its display sets). */
      getViewportInfo?(viewportId: string): { getViewportData?(): unknown } | undefined;
      getCornerstoneViewport(
        viewportId: string
      ):
        | {
            element?: HTMLElement;
            /** 'stack', or 'orthographic' for a volume (MPR) viewport. */
            type?: string;
            renderingEngineId?: string;
            getCurrentImageId?(): string | undefined;
            getCurrentImageIdIndex?(): number;
            getImageIds?(): string[];
            setImageIdIndex?(index: number): unknown;
            getCamera?(): { viewPlaneNormal?: number[]; focalPoint?: number[] };
            setCamera?(camera: object): void;
            render?(): void;
            /** The on-screen canvas cornerstone draws into. */
            canvas?: { width: number; height: number; getContext(type: '2d'): { getImageData(x: number, y: number, w: number, h: number): { data: ArrayLike<number> } } | null };
            /** The image the viewport has loaded for its current slice. */
            csImage?: CsImage & { imageId?: string; color?: boolean; rgba?: boolean };
            getProperties?(): { voiRange?: { lower: number; upper: number }; invert?: boolean };
            setProperties?(props: { voiRange?: { lower: number; upper: number } }): void;
            render?(): void;
          }
        | undefined;
    };
    uiNotificationService?: { show(opts: { title: string; message: string; type?: string }): void };
  };
  commandsManager?: { runCommand(name: string, args?: Record<string, unknown>): unknown };
  /** OHIF's extension manager: the data source of the open route. */
  extensionManager?: {
    getActiveDataSource?(): Array<OhifDataSource | undefined> | undefined;
    getDataSources?(name: string): Array<OhifDataSource | undefined> | undefined;
  };
  cornerstone?: {
    metaData: { get(type: string, imageId: string): unknown };
    imageLoader: { loadAndCacheImage(imageId: string): Promise<CsImage> };
    cache: {
      getImage(imageId: string): CsImage | undefined;
      getVolume?(id: string): { voxelManager?: { getCompleteScalarDataArray(): ArrayLike<number> } } | undefined;
      removeImageLoadObject?(imageId: string, opts?: { force?: boolean }): void;
    };
    /** Event names cornerstone dispatches on a viewport's element. */
    Enums?: { Events?: Record<string, string | undefined> };
    /** Where cornerstone (and its tools) announce events of no one viewport, a tool made active among them. */
    eventTarget?: { addEventListener(type: string, listener: (e: Event) => void): void };
    utilities?: {
      jumpToSlice?(element: HTMLElement, opts: { imageIndex: number }): Promise<void> | void;
      /** The undo history OHIF's undo and redo commands work on (cornerstone's DefaultHistoryMemo). */
      HistoryMemo?: {
        DefaultHistoryMemo?: {
          push(memo: HistoryMemoItem): unknown;
          readonly canUndo?: boolean;
          readonly canRedo?: boolean;
          undo?(items?: number): void;
          redo?(items?: number): void;
        };
      };
    };
  };
  cornerstoneTools?: {
    segmentation: { triggerSegmentationEvents: { triggerSegmentationDataModified(id: string): void } };
    annotation: {
      state: {
        getAllAnnotations(): AnnotationLike[];
        removeAnnotation?(annotationUID: string): void;
        /** Add an annotation to the group of a frame of reference (or an element). */
        addAnnotation?(annotation: Record<string, unknown>, group: unknown): string;
        /**
         * The store behind addAnnotation and removeAnnotation. Its own add and
         * remove send no annotation events, so OHIF's measurement service
         * never sees what goes through them (read-only overlays).
         */
        getAnnotationManager?(): {
          addAnnotation(annotation: Record<string, unknown>, groupKey?: string): void;
          removeAnnotation(annotationUID: string): void;
          getGroupKey?(element: HTMLElement): string | undefined;
        };
      };
      /** Locked annotations cannot be moved or edited in the viewer. */
      locking?: { setAnnotationLocked?(annotationUID: string, locked?: boolean): void };
      /** Per-annotation drawing styles (`textBoxVisibility` and the like). */
      config?: { style?: { setAnnotationStyles?(annotationUID: string, styles: Record<string, unknown>): void } };
    };
    /** The tool groups, to see whether a brush stroke is in progress (see OhifBridge.strokeInProgress). */
    ToolGroupManager?: {
      getAllToolGroups?(): Array<{ _toolInstances?: Record<string, unknown> } | undefined>;
      getToolGroupForViewport?(
        viewportId: string,
        renderingEngineId?: string
      ): { _toolInstances?: Record<string, unknown>; getActivePrimaryMouseButtonTool?(): string | undefined } | undefined;
    };
    Enums?: { Events?: Record<string, string | undefined> };
  };
  history: { pushState(data: unknown, unused: string, url: string): void };
  location: { origin: string; pathname: string; search: string; replace?(url: string): void };
  dispatchEvent(e: Event): boolean;
  addEventListener?(type: string, listener: (e: Event) => void, capture?: boolean): void;
  removeEventListener?(type: string, listener: (e: Event) => void, capture?: boolean): void;
  performance?: { timeOrigin: number; getEntriesByType?(type: string): unknown[] };
  /** Paused in a background tab, as cornerstone's drawing is. */
  requestAnimationFrame?(callback: () => void): unknown;
  document?: {
    visibilityState?: string;
    readyState?: string;
    querySelectorAll?(selector: string): ArrayLike<{ src?: string }>;
    addEventListener?(type: string, listener: (e: Event) => void, capture?: boolean): void;
  };
  focus?(): void;
  console?: { error(...args: unknown[]): void };
  PopStateEvent?: typeof PopStateEvent;
  /**
   * StudyInstanceUIDs this OHIF document has loaded from local manifests
   * (set by the bridge; a new document starts without it).
   */
  __tamiasStudies?: string[];
  /** Failed requests to the IDC image proxy (ohif/tamias-boot.js): HTTP status, 0 = network error. */
  __tamiasHttpErrors?: Array<{ status: number; at: number }>;
  /** Set by ohif/tamias-boot.js, the document's first script: it ran. */
  __tamiasBoot?: boolean;
  /** Viewer scripts and stylesheets of this document that failed to load (ohif/tamias-boot.js). */
  __tamiasAssetFailures?: Array<{ url: string; at: number }>;
  /** Set by tamias-boot.js when the document lost a WebGL context (#190 diagnostics). */
  __tamiasWebglLost?: boolean;
  /**
   * Ids of the segmentations in this viewer document that are a tool's
   * working layer (see WriteLabelmapInput.scratch). Kept with the document,
   * so every bridge on it agrees and a restart forgets them with their ids.
   */
  __tamiasScratch?: Set<string>;
  /**
   * Segments a person deleted (OHIF's removeSegment, which the panel's Delete
   * calls), by segmentation: never put back by the bridge. Kept with the
   * document, so every bridge agrees.
   */
  __tamiasRemovedSegments?: Map<string, Set<number>>;
  /**
   * The segmentations made for a person's brush when only a preview was
   * there (#186): those being made (by preview id) and how each looked when
   * made (all empty), by id. Kept with the document, so every bridge on it
   * agrees and none makes a second one.
   */
  __tamiasBrush?: { making: Map<string, Promise<boolean>>; blank: Map<string, string | null>; guarded?: boolean;
    /** The bridge that acts for the brush, and what it does on a labelmap tool made active and on a press in a viewport (true: held back). */
    owner?: object;
    onToolActivated?: () => void;
    onPress?: (viewportId: string) => boolean;
  };
  /** Above 0 while a bridge itself removes a segment (not a person's deletion). */
  __tamiasBridgeRemoving?: number;
  /** Set on the viewer's window once the bridge listens to its errors; a reload of the frame starts without it. */
  __tamiasErrorsWatched?: boolean;
  setTimeout?(callback: () => void, ms?: number): unknown;
}

/** An entry of cornerstone's undo history: taken back with `restoreMemo(true)`, made again with `restoreMemo(false)`. */
export interface HistoryMemoItem {
  id: string;
  operationType: string;
  segmentationId?: string;
  restoreMemo(undo?: boolean): void;
}

/** Registry the boot shim reads manifests from (lives on the shell window). */
export interface TamiasOhifRegistry {
  manifests: Map<string, string>;
}

/* ------------------------------ Bridge types ----------------------------- */

export type { SegmentSpec };

export interface WriteLabelmapInput {
  labels: ArrayLike<number>;
  dims: Vec3;
  segments: SegmentSpec[];
  /** Segmentation name shown in OHIF's panel (and the DICOM-SEG's SeriesDescription). */
  name: string;
  /**
   * What made it (a model, an interactive tool): written into the
   * DICOM-SEG's Segment Algorithm Name and Identification Sequence. Leave it
   * out for masks a person drew; those export as MANUAL.
   */
  algorithm?: SegmentAlgorithm;
  /** Defaults to the active viewport's display set. */
  displaySetInstanceUID?: string;
  /**
   * A working layer of a tool (a live preview), not a result. A scratch
   * segmentation is drawn like any other but is left out of
   * {@link OhifBridge.listSegmentations} (and so of the app's lists, counts,
   * the Export step and the close-study warning) unless asked for;
   * {@link OhifBridge.readSegmentation} and {@link OhifBridge.dicomSegBytes}
   * refuse it; plane writes into it are not put on the undo history. Remove
   * it with {@link OhifBridge.removeSegmentation}.
   *
   * In OHIF's own panel it is always named "Preview (not saved)" (`name` is
   * not used), its segments are locked (a person's brush or eraser in another
   * segment leaves its voxels alone; the bridge's own writes still land), and
   * a viewport that shows a person's segmentation keeps painting into that
   * one: OHIF making the preview the active segmentation (on showing it, or a
   * click on it in the panel) is undone. OHIF's own SEG download of it is not
   * blocked.
   */
  scratch?: boolean;
  /**
   * Made with no segment (`segments` is not used): the first plane write
   * into it adds one, inside that write's undo step, so undoing it leaves no
   * empty segment behind (SAM annotate's working segmentation, #153). OHIF
   * always makes a segmentation with a segment; the bridge takes it out at
   * once, before anyone is told.
   */
  empty?: boolean;
}

export interface SegmentationSummary {
  segmentationId: string;
  label: string;
  segments: { index: number; label: string }[];
  displaySetInstanceUID: string | null;
  /** Present (true) on a tool's working layer, listed only with `includeScratch` (see {@link WriteLabelmapInput.scratch}). */
  scratch?: true;
}

/** Which viewport a slice call is about. */
export interface ViewportOption {
  /**
   * A viewport id of the grid ('default' for one viewport; 'mpr-axial',
   * 'mpr-sagittal', 'mpr-coronal' in the three-plane layout). Without it the
   * active viewport, read once OHIF has applied a change of the active
   * viewport made just before the call.
   */
  viewportId?: string;
}

/** Where {@link OhifBridge.goToSlice} put a viewport. */
export interface SliceTarget {
  /** The slice now shown: a plane index of the series' voxel grid along `axis` (bridge numbering). */
  index: number;
  /** Voxel axis the viewport looks along (2 for a stack or an axial view). */
  axis: VoxelAxis;
  /** True when the requested slice was outside the series and the nearest end is shown instead. */
  clamped: boolean;
  /** The viewport that moved. */
  viewportId: string;
}

/**
 * A slice as the viewer shows its number to the reader, in the viewport's
 * overlay: "I: 29 (126/154)", or "116/256" on a reformatted view.
 */
export interface ReaderSliceNumber {
  /** The viewer's own slice number in that viewport, from 1 ("126" of "126/154"). */
  position: number;
  /** Slices in that direction ("154" of "126/154"). */
  count: number;
  /** DICOM Instance Number of the image, when the slice is an image of the series (axial here). */
  instanceNumber?: number;
  /** As the overlay writes it. */
  text: string;
}

/** The slice a viewport shows (see {@link OhifBridge.getSliceInfo}). */
export interface SliceInfo {
  viewportId: string;
  /** Voxel axis the viewport looks along. */
  axis: VoxelAxis;
  orientation: ViewPlane['orientation'];
  /** Bridge numbering: the plane of the series' voxel grid, from 0. */
  index: number;
  /** Planes along `axis`. */
  count: number;
  /** What the reader sees for it. */
  reader: ReaderSliceNumber;
}

/** One plane of a write: where, and the mask for it. */
export interface PlaneMask {
  /** A plane of the series' voxel grid: axis 0, 1 or 2 and a whole index inside the grid. */
  plane: PlaneRef;
  /** The plane's image row by row (planeSize in planes.ts gives its size): 1 inside, 0 outside, nothing else. */
  mask: ArrayLike<number>;
}

/** What every plane write takes, whatever the planes. */
interface PlaneWriteOptions {
  /** An id from {@link OhifBridge.listSegmentations} of the viewer as it is now (ids change when the viewer restarts). */
  segmentationId: string;
  /** Label value to write: the segment's index, 1 or more. A value that is not a segment yet adds one. */
  segmentValue: number;
  /** See {@link PlaneWriteMode}: add to the label without erasing anything, or make the label exactly the mask. */
  mode: PlaneWriteMode;
  /**
   * Name and colour (CSS hex) of the segment when `segmentValue` adds one;
   * `labelListId` and `labelValue` as in {@link SegmentSpec}. Ignored when
   * the segment exists. Without it the viewer names and colours the segment.
   */
  segment?: Pick<SegmentSpec, 'label' | 'color' | 'labelListId' | 'labelValue'>;
  /**
   * What made the mask, when it was not a person drawing: `semiautomatic`
   * for a tool a person steered (click segmentation, carrying a mask to the
   * next slices), `automatic` for a model on its own. The segment is then
   * reported that way by {@link OhifBridge.segmentOrigins} and in the
   * DICOM-SEG, after anything that wrote into it before (a model stays its
   * first algorithm), and as SEMIAUTOMATIC with `edited` when it holds a
   * person's voxels too. Leave it out for a preview or a hand-drawn mask:
   * the change then counts as a person's.
   */
  origin?: 'semiautomatic' | 'automatic';
  /** Name and version of that tool or model, for the DICOM-SEG. */
  algorithm?: Pick<SegmentAlgorithm, 'name' | 'version' | 'family'>;
  /**
   * Any text: given back in the result and in the `segmentations-changed`
   * event of this write, so a subscriber can tell its own write from
   * somebody else's change. One is made up when left out.
   */
  token?: string;
}

export interface WritePlaneInput extends PlaneWriteOptions, PlaneMask {}

export interface WritePlanesInput extends PlaneWriteOptions {
  /** The planes, written in this order (where they cross, a later plane writes over an earlier one). */
  planes: readonly PlaneMask[];
}

export interface WritePlaneResult {
  /** The id written into: always the one passed in. */
  segmentationId: string;
  /** Voxels whose label is different now (0: nothing was written and nobody was told). */
  changedVoxels: number;
  /** True when `segmentValue` was not a segment before and one was added. */
  addedSegment: boolean;
  /** The token of this write, as passed in or made up; also in its `segmentations-changed` event. */
  token: string;
  /**
   * True when the write is on the viewer's undo history (one step, in order
   * with the person's brush strokes). False when nothing changed, for a
   * scratch segmentation, or when this viewer has no undo history.
   */
  undoable: boolean;
}

export interface WritePlanesResult extends WritePlaneResult {
  /** Voxels each plane changed when it was written, in the order given (where planes cross, a voxel can count in two). */
  perPlane: number[];
}

export interface ReadSegmentationResult extends VolumeGeometry {
  labels: Uint8Array | Uint16Array;
  segments: { index: number; label: string }[];
  displaySetInstanceUID: string;
  seriesInstanceUID: string;
}

/** One measurement in the viewer, as {@link OhifBridge.listMeasurements} reports it. */
export interface MeasurementSummary {
  /** The viewer's own id for the mark (random, not a DICOM identifier). */
  uid: string;
  toolName: string;
  label: string;
  /** The value text the viewer shows next to the mark, on one line; long raw decimals rounded (see tidyMeasurementLine). */
  text: string;
  /** The viewer's second line (series and image number), when it keeps one. */
  secondary?: string[];
  /**
   * The plane the mark is on, counted along that plane's axis of the series
   * grid (bridge numbering): for a mark on a slice of the series, the same
   * number {@link OhifBridge.getCurrentSliceIndex} gives when that slice is shown.
   */
  sliceIndex?: number;
  /** Anatomical name of that plane; `oblique` when the view was tilted against the grid. */
  plane?: ViewPlane['orientation'] | 'oblique';
  /** The number the viewer shows the reader for that slice (see {@link OhifBridge.readerSliceNumber}). */
  readerSlice?: ReaderSliceNumber;
  /** Numbers behind the text; empty when the viewer has worked out none. */
  values?: MeasurementValue[];
}

/**
 * Who made a segmentation change: the bridge itself (a write or a removal
 * through it, with the call's `token`), or the viewer (a person's brush,
 * undo, a model run through OHIF, a loaded SEG).
 */
export type ChangeSource = 'bridge' | 'viewer';

export type BridgeEvent =
  | {
      type: 'segmentations-changed';
      source: ChangeSource;
      /** The token of the bridge call that made the change. */
      token?: string;
      /** The segmentation that changed, when the viewer names one. */
      segmentationId?: string;
    }
  | { type: 'measurements-changed' }
  | { type: 'active-display-set-changed' }
  | { type: 'display-sets-added' }
  /**
   * The active viewport shows another slice (scrolled, jumped, or another
   * viewport became active): once per change, not per redraw. `index` and
   * `axis` are a plane of the series' voxel grid (bridge numbering), as
   * {@link OhifBridge.getViewPlane} gives it and {@link OhifBridge.goToSlice}
   * takes it. Not sent while the view is oblique. Moves made faster than the
   * viewer draws are reported as one change, to the slice that ends up shown.
   */
  | { type: 'slice-changed'; index: number; axis: VoxelAxis; viewportId: string };

/** A segmentation id the viewer does not have (any more). */
const SEGMENTATION_GONE = 'The viewer no longer has this segmentation (it was removed, or the study was opened again).';

/** What a viewport shows, in bridge numbering (see the slices section of OhifBridge). */
interface ViewSlice extends ViewPlane {
  viewportId: string;
  ds: OhifDisplaySet | null;
  count: number;
  /** The viewport counts its slices against the voxel axis. */
  mirrored: boolean;
  /** The viewport's own slice index (from 0). */
  position: number;
  /** The images a volume viewport lists, in the order its overlay takes Instance Numbers from them. */
  volumeImageIds?: string[];
}

/** Cosine between a view direction and voxel axis `axis` of the grid (negative: they point opposite ways). */
function alongAxis(g: VolumeGeometry, axis: VoxelAxis, normal: readonly number[]): number {
  const a = axis * 3;
  return normal[0]! * g.direction[a]! + normal[1]! * g.direction[a + 1]! + normal[2]! * g.direction[a + 2]!;
}

/** Anatomical name of a series' own slices (the plane a stack viewport shows). */
function stackOrientation(g: VolumeGeometry): ViewPlane['orientation'] {
  return normalAxis(g, g.direction.slice(6, 9))?.orientation ?? 'axial';
}

/** A fresh random id (a write's token, a scratch segmentation's id). */
function randomId(): string {
  const c = (globalThis as { crypto?: { randomUUID?(): string } }).crypto;
  return c?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

/** Why a scratch segmentation cannot be exported or read whole. */
const SCRATCH_REFUSED = "This is a tool's working layer (a preview), not a result: it cannot be exported or read as a segmentation. Keep the result in a segmentation of your own first.";

/** How long after a bridge write OHIF's own echo of it (new segment statistics) is held back. */
const ECHO_WINDOW_MS = 10_000;

/** How long a write into a person's segmentation waits for a brush stroke in progress to end. */
const STROKE_WAIT_MS = 15_000;
const STROKE_REFUSED = 'A brush stroke in the viewer has not ended; nothing was written. Try again when the stroke is done.';

/** The name of the segmentation made for a person's brush when only a preview was there (#186). */
const BRUSH_SEGMENTATION_NAME = 'Segmentation';
/** Shown when that segmentation could not be made: the stroke was not painted. */
const BRUSH_REFUSED = 'The brush does not paint into a preview. Add a segmentation in the panel, then paint.';
/** Shown after a stroke was held back while that segmentation was being made. */
const BRUSH_READY = 'Made a segmentation for the brush: paint again.';
/**
 * Labelmap tools of OHIF 3.13 without getOperationData that still write
 * into the active segmentation: one-click segment and the contour edit.
 */
const LABELMAP_TOOLS_WITHOUT_OPERATION_DATA = new Set(['ClickSegment', 'LabelMapEditWithContour']);

/** The name every scratch layer has in OHIF's own panel, whatever the tool asked for. */
const SCRATCH_NAME = 'Preview (not saved)';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A segment a plane write added: enough to take it out on undo and put it back on redo. */
interface AddedSegment {
  value: number;
  label?: string;
  color?: number[];
  scratch: boolean;
  /**
   * The value was a segment the person had deleted (OHIF left its voxels
   * behind): undo takes the segment out again, whatever voxels hold the
   * value then, and the value is the person's deletion again (#186).
   */
  reAdded?: boolean;
}

/** True when any voxel of a label volume kept as one array per slice holds `value`. */
function holdsValue(slices: LabelSlices, value: number): boolean {
  for (const slice of slices) {
    if (!slice) continue;
    for (let i = 0; i < slice.length; i++) if (slice[i] === value) return true;
  }
  return false;
}

/** Set every voxel of `value` to 0, logging each change; returns how many. */
function clearValue(slices: LabelSlices, dims: Vec3, value: number, log: VoxelChangeLog): number {
  const per = dims[0] * dims[1];
  let n = 0;
  slices.forEach((slice, k) => {
    if (!slice) return;
    const target = slice as { [i: number]: number; length: number };
    for (let i = 0; i < target.length && i < per; i++) {
      if (target[i] !== value) continue;
      target[i] = 0;
      log.push(k * per + i, value, 0);
      n++;
    }
  });
  return n;
}

/** Modalities OHIF shows on top of an image series, never by themselves. */
const OVERLAY_MODALITIES = new Set(['SEG', 'RTSTRUCT', 'SR', 'KO', 'PR']);
/** Annotation series TAMIAS shows on their image series right after an open. */
const SHOWN_ON_IMAGES = new Set(['SEG', 'RTSTRUCT']);

/** `Name: message` of an error from any realm (iframe errors fail instanceof). */
function errorText(x: unknown): string {
  if (typeof x === 'string') return x;
  if (x && typeof x === 'object' && 'message' in x) {
    const e = x as { name?: unknown; message?: unknown };
    return `${typeof e.name === 'string' ? e.name : 'Error'}: ${String(e.message)}`;
  }
  return '';
}

/**
 * Name a DICOM-SEG OHIF generated: SeriesDescription from the segmentation
 * label (dcmjs writes "Research Derived series"), and each segment's origin
 * (AUTOMATIC, SEMIAUTOMATIC or MANUAL, with the algorithm's name and version).
 */
function nameSegDataset(dataset: Record<string, unknown>, label: string | undefined, origins: ReadonlyMap<number, SegmentOrigin>): void {
  if (label?.trim()) dataset.SeriesDescription = lo(label);
  applySegmentOrigins(dataset, origins);
}

/** Where the viewer document lives (ohif/app-config.js routerBasename). */
const OHIF_ROOT = '/ohif/';
/** The data source of IDC studies (ohif/app-config.js). */
const IDC_DATA_SOURCE = 'idc';

/**
 * A part of the viewer loaded on demand is still arriving (#190). OHIF's
 * webpack loader adds a script element for each part (`<name>.bundle.<hash>.js`,
 * with only nonce and src: no data-webpack attribute) and removes it once the
 * part has arrived or failed. The document's own scripts (tamias-boot.js,
 * app-config.js, app.bundle) stay in the page and are not counted.
 */
function lazyPartPending(doc: { querySelectorAll?(selector: string): ArrayLike<{ src?: string }> } | undefined): boolean {
  const scripts = Array.from(doc?.querySelectorAll?.('script[src]') ?? []);
  return scripts.some((el) => {
    const src = el.src ?? '';
    return src.includes(OHIF_ROOT) && /\/(?!app\.bundle\.)[\w-]+\.bundle\.\w+\.js(\?|$)/.test(src);
  });
}

/** A wait for the viewer (Run, for one) while the viewer shows it did not start (#190). */
export const VIEWER_DID_NOT_START = 'The viewer did not start. Press Try again in the viewer, then try once more.';

/** A lazily loaded part of the viewer (webpack chunk) that could not be fetched. */
const CHUNK_FAILED = /ChunkLoadError|Loading (CSS )?chunk \S+ failed/i;

/** An open that a newer open replaced before it finished. */
class SupersededOpenError extends Error {
  constructor() {
    super('This open was superseded by a newer one');
    this.name = 'SupersededOpenError';
  }
}

export function isSupersededOpen(e: unknown): boolean {
  return e instanceof SupersededOpenError;
}

/** Errors of opens that failed after the viewer restarted: the previous study is gone from it too. */
const lostStudies = new WeakSet<object>();

/** Mark `e` as the failure of an open after the viewer restarted (see {@link lostStudy}). */
export function markLostStudy(e: unknown): Error {
  const err = e instanceof Object ? (e as Error) : new Error(String(e));
  lostStudies.add(err);
  return err;
}

/** The open failed after the viewer let go of the previous study, so nothing is open any more. */
export function lostStudy(e: unknown): boolean {
  return e instanceof Object && lostStudies.has(e);
}

/** An opened study the viewer did not draw, even in a fresh viewer document (#112). */
export class NotDrawnError extends Error {
  constructor() {
    super('The viewer loaded the study but did not draw it, even after restarting. Open it again, or reload the page.');
    this.name = 'NotDrawnError';
    markLostStudy(this);
  }
}

/** How often an open checks that the viewport drew its image. */
const DRAW_POLL_MS = 150;

type ViewportCanvas = NonNullable<ReturnType<NonNullable<NonNullable<OhifWindowLike['services']>['cornerstoneViewportService']>['getCornerstoneViewport']>>['canvas'];

/** A copy of the canvas at w × h, made by the browser off the page's task; null where it cannot (#240). */
async function smallCopy(canvas: NonNullable<ViewportCanvas>, w: number, h: number): Promise<ImageBitmap | null> {
  const make = (globalThis as { createImageBitmap?: typeof createImageBitmap }).createImageBitmap;
  if (!make) return null;
  try {
    return await make(canvas as unknown as ImageBitmapSource, { resizeWidth: w, resizeHeight: h, resizeQuality: 'low' });
  } catch {
    return null;
  }
}

/** Counts the animation frames a viewer window runs (none in a background tab). */
interface FrameBeat {
  frames(): number;
  stop(): void;
}

function frameBeat(w: OhifWindowLike | null): FrameBeat | null {
  if (typeof w?.requestAnimationFrame !== 'function') return null;
  let frames = 0;
  let on = true;
  const tick = () => {
    if (!on) return;
    frames++;
    try {
      w.requestAnimationFrame?.(tick);
    } catch {
      // The document is going away.
    }
  };
  try {
    w.requestAnimationFrame(tick);
  } catch {
    return null;
  }
  return { frames: () => frames, stop: () => void (on = false) };
}

function isVisible(w: OhifWindowLike | null): boolean {
  try {
    return (w?.document?.visibilityState ?? 'visible') === 'visible';
  } catch {
    return true;
  }
}

/** Share of a `canvas` an image covers when fitted to it (as a viewport shows a new image). */
function fittedCoverage(image: CsImage, canvas: { width: number; height: number }): number {
  const { rows, columns } = image;
  if (!rows || !columns) return 1;
  const imageAspect = (columns * (image.columnPixelSpacing || 1)) / (rows * (image.rowPixelSpacing || 1));
  const canvasAspect = canvas.width / canvas.height;
  if (!(imageAspect > 0) || !(canvasAspect > 0)) return 1;
  return Math.min(imageAspect / canvasAspect, canvasAspect / imageAspect);
}

/* --------------------------------- Bridge -------------------------------- */

/**
 * The orientation marker overlay of the viewport whose element is `el`: the
 * closest ancestor that has one, while no other viewport is inside (as
 * ohif/tamias-boot.js finds it).
 */
function markerBox(el: HTMLElement): Element | null {
  let node: HTMLElement | null = el;
  for (let i = 0; node && i < 8; i++, node = node.parentElement) {
    if (node !== el && node.querySelectorAll('[data-viewport-uid]').length > 1) return null;
    const box = node.querySelector('.ViewportOrientationMarkers');
    if (box) return box;
  }
  return null;
}

/** What {@link OhifBridge.showFindings} shows (#258, V1): the reference, the products in their blind order, and where to open. */
export interface ShowFindingsRequest {
  reference: readonly Finding[];
  /** Each product's findings, in the order the legend numbers them ("Product 1" first). */
  products: readonly (readonly Finding[])[];
  /** The image to open: its index in the series shown, or a DICOM instance (and frame). Default: the first finding's. */
  at?: OverlayAt;
}

/** What was shown: findings drawn per layer, those not drawn, the image opened and the legend's layers. */
export interface ShownFindings {
  drawn: OverlayPlan['drawn'];
  notShown: OverlayPlan['notShown'];
  /** Index of the image opened, or null when nothing was drawn and no image was asked for. */
  slice: number | null;
  layers: { key: string; name: string; style: LayerStyle }[];
}

export class OhifBridge {
  private manifestCounter = 0;
  /** OHIF route TAMIAS opens studies in (see ohif/app-config.js). */
  private currentMode: OhifMode = 'segmentation';
  /** blob: URLs of the local study OHIF shows (revoked when it is replaced). */
  private shownUrls: string[] = [];
  /** Incremented by every open; an open that is no longer the latest gives up. */
  private openSeq = 0;
  /** Opens in progress (the shell leaves the viewer alone while one runs). */
  private opening = 0;
  /**
   * SeriesInstanceUID of every display set handed out. OHIF rebuilds display
   * sets (new UIDs) when its iframe reloads or its route changes; callers
   * holding an old UID are re-pointed at the same series.
   */
  private seriesByDisplaySet = new Map<string, string>();
  private revokeUrl: (url: string) => void = (u) => URL.revokeObjectURL(u);
  /** Errors the OHIF document reported since the current open started. */
  private viewerErrors: string[] = [];
  /** What wrote each segmentation the bridge created, and whether a person may have edited it since. */
  private provenance = new SegmentProvenance();
  /** By segmentation, then segment index: the label list and value each segment was made from. */
  private labelRefs = new Map<string, Map<number, SegmentLabelRef>>();
  /** OHIF documents whose segmentation edits are tracked. */
  private editWatched = new WeakSet<object>();
  /** Everyone subscribed to bridge events (see {@link subscribe}). */
  private listeners = new Set<(e: BridgeEvent) => void>();
  /**
   * Above 0 while the bridge makes one change the viewer announces several
   * times (adding a segment, removing a segmentation): its segmentation
   * events are held back and listeners are told once, when the change is done.
   */
  private quiet = 0;
  /** Grid of a series by its image list (see gridOf). */
  private geometries = new WeakMap<string[], VolumeGeometry>();
  /** How long {@link goToSlice} waits for the viewport to show the slice. */
  goToSliceWaitMs = 2_000;
  /** Incremented by every {@link goToSlice}: a slice somebody asked for is not moved back to the middle. */
  private sliceMoves = 0;
  /**
   * How long, once a SEG / RTSTRUCT is loaded, to wait for OHIF to finish the
   * viewport it hydrates before moving to the segment anyway. OHIF may never
   * report it: no hydration, or no remount because the image series is
   * already the one shown.
   */
  settleCapMs = 4_000;
  /** How long after such a move a late hydration still brings the view back to the segment. */
  lateSettleMs = 15_000;
  /** Stops the watch for a late hydration (see showAnnotationSeries). */
  private stopLateSettle: (() => void) | null = null;
  /**
   * How long an opened study's image may stay loaded but undrawn (or its
   * viewport gone) before the open counts as failed and the viewer restarts.
   */
  undrawnMs = 3_000;
  /**
   * How long the shown slice's image may load before it is left to the
   * viewer, and how long OHIF may take to build a missing viewport before
   * the viewer restarts.
   */
  drawLoadMs = 15_000;
  /** Reused for a small copy of the viewport canvas. */
  private drawSample: { canvas: OffscreenCanvas; ctx: OffscreenCanvasRenderingContext2D } | null = null;
  /** The worker that reads the draw check's pixels, made on first use (#240). */
  private pixels: PixelReader | null = null;
  /** The worker cannot read them here (none, or no OffscreenCanvas in it): the page does. */
  private pixelsOnPage = false;
  /** Makes the pixel worker; tests replace it. */
  makePixelWorker: () => Worker | null = () =>
    new Worker(new URL('../../workers/canvas-read.worker.ts', import.meta.url), { type: 'module', name: 'canvas-read' });

  private pixelReader(): PixelReader {
    return (this.pixels ??= createPixelReader(() => this.makePixelWorker()));
  }

  constructor(
    private readonly getWindow: () => OhifWindowLike | null,
    private readonly registry: TamiasOhifRegistry,
    private readonly origin: string
  ) {}

  private win(): OhifWindowLike {
    const w = this.getWindow();
    if (!w) throw new Error('The OHIF viewer is not loaded');
    return w;
  }

  private services() {
    const s = this.win().services;
    if (!s) throw new Error('The OHIF viewer is still starting');
    return s;
  }

  isReady(): boolean {
    try {
      const w = this.getWindow();
      return !!(w?.services && w.commandsManager && w.cornerstone && w.cornerstoneTools);
    } catch {
      // The browser's error page (another origin) when /ohif/ could not load.
      return false;
    }
  }

  /**
   * What is cheap to know about a viewer document that did not start (#190):
   * its state only, never a file name or an identifier.
   */
  startDiagnostics(): ViewerStartDiagnostics {
    const none = { services: false, commandsManager: false, cornerstone: false, cornerstoneTools: false };
    let w: OhifWindowLike | null;
    try {
      w = this.getWindow();
      void w?.services;
    } catch {
      return { readyState: 'error-page', bootRan: false, globals: none, assetFailures: 0, webglContextLost: false };
    }
    try {
      return {
        readyState: w?.document?.readyState ?? 'none',
        bootRan: !!w?.__tamiasBoot,
        globals: {
          services: !!w?.services,
          commandsManager: !!w?.commandsManager,
          cornerstone: !!w?.cornerstone,
          cornerstoneTools: !!w?.cornerstoneTools,
        },
        assetFailures: w?.__tamiasAssetFailures?.length ?? 0,
        webglContextLost: !!w?.__tamiasWebglLost,
      };
    } catch {
      return { readyState: 'unknown', bootRan: false, globals: none, assetFailures: 0, webglContextLost: false };
    }
  }

  /** Set when /ohif/ cannot load, or cannot load what a study needs (offline, never downloaded). */
  private unavailable = false;
  private unavailableListeners = new Set<(on: boolean) => void>();

  setUnavailable(on: boolean): void {
    if (this.unavailable === on) return;
    this.unavailable = on;
    this.unavailableListeners.forEach((cb) => cb(on));
  }

  /**
   * Called at once with whether the viewer is unavailable now, then whenever
   * that changes. Returns an unsubscribe. The current state matters: the
   * viewer iframe can fail (the browser's error page offline) and be marked
   * unavailable before the shell subscribes; told only of later changes, the
   * shell then showed "Starting viewer…" for good.
   */
  onUnavailableChange(cb: (on: boolean) => void): () => void {
    this.unavailableListeners.add(cb);
    cb(this.unavailable);
    return () => this.unavailableListeners.delete(cb);
  }

  /**
   * Offline, and not every viewer file is cached. On its own this does not
   * mean an open will fail: files OHIF loaded while online are cached as it
   * used them. Set by instance.ts (lib/offline/assets.ts viewerMissingOffline);
   * never true in a test unless a test sets it.
   */
  offlineAssetsMissing: () => Promise<boolean> = async () => false;

  /** How often a wait that shows a sign of trouble asks whether the connection dropped. */
  private static readonly OFFLINE_CHECK_MS = 1_000;

  /** When a viewer script or stylesheet last failed to load (0: never). */
  private assetFailedAt = 0;

  /**
   * Fail with the plain "connect once" message when there is a sign the open
   * cannot finish (`evidence`: a viewer file failed to load, or the browser's
   * error page) and the viewer is offline with files missing. Marks the
   * viewer unavailable, so the shell reloads it when the connection is back
   * (OhifViewer).
   */
  private async failIfAssetsMissing(evidence: boolean): Promise<void> {
    if (this.unavailable) throw new OfflineAssetsError();
    if (evidence && (await this.offlineAssetsMissing().catch(() => false))) {
      this.setUnavailable(true);
      throw new OfflineAssetsError();
    }
  }

  /** Is the iframe showing the browser's error page (another origin) instead of OHIF? */
  private errorPageShown(): boolean {
    try {
      void this.getWindow()?.services;
      return false;
    } catch {
      return true;
    }
  }

  /** When a script or stylesheet of the viewer last failed to load (0: never), as the bridge or the document's boot script saw it. */
  private lastAssetFailure(): number {
    let boot = 0;
    try {
      const list = this.getWindow()?.__tamiasAssetFailures;
      boot = list?.length ? list[list.length - 1]!.at : 0;
    } catch {
      /* the browser's error page */
    }
    return Math.max(this.assetFailedAt, boot);
  }

  /**
   * The viewer's current document shows it cannot start: the browser's error
   * page, a viewer file that failed to load (this document's, or any since
   * `since`), or a document that finished loading without its first script
   * (tamias-boot.js) having run. Not the time it has taken: under load a
   * document that starts fine can take well over 8 s (#124).
   */
  private cannotStart(since: number): boolean {
    if (this.errorPageShown() || this.assetFailedAt >= since) return true;
    try {
      const w = this.getWindow();
      if (!w || !w.location.pathname.startsWith(OHIF_ROOT)) return false;
      if (w.__tamiasAssetFailures?.length) return true;
      return w.document?.readyState === 'complete' && !w.__tamiasBoot;
    } catch {
      return false;
    }
  }

  /** The viewer shows a new document, not the one a restart replaces (marked with __tamiasStudies). */
  private freshDocument(): boolean {
    try {
      return this.getWindow()?.__tamiasStudies === undefined;
    } catch {
      return false;
    }
  }

  /**
   * The viewer's start as the shell supervises it (OhifViewer,
   * viewer-start.ts): 'starting' until the viewer is ready, 'failed' while it
   * shows "did not start" and waits for "Try again", 'none' otherwise. While
   * it is not 'none' the start has its own bound: a study asked for meanwhile
   * (`queue`) waits for it and opens after a successful retry (#190). Any
   * other wait (Run) fails at once with {@link VIEWER_DID_NOT_START} once the
   * start failed, instead of waiting without a word.
   */
  private startState: 'none' | 'starting' | 'failed' = 'none';

  setStartState(state: 'none' | 'starting' | 'failed'): void {
    this.startState = state;
  }

  /**
   * Wait until the viewer is ready.
   *  - `ownClock`: the shell's own start wait: times out after `timeoutMs`
   *    whatever the start state, and never fails for "did not start";
   *  - `queue`: a study open: waits through a failed start for "Try again";
   *  - `signal`: stop waiting (rejects) once `signal.aborted` is true.
   * Otherwise the clock only runs while no start is supervised.
   */
  async waitForReady(
    timeoutMs = 60_000,
    opts: { ownClock?: boolean; queue?: boolean; signal?: { aborted: boolean } } = {}
  ): Promise<void> {
    let t0 = Date.now();
    let checked = t0;
    while (!this.isReady()) {
      if (opts.signal?.aborted) throw new Error('Stopped waiting for the OHIF viewer');
      if (this.unavailable) throw new OfflineAssetsError();
      if (!opts.ownClock) {
        if (this.startState === 'failed' && !opts.queue) throw new Error(VIEWER_DID_NOT_START);
        if (this.startState !== 'none') t0 = Date.now();
      }
      if (Date.now() - t0 > timeoutMs) throw new Error('Timed out waiting for the OHIF viewer to start');
      this.watchErrors();
      // Offline while the viewer is still starting: fail once it shows it cannot start.
      if (Date.now() - checked >= OhifBridge.OFFLINE_CHECK_MS) {
        checked = Date.now();
        await this.failIfAssetsMissing(this.cannotStart(t0));
      }
      await sleep(100);
    }
  }

  /**
   * Is the viewer document still getting its files (#190, #237)? The
   * document at /ohif/ has not finished loading its scripts
   * (`documentLoading`), or it has and a part it loads on demand is on its
   * way (`partPending`, see {@link lazyPartPending}). Resources: how many
   * files have arrived.
   */
  startProgress(): ViewerStartProgress {
    try {
      const w = this.getWindow();
      if (!w) return { documentLoading: false, partPending: false, resources: 0 };
      const atViewer = (w.location?.pathname ?? '').startsWith(OHIF_ROOT);
      const doc = w.document;
      const documentLoading = atViewer && doc?.readyState !== 'complete';
      const partPending = atViewer && !documentLoading && lazyPartPending(doc);
      const resources = w.performance?.getEntriesByType?.('resource').length ?? 0;
      return { documentLoading, partPending, resources };
    } catch {
      // The browser's error page (another origin): nothing is arriving.
      return { documentLoading: false, partPending: false, resources: 0 };
    }
  }

  private navigate(path: string): void {
    const w = this.win();
    w.history.pushState({}, '', path);
    const Ctor = w.PopStateEvent ?? PopStateEvent;
    w.dispatchEvent(new Ctor('popstate', { state: {} }));
  }

  /** True while a study is being opened (the viewer may restart meanwhile). */
  isOpening(): boolean {
    return this.opening > 0;
  }

  /**
   * Start a fresh OHIF document at /ohif/ and wait for it. OHIF's
   * `dicomjson` data source caches every manifest it was given and always
   * answers a StudyInstanceUID from the first one; a local study opened again
   * (the same files, or a DICOM series exported from a converted NIfTI) would
   * be shown from the earlier manifest, whose blob: URLs are revoked: a
   * blank viewport on slice 1.
   */
  private async restartViewer(seq?: number): Promise<void> {
    const w = this.win();
    if (!w.location.replace) return;
    // The new document starts without __tamiasStudies; mark the old one so it
    // is never taken for the new one while it is still on screen (a document
    // that only showed an IDC study has none).
    w.__tamiasStudies ??= [];
    w.location.replace(`${this.origin}${OHIF_ROOT}`);
    const t0 = Date.now();
    let checked = t0;
    for (;;) {
      // isReady() first: it reads nothing from the browser's error page (another origin).
      if (this.isReady() && this.getWindow()?.__tamiasStudies === undefined) break;
      if (Date.now() - t0 > 60_000) throw new Error('Timed out waiting for the OHIF viewer to restart');
      this.watchErrors();
      if (Date.now() - checked >= OhifBridge.OFFLINE_CHECK_MS) {
        checked = Date.now();
        // The old document is still on screen until the new one replaces it: only the new one's failures count.
        await this.failIfAssetsMissing(this.errorPageShown() || (this.freshDocument() && this.cannotStart(t0)));
      }
      await sleep(100);
    }
    this.checkCurrent(seq);
  }

  /**
   * Record what goes wrong inside OHIF (uncaught errors, rejected promises,
   * CSP violations and errors it logs), so a study that never appears is
   * explained by its real cause rather than a guess.
   */
  private watchErrors(): void {
    let w: OhifWindowLike | null;
    try {
      w = this.getWindow();
      // Marked on the window that holds the listeners, not on the frame: a reload of the
      // frame gives it a new window (unmarked, #220) behind the same object, while the
      // first document, which replaces about:blank, keeps that one's window and listeners.
      if (!w?.addEventListener || w.__tamiasErrorsWatched) return;
      w.__tamiasErrorsWatched = true;
    } catch {
      return; // The browser's error page (another origin): nothing to watch.
    }
    // Also into the crash log (Settings, Crash reports), scrubbed.
    watchWindow(w as unknown as Window, 'viewer');
    const add = (msg: string) => {
      if (!msg) return;
      if (CHUNK_FAILED.test(msg)) this.assetFailedAt = Date.now();
      this.viewerErrors.push(msg.length > 300 ? `${msg.slice(0, 300)}…` : msg);
      if (this.viewerErrors.length > 20) this.viewerErrors.shift();
    };
    w.addEventListener('error', (e) => add(errorText((e as ErrorEvent).error ?? (e as ErrorEvent).message)));
    // A script or stylesheet of the viewer that could not be fetched. Its error
    // event does not bubble, so listen while it travels down to the element.
    w.addEventListener(
      'error',
      (e) => {
        const el = e.target as { tagName?: string } | null;
        if (el?.tagName === 'SCRIPT' || el?.tagName === 'LINK') this.assetFailedAt = Date.now();
      },
      true
    );
    w.addEventListener('unhandledrejection', (e) => add(errorText((e as PromiseRejectionEvent).reason)));
    w.addEventListener('securitypolicyviolation', (e) => {
      const v = e as SecurityPolicyViolationEvent;
      add(`the Content-Security-Policy blocked ${v.blockedURI || 'a script'} (${v.effectiveDirective})`);
    });
    const con = w.console;
    if (con) {
      const original = con.error.bind(con);
      con.error = (...args: unknown[]) => {
        const err = args.find((a) => a && typeof a === 'object' && 'message' in a);
        if (err) add(errorText(err));
        original(...args);
      };
    }
  }

  /**
   * Why `studyUID` is not on screen: only annotation series (SEG, RTSTRUCT,
   * SR) loaded, an error inside the viewer, or nothing arrived at all.
   */
  private stallReason(studyUID: string, seriesUIDs: string[], waitedMs: number): string {
    let sets: OhifDisplaySet[] = [];
    try {
      sets = this.getWindow()?.services?.displaySetService.getActiveDisplaySets() ?? [];
    } catch {
      /* viewer restarting */
    }
    const ofStudy = sets.filter((d) => d.StudyInstanceUID === studyUID);
    const wanted = seriesUIDs.length ? ofStudy.filter((d) => seriesUIDs.includes(d.SeriesInstanceUID)) : ofStudy;
    const errors = [...new Set(this.viewerErrors)].slice(-3).join('; ');
    const waited = `${Math.round(waitedMs / 1000)} s`;
    // A requested series that has not arrived yet may be the image series an
    // annotation labels: on a slow connection the SEG's few instances arrive
    // well before the CT's (#124).
    const missing = seriesUIDs.filter((u) => !ofStudy.some((d) => d.SeriesInstanceUID === u));
    if (wanted.length > 0 && wanted.every((d) => OVERLAY_MODALITIES.has(String(d.Modality)) && !d.imageIds?.length)) {
      const kinds = [...new Set(wanted.map((d) => (d.Modality === 'SEG' ? 'DICOM-SEG' : String(d.Modality))))].join(' / ');
      if (missing.length === 0) {
        return `the viewer loaded only a ${kinds} series, which has no images of its own. Open it together with the image series it labels.`;
      }
      // Counts only: series identifiers stay out of messages, which can end up in a log.
      return `only the ${kinds} series arrived within ${waited}; ${missing.length} of the ${seriesUIDs.length} series asked for did not, so there is no image to show it on. Try again.`;
    }
    if (errors) return `the viewer failed while loading the study (${errors}).`;
    if (ofStudy.length === 0) {
      return `no series information arrived within ${waited}. The network may be down, or the IDC proxy's daily quota for this network may be used up.`;
    }
    return `the series information arrived but no image was displayed within ${waited}. The images may still be loading or could not be read; try again.`;
  }

  /**
   * The first request to the IDC image proxy since `t0` that means the
   * study will not load (refused, rate-limited, server error, network
   * down), as an error that says which; null when there is none.
   */
  private proxyFailureSince(t0: number): IdcProxyError | null {
    let list: Array<{ status: number; at: number }> | undefined;
    try {
      list = this.getWindow()?.__tamiasHttpErrors;
    } catch {
      return null;
    }
    const hit = list?.find((e) => e.at >= t0 && (e.status === 0 || e.status === 403 || e.status === 429 || e.status >= 500));
    if (!hit) return null;
    return proxyFailure(hit.status, { online: typeof navigator === 'undefined' ? true : navigator.onLine });
  }

  private checkCurrent(seq: number | undefined): void {
    if (seq !== undefined && seq !== this.openSeq) throw new SupersededOpenError();
  }

  /**
   * Wait until OHIF shows a display set of `studyUID` (and, when given, one
   * of `seriesUIDs`) in the active viewport.
   */
  private async waitForStudy(studyUID: string, seriesUIDs: string[], timeoutMs: number, seq?: number): Promise<OhifDisplaySet> {
    const t0 = Date.now();
    let checked = t0;
    let progress = '';
    let movedAt = t0;
    for (;;) {
      this.checkCurrent(seq);
      this.watchErrors();
      const ds = this.tryActiveDisplaySet();
      // Progress: a display set arrived or was rebuilt, or the active one changed.
      const now = `${this.displaySetKey(studyUID)}|${ds?.displaySetInstanceUID ?? ''}`;
      if (now !== progress) {
        progress = now;
        movedAt = Date.now();
      }
      if (ds && ds.StudyInstanceUID === studyUID && (seriesUIDs.length === 0 || seriesUIDs.includes(ds.SeriesInstanceUID))) {
        const s = this.win().services;
        const vpId = s?.viewportGridService.getActiveViewportId();
        const vp = vpId ? s?.cornerstoneViewportService?.getCornerstoneViewport(vpId) : undefined;
        if (!s?.cornerstoneViewportService || vp?.getCurrentImageId?.()) return ds;
      }
      // The connection may drop while OHIF loads the study: if a viewer file
      // then fails to load, say so plainly. A file that just failed is
      // checked at once, not at the next tick. Nothing moving for a while is
      // no sign: under load a study that opens fine can take that long (#124).
      const failedAt = this.lastAssetFailure();
      if (this.unavailable || failedAt > checked || Date.now() - checked >= OhifBridge.OFFLINE_CHECK_MS) {
        checked = Date.now();
        await this.failIfAssetsMissing(failedAt >= t0);
      }
      const failure = this.proxyFailureSince(t0);
      if (failure) throw failure;
      const waited = Date.now() - t0;
      if (waited > timeoutMs) {
        throw new Error(`Timed out waiting for OHIF to display the study: ${this.stallReason(studyUID, seriesUIDs, waited)}`);
      }
      // Only annotation series and no image, every series asked for there, and
      // nothing new for 5 s: waiting longer will not help. Not for a whole
      // study (no series list): its image series may still be on its way.
      if (seriesUIDs.length > 0 && Date.now() - movedAt > 5_000 && this.stallReason(studyUID, seriesUIDs, waited).includes('no images of its own')) {
        throw new Error(`The study cannot be shown: ${this.stallReason(studyUID, seriesUIDs, waited)}`);
      }
      await sleep(150);
    }
  }

  /**
   * Wait until the active viewport shows an image of `seriesUID` (after an
   * iframe reload OHIF restores its route on its own). Null on timeout.
   */
  async waitForSeriesShown(seriesUID: string, timeoutMs: number): Promise<OhifDisplaySet | null> {
    const t0 = Date.now();
    for (;;) {
      const ds = this.tryActiveDisplaySet();
      if (ds?.SeriesInstanceUID === seriesUID) {
        try {
          const s = this.getWindow()?.services;
          const vpId = s?.viewportGridService.getActiveViewportId();
          const vp = vpId ? s?.cornerstoneViewportService?.getCornerstoneViewport(vpId) : undefined;
          if (!s?.cornerstoneViewportService || vp?.getCurrentImageId?.()) return ds;
        } catch {
          /* viewport not mounted yet */
        }
      }
      if (Date.now() - t0 > timeoutMs) return null;
      await sleep(150);
    }
  }

  private async openPath(
    studyUID: string,
    seriesUIDs: string[],
    path: (mode: OhifMode) => string,
    opts: { mode?: OhifMode; timeoutMs?: number; seq?: number }
  ): Promise<OhifDisplaySet> {
    await this.waitForReady(undefined, { queue: true });
    // The viewer has started: try the open. Offline it may still work from
    // the files OHIF cached while it was used online.
    if (this.unavailable) throw new OfflineAssetsError();
    this.checkCurrent(opts.seq);
    this.viewerErrors = [];
    this.watchErrors();
    if (opts.mode) this.currentMode = opts.mode;
    this.navigate(path(this.currentMode));
    return this.waitForStudy(studyUID, seriesUIDs, opts.timeoutMs ?? 120_000, opts.seq);
  }

  /**
   * Open a local study described by a DICOM-JSON manifest (instance URLs are
   * blob: URLs owned by the caller).
   */
  async openManifest(
    manifest: DicomJsonManifest,
    opts: { mode?: OhifMode; timeoutMs?: number; seq?: number } = {}
  ): Promise<OhifDisplaySet> {
    const study = manifest.studies[0];
    if (!study) throw new Error('Manifest has no studies');
    const id = `study-${Date.now().toString(36)}-${++this.manifestCounter}`;
    this.registry.manifests.set(id, JSON.stringify(manifest));
    const manifestUrl = manifestUrlFor(this.origin, id);
    const uids = manifest.studies.map((s) => s.StudyInstanceUID);
    // A SEG / RTSTRUCT is shown next and replaces the viewport: scrolling
    // this one now races its teardown ("The stack viewport has been
    // destroyed"), and OHIF jumps to the first segmented slice anyway.
    const annotated = manifest.studies.some((st) => st.series.some((x) => SHOWN_ON_IMAGES.has(String(x.Modality ?? ''))));
    const attempt = async (restart: boolean): Promise<OhifDisplaySet> => {
      await this.waitForReady(undefined, { queue: true });
      if (this.unavailable) throw new OfflineAssetsError();
      if (restart || uids.some((u) => this.win().__tamiasStudies?.includes(u))) {
        // Earlier manifests must not be served to the fresh document.
        for (const k of [...this.registry.manifests.keys()]) if (k !== id) this.registry.manifests.delete(k);
        await this.restartViewer(opts.seq);
      }
      const w = this.win();
      w.__tamiasStudies = [...(w.__tamiasStudies ?? []), ...uids];
      const shown = await this.openPath(
        study.StudyInstanceUID,
        study.series.map((s) => s.SeriesInstanceUID),
        (mode) => buildViewerPath({ mode, dataSource: 'dicomjson', studyInstanceUIDs: uids, manifestUrl }),
        opts
      );
      // Keep only the manifest of the study on screen: an iframe reload
      // fetches it again.
      for (const k of [...this.registry.manifests.keys()]) if (k !== id) this.registry.manifests.delete(k);
      if (!annotated) await this.jumpToMiddleSlice();
      return shown;
    };
    let ds: OhifDisplaySet;
    try {
      ds = await this.openUntilDrawn(attempt, opts.seq);
    } catch (e) {
      this.registry.manifests.delete(id);
      throw e;
    }
    this.focusViewer();
    return ds;
  }

  /**
   * Open with `attempt`, then make sure the viewport drew the image: OHIF
   * could finish an open under load with the series in the viewport and its
   * image loaded, but nothing drawn, or the viewport gone (#112). The open
   * then counted as done and the viewer stayed black with no message. Once,
   * the viewer restarts and the study opens again in the fresh document;
   * if that is not drawn either, the open fails and says so.
   */
  private async openUntilDrawn(attempt: (restart: boolean) => Promise<OhifDisplaySet>, seq?: number): Promise<OhifDisplaySet> {
    const ds = await attempt(false);
    if (await this.waitUntilDrawn(seq)) return ds;
    try {
      const again = await attempt(true);
      if (await this.waitUntilDrawn(seq)) return again;
    } catch (e) {
      // The viewer restarted: whatever failed, the previous study is gone too.
      throw isSupersededOpen(e) ? e : markLostStudy(e);
    }
    throw new NotDrawnError();
  }

  /**
   * What the active viewport shows: `drawn`; `blank` (its image is loaded
   * but nothing is drawn); `missing` (no viewport: OHIF is building it, or
   * it is gone); `loading` (the image of its slice is not loaded yet);
   * `unknown` (a viewer that cannot tell, or a colour image).
   */
  private async drawState(): Promise<'drawn' | 'blank' | 'missing' | 'loading' | 'unknown'> {
    let s: OhifWindowLike['services'];
    try {
      s = this.getWindow()?.services;
    } catch {
      return 'unknown';
    }
    const cvs = s?.cornerstoneViewportService;
    if (!s || !cvs) return 'unknown';
    let vp: ReturnType<typeof cvs.getCornerstoneViewport>;
    try {
      vp = cvs.getCornerstoneViewport(s.viewportGridService.getActiveViewportId());
    } catch {
      return 'loading';
    }
    if (!vp) return 'missing';
    const { canvas, csImage } = vp;
    if (!canvas || !vp.getProperties) return 'unknown';
    const current = vp.getCurrentImageId?.();
    if (!csImage || !current || csImage.imageId !== current) return 'loading';
    if (csImage.color || csImage.rgba) return 'unknown';
    const props = vp.getProperties();
    if (!props?.voiRange || !canvas.width || !canvas.height) return 'loading';
    try {
      const rgba = await this.canvasPixels(canvas);
      if (!rgba) return 'unknown';
      // The copy is made while the page does other work: the slice must still be the one checked.
      if (vp.getCurrentImageId?.() !== csImage.imageId) return 'loading';
      const undrawn = looksUndrawn({
        pixels: csImage.getPixelData(),
        scaled: !!csImage.preScale?.scaled,
        ...(csImage.slope !== undefined ? { slope: csImage.slope } : {}),
        ...(csImage.intercept !== undefined ? { intercept: csImage.intercept } : {}),
        voi: props.voiRange,
        invert: !!props.invert,
        rgba,
        coverage: fittedCoverage(csImage, canvas),
      });
      return undrawn ? 'blank' : 'drawn';
    } catch {
      return 'unknown';
    }
  }

  /**
   * The viewport canvas's pixels: a copy at most 128 px on its long side
   * where the browser can make one (reading a 4K canvas every poll would
   * copy tens of megabytes), else the canvas itself.
   *
   * The small copy is an ImageBitmap the browser makes (createImageBitmap
   * with a size); its pixels are read in a worker (lib/ohif/canvas-read.ts):
   * reading them on the page made the page's task wait ~100 ms for the
   * graphics process on CI (#240). No answer from the worker in time: null
   * (`unknown`, not judged this time). No worker, or one that cannot read:
   * the page reads the copy itself, as before.
   */
  private async canvasPixels(canvas: NonNullable<ViewportCanvas>): Promise<ArrayLike<number> | null> {
    const Offscreen = (globalThis as { OffscreenCanvas?: typeof OffscreenCanvas }).OffscreenCanvas;
    if (Offscreen) {
      const scale = Math.min(1, 128 / Math.max(canvas.width, canvas.height));
      const w = Math.max(1, Math.round(canvas.width * scale));
      const h = Math.max(1, Math.round(canvas.height * scale));
      if (typeof Worker !== 'undefined' && !this.pixelsOnPage) {
        const bitmap = await smallCopy(canvas, w, h);
        if (bitmap) {
          const read = await this.pixelReader().read(bitmap, w, h);
          if (read !== 'unsupported') return read;
          this.pixelsOnPage = true;
        }
      }
      try {
        let sample = this.drawSample;
        if (!sample || sample.canvas.width !== w || sample.canvas.height !== h) {
          const small = new Offscreen(w, h);
          const ctx = small.getContext('2d', { willReadFrequently: true });
          sample = ctx ? { canvas: small, ctx } : null;
          this.drawSample = sample;
        }
        if (sample) {
          const bitmap = await smallCopy(canvas, w, h);
          sample.ctx.clearRect?.(0, 0, w, h);
          if (bitmap) {
            sample.ctx.drawImage(bitmap, 0, 0, w, h);
            bitmap.close();
          } else sample.ctx.drawImage(canvas as unknown as CanvasImageSource, 0, 0, w, h);
          return sample.ctx.getImageData(0, 0, w, h).data;
        }
      } catch {
        // Fall back to reading the canvas itself.
      }
    }
    return canvas.getContext('2d')?.getImageData(0, 0, canvas.width, canvas.height).data ?? null;
  }

  /**
   * Wait until the active viewport has drawn its image. False when it stayed
   * blank for undrawnMs, or had no viewport for drawLoadMs; true when drawn,
   * when this viewer cannot tell, or when the image is still loading after
   * drawLoadMs (a slow server is reported by the open's own checks, not here).
   *
   * Time counts only while the viewer produces frames: cornerstone draws on
   * animation frames, which a background tab pauses and a busy main thread
   * delays. Meanwhile nothing is drawn and nothing is wrong, so the wait goes
   * on until the tab is visible and frames run again.
   */
  private async waitUntilDrawn(seq?: number): Promise<boolean> {
    // Not chained onto the open (the slice scroll before it) either.
    await nextTask();
    const drawn = await this.pollUntilDrawn(seq);
    // The poll that saw the image read the canvas back: what follows (the
    // open's own steps, then the page naming the study) runs in tasks of
    // its own, not chained onto that one (#240).
    await nextTask();
    return drawn;
  }

  private async pollUntilDrawn(seq?: number): Promise<boolean> {
    let win: OhifWindowLike | null = null;
    let beat: FrameBeat | null = null;
    let seen = 0;
    let last = Date.now();
    let liveMs = 0;
    let blankMs = 0;
    let missingMs = 0;
    try {
      for (;;) {
        this.checkCurrent(seq);
        const now = Date.now();
        // A long task delays this poll as much as the frames: count one poll's worth at most.
        const step = Math.min(now - last, 2 * DRAW_POLL_MS);
        last = now;
        const current = this.getWindow();
        if (current !== win) {
          beat?.stop();
          win = current;
          beat = frameBeat(current);
          seen = beat?.frames() ?? 0;
        }
        const state = await this.drawState();
        if (state === 'drawn' || state === 'unknown') return true;
        // Without requestAnimationFrame (a viewer that cannot tell), every poll counts.
        const frames = beat ? beat.frames() : seen + 1;
        const live = frames !== seen && isVisible(win);
        seen = frames;
        if (!live) {
          blankMs = 0;
          missingMs = 0;
        } else {
          liveMs += step;
          blankMs = state === 'blank' ? blankMs + step : 0;
          missingMs = state === 'missing' ? missingMs + step : 0;
          if (blankMs >= this.undrawnMs || missingMs >= this.drawLoadMs) return false;
          if (state === 'loading' && liveMs > this.drawLoadMs) return true;
        }
        await sleep(DRAW_POLL_MS);
      }
    } finally {
      beat?.stop();
    }
  }

  /**
   * Open local files (DICOM, NIfTI, NRRD) in OHIF. Instances are served from
   * blob: URLs; the previous local study's URLs are revoked.
   */
  async openLocal(
    files: LocalStudyFile[],
    opts: {
      mode?: OhifMode;
      timeoutMs?: number;
      createUrl?: (bytes: Uint8Array) => string;
      revokeUrl?: (url: string) => void;
      /** Modality NIfTI / NRRD files are converted as (default: guessed). */
      modality?: ConvertModality;
      /** What is being done, for the screen (NIfTI / NRRD conversion). */
      onProgress?: (text: string) => void;
    } = {}
  ): Promise<{ study: LocalStudy; displaySet: OhifDisplaySet }> {
    this.opening++;
    try {
      return await this.openLocalStudy(files, opts);
    } finally {
      this.opening--;
    }
  }

  private async openLocalStudy(
    files: LocalStudyFile[],
    opts: NonNullable<Parameters<OhifBridge['openLocal']>[1]>
  ): Promise<{ study: LocalStudy; displaySet: OhifDisplaySet }> {
    const seq = ++this.openSeq;
    if (opts.revokeUrl) this.revokeUrl = opts.revokeUrl;
    // A NIfTI / NRRD still converting for an earlier open is stopped (#164).
    const convert = this.newConversion();
    const { prepareLocalStudy, ConvertCancelled } = await import('./local-study');
    let study: LocalStudy;
    try {
      study = await prepareLocalStudy(files, {
        ...(opts.createUrl ? { createUrl: opts.createUrl } : {}),
        ...(opts.modality ? { modality: opts.modality } : {}),
        ...(opts.onProgress ? { onProgress: opts.onProgress } : {}),
        revokeUrl: (u) => this.revokeUrl(u),
        signal: convert.signal,
      });
    } catch (e) {
      if (e instanceof ConvertCancelled) throw new SupersededOpenError();
      throw e;
    } finally {
      if (this.conversion === convert) this.conversion = null;
    }
    // The manifest was built in this task; writing it out and navigating the
    // viewer run in the next (#240).
    await nextTask();
    if (study.kind === 'volume' || Object.keys(study.convertedSeries).length > 0) opts.onProgress?.('Showing the images');
    let displaySet: OhifDisplaySet;
    try {
      this.checkCurrent(seq);
      displaySet = await this.openManifest(study.manifest, {
        seq,
        ...(opts.mode ? { mode: opts.mode } : {}),
        ...(opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}),
      });
      this.checkCurrent(seq);
    } catch (e) {
      // Failed or superseded: the study on screen (if any) keeps its URLs.
      study.urls.forEach((u) => this.revokeUrl(u));
      throw e;
    }
    this.replaceShownUrls(study.urls);
    return { study, displaySet };
  }

  /** The NIfTI / NRRD conversion of the latest local open, while it runs. */
  private conversion: AbortController | null = null;

  /** Stop the conversion of an earlier open, if any, and start tracking a new one. */
  private newConversion(): AbortController {
    this.conversion?.abort();
    this.conversion = new AbortController();
    return this.conversion;
  }

  private replaceShownUrls(next: string[]): void {
    const previous = this.shownUrls;
    this.shownUrls = next;
    previous.forEach((u) => this.revokeUrl(u));
  }

  /** Open a study (optionally one series) from the IDC DICOMweb proxy. */
  async openIdcStudy(
    studyInstanceUID: string,
    seriesInstanceUIDs: string[] = [],
    opts: { mode?: OhifMode; timeoutMs?: number; jumpToMiddle?: boolean } = {}
  ): Promise<OhifDisplaySet> {
    const seq = ++this.openSeq;
    // A local NIfTI / NRRD still converting is not shown any more (#164).
    this.conversion?.abort();
    this.conversion = null;
    this.opening++;
    let ds: OhifDisplaySet;
    try {
      ds = await this.openUntilDrawn(async (restart) => {
        if (restart) {
          await this.waitForReady(undefined, { queue: true });
          await this.restartViewer(seq);
        }
        // OHIF would answer this open with the series of an earlier open of
        // the same study (#151).
        this.forgetIdcMetadata(studyInstanceUID);
        const shown = await this.openPath(
          studyInstanceUID,
          seriesInstanceUIDs,
          (mode) =>
            buildViewerPath({ mode, dataSource: IDC_DATA_SOURCE, studyInstanceUIDs: [studyInstanceUID], seriesInstanceUIDs }),
          { ...opts, seq }
        );
        // The local study it replaced is gone from the viewer.
        this.replaceShownUrls([]);
        this.clearManifests();
        // Not when an annotation series is shown next (see openManifest).
        if (opts.jumpToMiddle !== false) await this.jumpToMiddleSlice();
        return shown;
      }, seq);
    } finally {
      this.opening--;
    }
    this.focusViewer();
    return ds;
  }

  /** The viewer's IDC data source, or null when this document has none. */
  private idcDataSource(): OhifDataSource | null {
    try {
      const em = this.getWindow()?.extensionManager;
      return em?.getDataSources?.(IDC_DATA_SOURCE)?.[0] ?? null;
    } catch {
      return null;
    }
  }

  /**
   * OHIF keeps one metadata request per study and answers every later
   * request for that study with it, whatever series are asked for: a study
   * opened with its CT, then opened again with the CT and a SEG, got the CT
   * only, and the SEG never loaded (#151). Forget it before asking again.
   */
  private forgetIdcMetadata(studyInstanceUID: string): void {
    const source = this.idcDataSource();
    try {
      source?.deleteStudyMetadataPromise?.(`${IDC_DATA_SOURCE}:${studyInstanceUID}`);
      source?.deleteStudyMetadataPromise?.(studyInstanceUID);
    } catch {
      /* nothing cached */
    }
  }

  /** True when the viewer shows `studyInstanceUID` from the IDC data source. */
  showsIdcStudy(studyInstanceUID: string): boolean {
    try {
      const w = this.getWindow();
      if (!w?.location.pathname.includes(`/${IDC_DATA_SOURCE}`) || !this.idcDataSource()) return false;
      return this.tryActiveDisplaySet()?.StudyInstanceUID === studyInstanceUID;
    } catch {
      return false;
    }
  }

  /**
   * Load more series of the IDC study on screen into the viewer, without
   * opening it again: the view, its slice and window, and its segmentations
   * stay as they are (opening the study again closed them, #151). Resolves
   * once OHIF has a display set for each series.
   */
  async addIdcSeries(studyInstanceUID: string, seriesInstanceUIDs: string[], timeoutMs = 120_000): Promise<void> {
    const seq = ++this.openSeq;
    this.opening++;
    try {
      const has = (uid: string) => this.services().displaySetService.getActiveDisplaySets().some((d) => d.SeriesInstanceUID === uid);
      const missing = seriesInstanceUIDs.filter((u) => !has(u));
      if (missing.length === 0) return;
      const source = this.idcDataSource();
      const metadata = source?.retrieve?.series?.metadata;
      if (!source || !metadata) throw new Error('The viewer cannot add series to this study. Open it again.');
      const t0 = Date.now();
      this.forgetIdcMetadata(studyInstanceUID);
      try {
        await metadata.call(source.retrieve!.series, { StudyInstanceUID: studyInstanceUID, filters: { seriesInstanceUID: missing } });
      } catch {
        // Not the viewer's message: it can name the study's URL.
        throw this.proxyFailureSince(t0) ?? new Error('The viewer could not load the series from the archive.');
      } finally {
        // A later open of the study must ask for all of its series again.
        this.forgetIdcMetadata(studyInstanceUID);
      }
      for (;;) {
        this.checkCurrent(seq);
        if (missing.every(has)) return;
        const failure = this.proxyFailureSince(t0);
        if (failure) throw failure;
        if (Date.now() - t0 > timeoutMs) throw new Error('The viewer did not load the series.');
        await sleep(150);
      }
    } finally {
      this.opening--;
    }
  }

  /** The image series a loaded SEG / RTSTRUCT labels, or null when not known. */
  referencedSeriesOf(seriesUID: string): string | null {
    try {
      const ds = this.services().displaySetService.getActiveDisplaySets().find((d) => d.SeriesInstanceUID === seriesUID);
      const ref = (ds as { referencedDisplaySetInstanceUID?: string } | undefined)?.referencedDisplaySetInstanceUID;
      return (ref && this.services().displaySetService.getDisplaySetByUID(ref)?.SeriesInstanceUID) || null;
    } catch {
      return null;
    }
  }

  /**
   * Show a loaded image series of the open study in the active viewport.
   * Nothing changes when it is shown already (with its segmentations).
   */
  showImageSeries(seriesUID: string): void {
    const s = this.services();
    const viewportId = s.viewportGridService.getActiveViewportId();
    if (this.tryActiveDisplaySet()?.SeriesInstanceUID === seriesUID) return;
    const ds = this.findDisplaySetForSeries(seriesUID);
    if (!ds) throw new Error('The viewer did not load the series.');
    s.viewportGridService.setDisplaySetsForViewport?.({ viewportId, displaySetInstanceUIDs: [ds.displaySetInstanceUID] });
  }

  /**
   * Show a DICOM-SEG / RTSTRUCT the viewer has loaded on the image series
   * in the active viewport, as one more layer: segmentations already shown
   * stay, and the slice and window are kept. Falls back to
   * {@link showAnnotationSeries} when the active viewport shows another
   * series or this viewer has no layers.
   */
  async addAnnotationLayer(seriesUID: string, timeoutMs = 60_000): Promise<void> {
    const s = this.services();
    const ds = s.displaySetService.getActiveDisplaySets().find((d) => d.SeriesInstanceUID === seriesUID);
    if (!ds) throw new Error('The viewer did not load the annotation series.');
    const viewportId = s.viewportGridService.getActiveViewportId();
    const shown = s.viewportGridService.getDisplaySetsUIDsForViewport(viewportId) ?? [];
    const refUid = (ds as { referencedDisplaySetInstanceUID?: string }).referencedDisplaySetInstanceUID;
    const cm = this.win().commandsManager;
    if (shown.includes(ds.displaySetInstanceUID)) return;
    if (!cm || !refUid || shown[0] !== refUid) return this.showAnnotationSeries(seriesUID, timeoutMs);
    const better = annotationSeriesLabel({ ...(ds.instance ?? {}), Modality: ds.Modality, SeriesDescription: ds.SeriesDescription });
    if (better) ds.SeriesDescription = better;
    const vp = () => s.cornerstoneViewportService?.getCornerstoneViewport(viewportId);
    const voi = vp()?.getProperties?.()?.voiRange;
    const known = new Set(s.segmentationService.getSegmentations().map((x) => x.segmentationId));
    const represented = () => (s.segmentationService.getSegmentationRepresentations?.(viewportId) ?? []).map((r) => r.segmentationId);
    const onView = represented();
    const seq = this.openSeq;
    this.viewerErrors = [];
    this.watchErrors();
    this.opening++;
    try {
      cm.runCommand('addDisplaySetAsLayer', { viewportId, displaySetInstanceUID: ds.displaySetInstanceUID });
      const t0 = Date.now();
      for (;;) {
        this.checkCurrent(seq);
        // A new segmentation, or (shown before on this series) the one OHIF still has, drawn again.
        const loaded =
          s.segmentationService.getSegmentations().some((x) => !known.has(x.segmentationId)) ||
          represented().includes(ds.displaySetInstanceUID);
        // The viewport is mounted again with the layer: wait for its image.
        if (loaded && vp()?.getCurrentImageId?.()) break;
        const errors = [...new Set(this.viewerErrors)].slice(-3).join('; ');
        if (errors && Date.now() - t0 > 2_000) throw new Error(`The viewer could not load the ${ds.Modality} series (${errors}).`);
        if (Date.now() - t0 > timeoutMs) {
          throw new Error(`The viewer did not load the ${ds.Modality} series within ${Math.round(timeoutMs / 1000)} s.`);
        }
        await sleep(150);
      }
      // Segmentations shown before stay shown.
      const now = new Set(represented());
      for (const id of onView) {
        if (!now.has(id) && s.segmentationService.getSegmentation(id)) await s.segmentationService.addSegmentationRepresentation(viewportId, { segmentationId: id });
      }
      // OHIF keeps the slice (its stored position); the window it resets.
      const v = vp();
      if (voi && v?.setProperties) {
        v.setProperties({ voiRange: { lower: voi.lower, upper: voi.upper } });
        v.render?.();
      }
    } finally {
      this.opening--;
    }
  }

  /**
   * Empty the viewer: opens in progress give up, the local study's blob:
   * URLs and manifests are dropped and OHIF restarts at /ohif/ with nothing
   * loaded (its segmentations go with it).
   */
  clearViewer(): void {
    this.openSeq++;
    this.replaceShownUrls([]);
    this.clearManifests();
    try {
      this.getWindow()?.location.replace?.(`${this.origin}${OHIF_ROOT}`);
    } catch {
      /* the viewer is not loaded */
    }
  }

  /** Forget in-memory manifests (local studies) the viewer no longer needs. */
  clearManifests(): void {
    this.registry.manifests.clear();
  }

  private remember(ds: OhifDisplaySet): OhifDisplaySet {
    this.seriesByDisplaySet.set(ds.displaySetInstanceUID, ds.SeriesInstanceUID);
    return ds;
  }

  /**
   * The display sets OHIF has of `studyUID`, by UID ('' while it restarts):
   * changes when a series of the study arrives, and when OHIF rebuilds one
   * with a new UID. Other studies' display sets are no progress of this open.
   */
  private displaySetKey(studyUID: string): string {
    try {
      const sets = this.getWindow()?.services?.displaySetService.getActiveDisplaySets() ?? [];
      return sets
        .filter((d) => d.StudyInstanceUID === studyUID)
        .map((d) => d.displaySetInstanceUID)
        .join(',');
    } catch {
      return '';
    }
  }

  tryActiveDisplaySet(): OhifDisplaySet | null {
    const s = this.getWindow()?.services;
    if (!s) return null;
    let ds: OhifDisplaySet | null = null;
    try {
      const vpId = s.viewportGridService.getActiveViewportId();
      const uid = vpId ? s.viewportGridService.getDisplaySetsUIDsForViewport(vpId)?.[0] : undefined;
      ds = (uid && s.displaySetService.getDisplaySetByUID(uid)) || null;
    } catch {
      // Services exist before OHIF's viewer has mounted their state
      // (right after an iframe reload): nothing is shown yet.
      return null;
    }
    return ds ? this.remember(ds) : null;
  }

  /**
   * The image display set OHIF currently has for a series (the one in the
   * active viewport when several), or null when the series is not loaded.
   */
  findDisplaySetForSeries(seriesInstanceUID: string): OhifDisplaySet | null {
    const s = this.getWindow()?.services;
    if (!s) return null;
    let hits: OhifDisplaySet[];
    try {
      hits = s.displaySetService
        .getActiveDisplaySets()
        .filter((d) => d.SeriesInstanceUID === seriesInstanceUID && d.imageIds?.length);
    } catch {
      return null;
    }
    const active = this.tryActiveDisplaySet();
    const ds = hits.find((d) => d.displaySetInstanceUID === active?.displaySetInstanceUID) ?? hits[0] ?? null;
    return ds ? this.remember(ds) : null;
  }

  private displaySet(uid?: string): OhifDisplaySet {
    let ds = uid ? this.services().displaySetService.getDisplaySetByUID(uid) : this.tryActiveDisplaySet();
    if (!ds && uid) {
      // A UID from before OHIF rebuilt its display sets: same series, new UID.
      const series = this.seriesByDisplaySet.get(uid);
      if (series) {
        ds = this.findDisplaySetForSeries(series) ?? undefined;
        if (!ds) {
          throw new Error('The viewer no longer shows this series (it was reloaded or navigated away). Open the study again.');
        }
      }
    }
    if (!ds) throw new Error('No image series is displayed in OHIF');
    if (!ds.imageIds?.length) throw new Error(`Series "${ds.SeriesDescription ?? ds.Modality ?? ''}" has no images`);
    return this.remember(ds);
  }

  /**
   * Patient ID, study and series description of a display set, for the
   * screen only: never log or store them. Null while the viewer has no such
   * display set.
   */
  studyText(displaySetInstanceUID: string, converted: boolean): StudyText | null {
    try {
      return studyTextOf(this.getWindow()?.services?.displaySetService.getDisplaySetByUID(displaySetInstanceUID), converted);
    } catch {
      return null;
    }
  }

  /** Index (in display-set order) of the slice shown in the active viewport. */
  getCurrentSliceIndex(): number {
    const s = this.services();
    const vp = s.cornerstoneViewportService?.getCornerstoneViewport(s.viewportGridService.getActiveViewportId());
    const k = vp?.getCurrentImageIdIndex?.();
    if (typeof k !== 'number') throw new Error('No slice is displayed');
    return k;
  }

  /**
   * The plane shown in the active viewport, as a plane of the display set's
   * voxel grid (axial, coronal or sagittal). Throws for oblique views.
   */
  async getViewPlane(displaySetInstanceUID?: string): Promise<ViewPlane> {
    const s = this.services();
    const ds = this.displaySet(displaySetInstanceUID);
    const vpId = s.viewportGridService.getActiveViewportId();
    if (!s.viewportGridService.getDisplaySetsUIDsForViewport(vpId)?.includes(ds.displaySetInstanceUID)) {
      throw new Error('The active viewport does not show this series');
    }
    const g = await this.geometryOf(ds);
    const vp = s.cornerstoneViewportService?.getCornerstoneViewport(vpId);
    const cam = vp?.getCamera?.();
    if (cam?.viewPlaneNormal && cam.focalPoint) {
      const plane = planeFromCamera(g, cam.viewPlaneNormal, cam.focalPoint);
      if (!plane) throw new Error('The viewport shows an oblique plane; SAM runs on axial, coronal or sagittal planes only');
      return plane;
    }
    // Stack viewport without a camera API: the displayed image is the plane.
    const k = this.getCurrentSliceIndex();
    const n = g.direction.slice(6, 9).map(Math.abs);
    const major = n.indexOf(maxOf(n));
    return { axis: 2, index: k, orientation: major === 0 ? 'sagittal' : major === 1 ? 'coronal' : 'axial' };
  }

  /** Scroll the active viewport to its middle slice. */
  /**
   * Show an annotation series (DICOM-SEG, RTSTRUCT, SR) that OHIF has loaded
   * on the image series it references, in the active viewport: what a
   * double-click on its thumbnail does. For SEG and RTSTRUCT, waits until
   * the segmentation exists and throws with the viewer's error otherwise.
   */
  async showAnnotationSeries(seriesUID: string, timeoutMs = 60_000): Promise<void> {
    const s = this.services();
    const ds = s.displaySetService.getActiveDisplaySets().find((d) => d.SeriesInstanceUID === seriesUID);
    if (!ds) throw new Error('The viewer did not load the annotation series.');
    // OHIF names the segmentation after the SeriesDescription; dcmjs's
    // "Research Derived series" says nothing.
    const better = annotationSeriesLabel({ ...(ds.instance ?? {}), Modality: ds.Modality, SeriesDescription: ds.SeriesDescription });
    if (better) ds.SeriesDescription = better;
    const known = new Set(s.segmentationService.getSegmentations().map((x) => x.segmentationId));
    const viewportId = s.viewportGridService.getActiveViewportId();
    this.viewerErrors = [];
    this.stopLateSettle?.();
    const hydration =
      ds.Modality === 'SEG' || ds.Modality === 'RTSTRUCT' ? this.watchHydration(viewportId, ds.displaySetInstanceUID, known) : null;
    let handedOver = false;
    try {
      s.viewportGridService.setDisplaySetsForViewport?.({ viewportId, displaySetInstanceUIDs: [ds.displaySetInstanceUID] });
      if (!hydration) return;
      const t0 = Date.now();
      let loadedAt = 0;
      for (;;) {
        if (hydration.loaded()) {
          // Move to the segment only on the viewport OHIF keeps: a jump made
          // on the annotation viewport it is replacing is lost, and the new
          // one opens where that viewport was when OHIF hydrated it (the
          // SEG's first segmented slice, often an almost empty edge slice).
          // OHIF may never report that viewport, so not longer than
          // settleCapMs; if it does report it later, move again then.
          loadedAt ||= Date.now();
          const settled = hydration.settled();
          if (settled !== false || Date.now() - loadedAt > this.settleCapMs) {
            await this.showNewSegment(known);
            if (settled === false) handedOver = this.jumpAgainOnLateSettle(hydration, known);
            return;
          }
        } else {
          const errors = [...new Set(this.viewerErrors)].slice(-3).join('; ');
          if (errors && Date.now() - t0 > 2_000) throw new Error(`The viewer could not load the ${ds.Modality} series (${errors}).`);
          if (Date.now() - t0 > timeoutMs) {
            throw new Error(`The viewer did not load the ${ds.Modality} series within ${Math.round(timeoutMs / 1000)} s.`);
          }
        }
        await sleep(150);
      }
    } finally {
      if (!handedOver) hydration?.stop();
    }
  }

  /**
   * After a move made without OHIF reporting the hydrated viewport: if it
   * reports it within lateSettleMs, move to the segment again, since that
   * mount put the view back where the annotation viewport was. Not once the
   * person scrolls, clicks or types in the viewer, opens something else, or
   * the segmentation is gone. Owns `hydration` from here and stops it.
   */
  private jumpAgainOnLateSettle(
    hydration: { loaded(): boolean; settled(): boolean | null; stop(): void },
    known: ReadonlySet<string>
  ): boolean {
    const w = this.getWindow();
    const seq = this.openSeq;
    const inputs = ['wheel', 'keydown', 'pointerdown', 'touchstart'];
    let moved = false;
    const onInput = () => void (moved = true);
    for (const t of inputs) w?.addEventListener?.(t, onInput, true);
    const deadline = Date.now() + this.lateSettleMs;
    const stop = () => {
      clearInterval(timer);
      for (const t of inputs) w?.removeEventListener?.(t, onInput, true);
      hydration.stop();
      if (this.stopLateSettle === stop) this.stopLateSettle = null;
    };
    const timer = setInterval(() => {
      if (moved || this.openSeq !== seq || this.getWindow() !== w || !hydration.loaded() || Date.now() > deadline) return stop();
      if (!hydration.settled()) return;
      stop();
      void this.showNewSegment(known);
    }, 150);
    this.stopLateSettle = stop;
    return true;
  }

  /**
   * Follow OHIF while it shows a SEG / RTSTRUCT in `viewportId`. OHIF mounts
   * an annotation viewport, loads the series into a segmentation, then
   * hydrates it: the viewport is mounted again on the image series it labels,
   * at the position the annotation viewport had at that moment, and
   * VIEWPORT_DATA_CHANGED is broadcast once that mount (position included)
   * is done. `loaded()`: a segmentation not in `known` exists. `settled()`:
   * that last mount has finished; null when this OHIF has no such event.
   * Subscribe before showing the series, so the event cannot be missed.
   */
  private watchHydration(
    viewportId: string,
    annotationUID: string,
    known: ReadonlySet<string>
  ): { loaded(): boolean; settled(): boolean | null; stop(): void } {
    const s = this.services();
    const loaded = () => s.segmentationService.getSegmentations().some((x) => !known.has(x.segmentationId));
    const cvs = s.cornerstoneViewportService;
    const event = cvs?.EVENTS?.VIEWPORT_DATA_CHANGED;
    if (!cvs?.subscribe || !event) return { loaded, settled: () => null, stop: () => undefined };
    let settled = false;
    const sub = cvs.subscribe(event, (payload) => {
      const p = (payload ?? {}) as { viewportId?: string; viewportData?: { data?: unknown } };
      // Only the mount that follows the load: the annotation viewport's own
      // mount lists the annotation series, and the image viewport shown
      // before it can finish late, before anything is loaded.
      if (p.viewportId !== viewportId || !loaded()) return;
      const data = p.viewportData?.data;
      const shown = (Array.isArray(data) ? data : data ? [data] : []) as Array<{ displaySetInstanceUID?: string }>;
      if (shown.some((d) => d.displaySetInstanceUID === annotationUID)) return;
      // A mount that was replaced by a newer one before it finished.
      const current = cvs.getViewportInfo?.(viewportId)?.getViewportData?.();
      if (current && current !== p.viewportData) return;
      settled = true;
    });
    return { loaded, settled: () => settled, stop: () => sub.unsubscribe() };
  }

  private viewerShown = true;
  private focusOnShow = false;
  /** The viewer's workspace was shown or hidden (RadiologyWorkspace). */
  setViewerShown(shown: boolean): void {
    this.viewerShown = shown;
    if (shown && this.focusOnShow) this.focusViewer();
  }

  /**
   * Give the viewer keyboard focus after a study opens, so the arrow keys
   * page through slices (OHIF's hotkeys listen on its own document) without
   * a click into the viewport first.
   */
  focusViewer(): void {
    // Never while its workspace is hidden: keys would go to a viewer nobody sees (#139). It gets focus when shown.
    this.focusOnShow = !this.viewerShown;
    if (this.focusOnShow) return;
    try {
      this.getWindow()?.focus?.();
    } catch {
      /* the iframe is navigating */
    }
  }

  /**
   * Bring the segmentation just shown into view: its first segment's centre
   * when OHIF knows it, else the middle slice. Only now, with the SEG
   * viewport in place: scrolling the image viewport it replaced raced its
   * teardown ("The stack viewport has been destroyed").
   */
  private async showNewSegment(known: ReadonlySet<string>): Promise<void> {
    try {
      const s = this.services();
      const vpId = s.viewportGridService.getActiveViewportId();
      const viewport = () => s.cornerstoneViewportService?.getCornerstoneViewport(vpId);
      for (let t0 = Date.now(); !viewport()?.getCurrentImageId?.() && Date.now() - t0 < 5_000; ) await sleep(100);
      // OHIF may compute the segment's centre just after the segmentation appears.
      for (let t0 = Date.now(); Date.now() - t0 < 1_500; await sleep(100)) {
        const seg = s.segmentationService.getSegmentations().find((x) => !known.has(x.segmentationId));
        const first = Object.entries(seg?.segments ?? {})
          .map(([k, v]) => ({ index: v?.segmentIndex ?? Number(k), stats: v?.cachedStats }))
          .find((x) => x.index > 0);
        if (!seg || !first || !s.segmentationService.jumpToSegmentCenter) break;
        if (first.stats?.center || first.stats?.namedStats?.center) {
          s.segmentationService.jumpToSegmentCenter(seg.segmentationId, first.index, vpId, 0.9, false);
          return;
        }
      }
      const vp = viewport();
      const n = vp?.getImageIds?.().length ?? 0;
      if (vp?.element && n > 1) await this.win().cornerstone?.utilities?.jumpToSlice?.(vp.element, { imageIndex: Math.floor(n / 2) });
    } catch {
      /* cosmetic only */
    }
  }

  /* --------------------------------- Slices --------------------------------
   *
   * Two numberings, kept apart everywhere:
   *
   *  - Bridge numbering (`index`, `sliceIndex`, a plane's `index`): planes of
   *    the series' voxel grid from 0, along the voxel axis a viewport looks
   *    along (0 = columns / sagittal, 1 = rows / coronal, 2 = images of the
   *    series / axial here). goToSlice, slice-changed, getViewPlane,
   *    readSegmentation, the plane writes and listMeasurements all use it, on
   *    stack and three-plane views alike. On a stack view it is
   *    getCurrentSliceIndex().
   *  - Reader numbering ({@link ReaderSliceNumber}): what the viewport's
   *    overlay shows the reader, "I: 29 (126/154)". A three-plane viewport
   *    can count its slices the other way round (on the example CT the
   *    coronal viewport's 172/242 is bridge row 70), and the Instance Number
   *    need not follow the image order.
   *    Show a reader readerSliceNumber() or SliceInfo.reader, never `index`.
   */

  /** The active cornerstone viewport, or undefined while OHIF has none. */
  private activeViewport() {
    try {
      const s = this.services();
      return s.cornerstoneViewportService?.getCornerstoneViewport(s.viewportGridService.getActiveViewportId());
    } catch {
      return undefined;
    }
  }

  /** A cornerstone viewport by id, or undefined. */
  private viewportById(viewportId: string) {
    try {
      return this.services().cornerstoneViewportService?.getCornerstoneViewport(viewportId);
    } catch {
      return undefined;
    }
  }

  /** The image display set a viewport shows (its first), or null. */
  private displaySetOfViewport(viewportId: string): OhifDisplaySet | null {
    try {
      const s = this.services();
      const uid = s.viewportGridService.getDisplaySetsUIDsForViewport(viewportId)?.[0];
      const ds = (uid && s.displaySetService.getDisplaySetByUID(uid)) || null;
      return ds ? this.remember(ds) : null;
    } catch {
      return null;
    }
  }

  /** Scroll the active viewport to `index`: cornerstone's jumpToSlice, else the viewport's own API. */
  private async scrollActiveViewport(index: number): Promise<void> {
    await this.scrollViewport(this.activeViewport(), index);
  }

  /** Scroll a viewport to its own slice `index` (the viewport's numbering, not the bridge's). */
  private async scrollViewport(vp: ReturnType<OhifBridge['activeViewport']>, index: number): Promise<void> {
    this.stopLateSettle?.();
    if (!vp?.element) return;
    try {
      const jump = this.win().cornerstone?.utilities?.jumpToSlice;
      if (!jump) throw new Error('no jumpToSlice');
      await jump(vp.element, { imageIndex: index });
    } catch {
      await vp.setImageIdIndex?.(index);
    }
  }

  /**
   * The slice a viewport (default: the active one) shows, in bridge
   * numbering, without waiting for anything. `count` is the number of planes
   * along `axis`; `mirrored` when the viewport numbers its slices against
   * that axis (a volume viewport counts along its camera, whichever way the
   * voxel axis runs). Null when nothing is shown or the view is oblique.
   */
  private viewSlice(viewportId?: string): ViewSlice | null {
    try {
      const id = viewportId ?? this.services().viewportGridService.getActiveViewportId();
      const vp = this.viewportById(id);
      const k = vp?.getCurrentImageIdIndex?.();
      if (!vp || typeof k !== 'number') return null;
      const ds = this.displaySetOfViewport(id);
      const cam = vp.type && vp.type !== 'stack' ? vp.getCamera?.() : undefined;
      if (cam?.viewPlaneNormal && cam.focalPoint && ds?.imageIds?.length) {
        const g = this.gridOf(ds);
        const plane = planeFromCamera(g, cam.viewPlaneNormal, cam.focalPoint);
        if (!plane) return null;
        const listed = vp.getImageIds?.();
        return {
          viewportId: id,
          ds,
          ...plane,
          count: g.dims[plane.axis],
          mirrored: alongAxis(g, plane.axis, cam.viewPlaneNormal) < 0,
          position: k,
          ...(Array.isArray(listed) && listed.length === g.dims[2] ? { volumeImageIds: listed } : {}),
        };
      }
      // A stack viewport shows the series' own slices, in their order.
      const count = vp.getImageIds?.().length || ds?.imageIds?.length || 0;
      const orientation = ds?.imageIds?.length ? stackOrientation(this.gridOf(ds)) : 'axial';
      return { viewportId: id, ds, axis: 2, index: k, orientation, count, mirrored: false, position: k };
    } catch {
      return null; // the viewer is starting, or the series has no patient geometry
    }
  }

  /** The last active viewport OHIF announced (it applies a change a moment before announcing it). */
  private announcedActive: string | undefined;
  /** Viewport grid services whose active-viewport announcements are followed: a reload of the frame makes a new one (#220). */
  private activeWatched = new WeakSet<object>();

  /**
   * The viewport a slice call is about: `viewportId`, or the active one once
   * OHIF has applied a change of the active viewport made just before.
   * OHIF's setActiveViewportId changes its state a moment later and
   * announces the change after that (a timer), so reading the active id at
   * once can give the viewport that was active before (#149 review, M2).
   * Waits at most a second.
   */
  private async resolveViewportId(viewportId?: string): Promise<string> {
    const s = this.services();
    if (viewportId !== undefined) {
      if (typeof viewportId !== 'string' || !this.viewportById(viewportId)) throw new Error(`The viewer has no viewport "${String(viewportId)}"`);
      return viewportId;
    }
    const w = this.win();
    const grid = s.viewportGridService;
    if (!this.activeWatched.has(grid)) {
      this.activeWatched.add(grid);
      // What the previous viewer document announced says nothing about this one.
      this.announcedActive = undefined;
      const changed = grid.EVENTS?.ACTIVE_VIEWPORT_ID_CHANGED;
      if (changed) grid.subscribe(changed, (p) => (this.announcedActive = (p as { viewportId?: string } | undefined)?.viewportId));
      const layout = grid.EVENTS?.GRID_STATE_CHANGED;
      if (layout) grid.subscribe(layout, () => (this.announcedActive = undefined));
    }
    // Let an announcement OHIF has queued (a timer of the viewer window) arrive first.
    await new Promise<void>((r) => (w.setTimeout ? w.setTimeout(() => r(), 0) : setTimeout(r, 0)));
    for (const t0 = Date.now(); this.announcedActive !== undefined && grid.getActiveViewportId() !== this.announcedActive; await sleep(16)) {
      if (Date.now() - t0 > 1_000) {
        this.announcedActive = undefined; // never announced as applied: go by what OHIF says now
        break;
      }
    }
    return grid.getActiveViewportId();
  }

  /**
   * Show slice `index` in a viewport (default: the active one) and wait
   * until it is shown.
   *
   * `index` is bridge numbering (see the top of this section): planes of the
   * series' voxel grid along the axis the viewport looks along. On a stack
   * or an axial view that is also {@link getCurrentSliceIndex}. An index
   * outside the series goes to the nearest end and the result says so
   * (`clamped`); a fraction goes to the nearest slice. Pass `viewportId`
   * whenever the caller knows which viewport it means (a slice map of the
   * sagittal view): right after OHIF is told to make another viewport
   * active, "the active viewport" is not settled yet.
   *
   * Throws, in plain words, when the viewport does not exist or shows
   * nothing, the view is oblique, or the viewport did not get there within
   * {@link goToSliceWaitMs}.
   */
  async goToSlice(index: number, opts: ViewportOption = {}): Promise<SliceTarget> {
    if (!Number.isFinite(index)) throw new Error('The slice number is not a number');
    this.sliceMoves++;
    const viewportId = await this.resolveViewportId(opts.viewportId);
    const vp = this.viewportById(viewportId);
    if (!vp?.element) throw new Error('No image is shown in the viewer, so there is no slice to go to');
    const view = this.viewSlice(viewportId);
    if (!view) throw new Error('The viewport shows an oblique plane, which has no slice number. Use an axial, coronal or sagittal view.');
    const wanted = Math.round(index);
    const target = Math.max(0, view.count > 0 ? Math.min(view.count - 1, wanted) : wanted);
    await this.scrollViewport(vp, view.mirrored ? view.count - 1 - target : target);
    const arrived = () => {
      const now = this.viewSlice(viewportId);
      return now?.axis === view.axis && now.index === target;
    };
    for (const t0 = Date.now(); !arrived(); await sleep(25)) {
      if (Date.now() - t0 > this.goToSliceWaitMs) throw new Error(`The viewer did not move to slice ${target + 1}. Try again once the image is shown.`);
    }
    return { index: target, axis: view.axis, clamped: target !== wanted, viewportId };
  }

  /**
   * The slice a viewport (default: the active one, settled as in
   * {@link goToSlice}) shows: its axis and plane name, the bridge index and
   * slice count, and the number its overlay shows the reader. Throws when
   * nothing is shown or the view is oblique.
   */
  async getSliceInfo(opts: ViewportOption = {}): Promise<SliceInfo> {
    const viewportId = await this.resolveViewportId(opts.viewportId);
    const view = this.viewSlice(viewportId);
    if (!view) {
      if (!this.viewportById(viewportId)?.element) throw new Error('No image is shown in the viewer');
      throw new Error('The viewport shows an oblique plane, which has no slice number. Use an axial, coronal or sagittal view.');
    }
    const { axis, orientation, index, count } = view;
    // Without the series' geometry, the viewport's own count is all there is.
    const reader = this.readerNumber(view.ds, axis, index, view) ?? { position: view.position + 1, count, text: `${view.position + 1}/${count}` };
    return { viewportId, axis, orientation, index, count, reader };
  }

  /**
   * The number the viewer shows the reader for a plane given in bridge
   * numbering, for a slice map or a measurement list: as the overlay of
   * `viewportId` writes it when that viewport looks along the plane's axis,
   * else of the active viewport or any viewport of the grid that does; with
   * none, as a stack (axial) or the viewer's default three-plane view
   * (sagittal, coronal) would number it. Null when no series is shown or
   * the plane is outside it.
   */
  readerSliceNumber(plane: PlaneRef, opts: ViewportOption = {}): ReaderSliceNumber | null {
    try {
      const ds = (opts.viewportId ? this.displaySetOfViewport(opts.viewportId) : null) ?? this.tryActiveDisplaySet();
      if (!ds?.imageIds?.length) return null;
      return this.readerNumber(ds, plane.axis, plane.index, this.viewAlong(ds, plane.axis, opts.viewportId));
    } catch {
      return null;
    }
  }

  /** A viewport of the grid showing `ds` along `axis`: `preferred` first, then the active one, then any. */
  private viewAlong(ds: OhifDisplaySet, axis: VoxelAxis, preferred?: string): ViewSlice | null {
    const s = this.services();
    const state = s.viewportGridService.getState?.()?.viewports;
    const all = state instanceof Map ? [...state.keys()] : state ? Object.keys(state) : [];
    const ids = [preferred, s.viewportGridService.getActiveViewportId(), ...all].filter((x): x is string => typeof x === 'string');
    for (const id of new Set(ids)) {
      const v = this.viewSlice(id);
      if (v && v.axis === axis && v.ds?.displaySetInstanceUID === ds.displaySetInstanceUID) return v;
    }
    return null;
  }

  /** The reader's number for bridge plane `index` along `axis` of `ds`, numbered the way `view` numbers it. */
  private readerNumber(ds: OhifDisplaySet | null, axis: VoxelAxis, index: number, view: ViewSlice | null): ReaderSliceNumber | null {
    if (!ds?.imageIds?.length) return null;
    const g = this.gridOf(ds);
    const count = g.dims[axis];
    if (!Number.isInteger(index) || index < 0 || index >= count) return null;
    // Without a viewport along that axis: a stack counts the series' images in order; OHIF's
    // three-plane view looks along these directions (cornerstone's MPR camera defaults).
    const mirrored = view ? view.mirrored : axis === 2 ? false : alongAxis(g, axis, axis === 0 ? [1, 0, 0] : [0, -1, 0]) < 0;
    const position = (mirrored ? count - 1 - index : index) + 1;
    let instanceNumber: number | undefined;
    if (axis === 2) {
      // As OHIF's overlay: the image at the viewport's own position in the list the viewport holds. A volume
      // viewport lists its volume's images, which need not run in the series' order (so the number shown can
      // be another image's than the one drawn); a stack lists the series' images.
      const imageId = view?.volumeImageIds ? view.volumeImageIds[position - 1] : ds.imageIds[index];
      const n = parseInt(String((imageId && (this.win().cornerstone?.metaData.get('generalImageModule', imageId) as { instanceNumber?: unknown } | undefined)?.instanceNumber) ?? ''), 10);
      if (Number.isFinite(n)) instanceNumber = n;
    }
    return {
      position,
      count,
      ...(instanceNumber !== undefined ? { instanceNumber } : {}),
      text: instanceNumber !== undefined ? `I: ${instanceNumber} (${position}/${count})` : `${position}/${count}`,
    };
  }

  /**
   * Scroll the active viewport to its middle slice, the same on every engine.
   *
   * Two things made WebKit open CT_AVM on slice 1 of 154 while Chromium
   * showed slice 78: the viewport may not have its image stack yet when the
   * study first shows (the jump then does nothing), and OHIF may put the
   * viewport back on its first slice once the open settles. So: wait until
   * the viewport lists its images, jump, and for a short while afterwards
   * jump again if the viewport went back to where it started. A slice the
   * user scrolled to is left alone, and a newer open ends the watch.
   */
  async jumpToMiddleSlice(): Promise<void> {
    const seq = this.openSeq;
    try {
      if (!this.activeViewport()?.element) return;
      // An empty list means the stack is not set yet; a one-image series has one.
      const listed = () => this.activeViewport()?.getImageIds?.().length;
      for (const t0 = Date.now(); listed() === 0 && Date.now() - t0 < 5_000; ) await sleep(100);
      const n = listed() || this.tryActiveDisplaySet()?.imageIds?.length || 0;
      if (n < 2 || seq !== this.openSeq) return;
      const target = Math.floor(n / 2);
      const start = this.activeViewport()?.getCurrentImageIdIndex?.() ?? 0;
      await this.scrollActiveViewport(target);
      void this.holdSlice(target, start, seq);
    } catch {
      /* cosmetic only */
    }
  }

  /**
   * Keep the viewport on `target` against a reset to `start` (see
   * jumpToMiddleSlice): until 2.5 s pass without a reset, and never longer
   * than 6 s after the jump, with at most 5 corrections. Under load OHIF's
   * reset can come later than 2.5 s after the jump: a window fixed at the
   * jump then left the study on its first slice (#190). It stops at once
   * when the reader acts on the viewport (a key such as Home, the wheel, a
   * click or touch): a slice they went to is never taken back.
   */
  private async holdSlice(target: number, start: number, seq: number): Promise<void> {
    let retries = 0;
    const moves = this.sliceMoves;
    const jumpedAt = Date.now();
    const el = this.activeViewport()?.element as EventTarget | undefined;
    let touched = false;
    const onInput = () => (touched = true);
    const kinds = ['keydown', 'wheel', 'pointerdown', 'touchstart'];
    for (const k of kinds) el?.addEventListener?.(k, onInput, { capture: true, passive: true } as AddEventListenerOptions);
    try {
      for (let t0 = jumpedAt; Date.now() - t0 < 2_500 && Date.now() - jumpedAt < 6_000 && retries < 5; ) {
        await sleep(100);
        if (touched || seq !== this.openSeq || moves !== this.sliceMoves) return;
        const k = this.activeViewport()?.getCurrentImageIdIndex?.();
        if (typeof k !== 'number' || k === target) continue;
        if (k !== start) return; // the reader scrolled
        retries++;
        try {
          await this.scrollActiveViewport(target);
        } catch {
          return;
        }
        t0 = Date.now();
      }
    } finally {
      for (const k of kinds) el?.removeEventListener?.(k, onInput, { capture: true } as EventListenerOptions);
    }
  }

  /**
   * The images of a display set as the viewer shows them, for a 2D model:
   * one x-fastest stack (i along a row, j down a column, k the image index),
   * values with the modality rescale applied, and each image's SOP Instance
   * UID. Unlike {@link getVolume} it needs no patient geometry (a DX or CR
   * image has none); every image must have the same size.
   */
  async getImageStack(displaySetInstanceUID?: string): Promise<{
    voxels: Float32Array;
    dims: [number, number, number];
    sopInstanceUids: string[];
    displaySetInstanceUID: string;
  }> {
    const cs = this.win().cornerstone;
    if (!cs) throw new Error('cornerstone is not available in the OHIF window');
    const ds = this.displaySet(displaySetInstanceUID);
    const imageIds = ds.imageIds ?? [];
    if (!imageIds.length) throw new Error('This series has no images.');
    let voxels: Float32Array | null = null;
    let w = 0;
    let h = 0;
    const uids: string[] = [];
    for (let k = 0; k < imageIds.length; k++) {
      const id = imageIds[k]!;
      const image = await cs.imageLoader.loadAndCacheImage(id);
      const px = image.getPixelData();
      const cols = image.columns ?? 0;
      const rows = image.rows ?? 0;
      if (!voxels) {
        w = cols;
        h = rows;
        voxels = new Float32Array(w * h * imageIds.length);
      } else if (cols !== w || rows !== h) {
        throw new Error(`The images of this series differ in size (${w} × ${h}, then ${cols} × ${rows}); open one image at a time.`);
      }
      const slope = image.preScale?.scaled ? 1 : (image.slope ?? 1);
      const intercept = image.preScale?.scaled ? 0 : (image.intercept ?? 0);
      const base = k * w * h;
      for (let i = 0; i < w * h; i++) voxels[base + i] = Number(px[i]) * slope + intercept;
      const sop = cs.metaData.get('sopCommonModule', id) as { sopInstanceUID?: string } | undefined;
      uids.push(sop?.sopInstanceUID ?? `image-${k}`);
    }
    return { voxels: voxels!, dims: [w, h, imageIds.length], sopInstanceUids: uids, displaySetInstanceUID: ds.displaySetInstanceUID };
  }

  /** Read a display set (default: active viewport) as one x-fastest volume in LPS. */
  async getVolume(displaySetInstanceUID?: string): Promise<OhifVolume> {
    const w = this.win();
    const cs = w.cornerstone;
    if (!cs) throw new Error('cornerstone is not available in the OHIF window');
    const ds = this.displaySet(displaySetInstanceUID);
    const imageIds = ds.imageIds!;
    const slices = [];
    for (const imageId of imageIds) {
      const plane = cs.metaData.get('imagePlaneModule', imageId) as ImagePlane | undefined;
      if (!plane?.imagePositionPatient || !plane.rowCosines) {
        throw new Error('Series has no patient geometry (not a volumetric image series)');
      }
      const image = await cs.imageLoader.loadAndCacheImage(imageId);
      slices.push({
        plane,
        pixels: image.getPixelData(),
        prescaled: !!image.preScale?.scaled,
        slope: image.slope ?? 1,
        intercept: image.intercept ?? 0,
      });
    }
    const vol = assembleVolume(slices);
    return {
      ...vol,
      displaySetInstanceUID: ds.displaySetInstanceUID,
      imageIds: [...imageIds],
      ...(ds.Modality ? { modality: ds.Modality } : {}),
    };
  }

  /**
   * Create an OHIF labelmap segmentation on a display set and fill it from a
   * label volume in OHIF slice order (as returned by {@link getVolume}).
   * Returns the segmentation id.
   */
  async writeLabelmap(input: WriteLabelmapInput): Promise<string> {
    const w = this.win();
    const s = this.services();
    const ds = this.displaySet(input.displaySetInstanceUID);
    const imageIds = ds.imageIds!;
    const [nx, ny, nz] = input.dims;
    if (nz !== imageIds.length) {
      throw new Error(`Mask has ${nz} slices but the series has ${imageIds.length}`);
    }
    if (input.labels.length !== nx * ny * nz) throw new Error('Mask size does not match its dimensions');
    const segments: Record<number, { label: string; active?: boolean }> = {};
    const made: SegmentSpec[] = input.segments.length && !input.empty ? input.segments : [{ index: 1, label: 'Segment 1' }];
    /** The segments it keeps (none for an empty one). */
    const specs: SegmentSpec[] = input.empty ? [] : made;
    made.forEach((seg, i) => {
      segments[seg.index] = { label: seg.label, ...(i === 0 ? { active: true } : {}) };
    });
    // A scratch layer is marked before OHIF announces it, so the app's lists never show it.
    const scratchId = input.scratch ? randomId() : undefined;
    if (scratchId) this.scratchIds().add(scratchId);
    this.trackEdits();
    this.prune();
    const segmentationId = await s.segmentationService.createLabelmapForDisplaySet(ds, {
      // A preview reads as one in OHIF's own panel, whatever the tool called it.
      label: input.scratch ? SCRATCH_NAME : input.name,
      segments,
      ...(scratchId ? { segmentationId: scratchId } : {}),
    });
    if (input.scratch) {
      this.scratchIds().add(segmentationId);
      // Locked: a person's brush or eraser in another segment leaves the preview's voxels alone.
      this.quiet++;
      try {
        for (const x of specs) s.segmentationService.setSegmentLocked?.(segmentationId, x.index, true);
      } catch {
        /* the lock is a guard, not a requirement */
      } finally {
        this.quiet--;
      }
    }
    if (input.algorithm) this.provenance.recordWrite(segmentationId, input.algorithm, input.labels, specs.map((x) => x.index));
    const refs = new Map<number, SegmentLabelRef>();
    for (const x of specs) {
      if (x.labelListId && x.labelValue !== undefined) refs.set(x.index, { labelListId: x.labelListId, labelValue: x.labelValue });
    }
    if (refs.size) this.labelRefs.set(segmentationId, refs);
    const seg = s.segmentationService.getSegmentation(segmentationId);
    const lm = seg?.representationData.Labelmap;
    if (!lm?.imageIds) throw new Error('OHIF did not create a labelmap for this series');
    const refIndex = new Map(imageIds.map((id, k) => [id, k]));
    const cache = w.cornerstone!.cache;
    lm.imageIds.forEach((segImageId, idx) => {
      const ref = lm.referencedImageIds?.[idx];
      const k = ref !== undefined ? refIndex.get(ref) ?? -1 : idx;
      if (k < 0) return;
      const img = cache.getImage(segImageId);
      if (!img) return;
      const target = img.voxelManager ? img.voxelManager.getScalarData() : (img.getPixelData() as unknown as number[]);
      copyLabelSlice(input.labels, input.dims, k, target);
    });
    w.cornerstoneTools!.segmentation.triggerSegmentationEvents.triggerSegmentationDataModified(segmentationId);

    const vpId = s.viewportGridService.getActiveViewportId();
    const shownHere = s.viewportGridService.getDisplaySetsUIDsForViewport(vpId)?.includes(ds.displaySetInstanceUID);
    if (shownHere) {
      const painting = s.segmentationService.getActiveSegmentation?.(vpId)?.segmentationId;
      await s.segmentationService.addSegmentationRepresentation(vpId, { segmentationId });
      // OHIF makes the segmentation just shown the one the brush paints into: never a preview while the person has one of their own.
      if (input.scratch) this.keepPersonPainting(vpId, painting);
      specs.forEach((seg, i) => {
        try {
          s.segmentationService.setSegmentColor(vpId, segmentationId, seg.index, hexToRgba(seg.color, i));
        } catch {
          /* colour is cosmetic */
        }
      });
    }
    // Made empty: OHIF's own segment goes once the segmentation is shown (before, OHIF would set it up again).
    if (input.empty) for (const x of made) this.removeSegmentQuietly(segmentationId, x.index);
    // OHIF's statistics of the new segments arrive seconds later: an echo of this call, not news (see isEcho).
    this.recentWrites.set(segmentationId, { until: Date.now() + ECHO_WINDOW_MS, meta: this.segmentationMeta(segmentationId) });
    return segmentationId;
  }

  private markersWatched = new WeakSet<object>();
  /**
   * Orientation letters on a volume (MPR) viewport as soon as it is drawn
   * (#175). OHIF 3.13 draws a viewport's letters after a camera change that
   * its marker overlay hears; an MPR pane gets none once the overlay is
   * mounted, so the letters stayed away until the reader scrolled or zoomed
   * (ohif/tamias-boot.js looked again only 300 ms later). Once a viewport is
   * mounted with its data, frame by frame for up to two seconds: as soon as
   * the pane's marker overlay is there without letters, the camera is set
   * to itself (the picture does not move), again every few frames until the
   * letters show. On every mount (a second MPR mounts its panes again), one
   * look at a time per viewport. Stack viewports get their camera event as
   * they open. Followed per viewer document: keyed on its services, which a
   * reload of the frame replaces while the frame's window stays.
   */
  private showMarkersOnMount(w: OhifWindowLike): void {
    const cvs = w.services?.cornerstoneViewportService;
    const event = cvs?.EVENTS?.VIEWPORT_DATA_CHANGED;
    if (!cvs?.subscribe || !event || this.markersWatched.has(cvs)) return;
    this.markersWatched.add(cvs);
    /** The look under way for each viewport: a newer mount replaces it. */
    const looking = new Map<string, object>();
    const frame = (f: () => void) => (w.requestAnimationFrame ? w.requestAnimationFrame(f) : setTimeout(f, 16));
    cvs.subscribe(event, (payload) => {
      const p = (payload ?? {}) as { viewportId?: unknown; viewportData?: { data?: unknown } };
      if (typeof p.viewportId !== 'string') return;
      const viewportId = p.viewportId;
      const token = {};
      looking.set(viewportId, token);
      let frames = 0;
      let wait = 0;
      const look = () => {
        if (looking.get(viewportId) !== token) return;
        try {
          const vp = cvs.getCornerstoneViewport(viewportId);
          if (vp?.type === 'stack') return;
          const box = vp?.element?.isConnected ? markerBox(vp.element) : null;
          if (box?.querySelector('.orientation-marker')) return; // letters shown
          if (vp?.getCamera && vp.setCamera && box && wait-- <= 0) {
            vp.setCamera(vp.getCamera());
            vp.render?.();
            wait = 10;
          }
        } catch {
          return; // the viewport went away in the meantime
        }
        if (++frames < 120) frame(look);
      };
      frame(look);
    });
  }

  /** The measurements as the leave-the-page check reads them (lib/state/unsaved-work.ts). */
  marksForWork(): MarkForWork[] {
    const m = this.getWindow()?.services?.measurementService;
    if (!m) return [];
    // Overlays are never measurements (addReadOnly); should one be listed all the same, it is not the reader's work.
    const overlay = (uid: string) => uid.startsWith(OVERLAY_UID_PREFIX) || uid.startsWith('tamias-box-');
    return m.getMeasurements().filter((x) => !overlay(String(x.uid ?? ''))).map((x) => ({
      uid: String(x.uid ?? ''),
      label: String(x.label ?? ''),
      shape: JSON.stringify(x.points ?? null),
      // Read in from a structured report: OHIF keeps the image it came from.
      ...(x.predecessorImageId ? { loaded: true } : {}),
    }));
  }

  /**
   * A segmentation that came with the study: OHIF made it from a DICOM-SEG or
   * RTSTRUCT display set of the study (one it made for a new segmentation is
   * marked `madeInClient`).
   */
  private fromStudy(segmentationId: string): boolean {
    try {
      const ds = this.getWindow()?.services?.displaySetService.getDisplaySetByUID(segmentationId) as
        | (OhifDisplaySet & { madeInClient?: boolean })
        | undefined;
      return !!ds && (ds.Modality === 'SEG' || ds.Modality === 'RTSTRUCT') && !ds.madeInClient;
    } catch {
      return false;
    }
  }

  /** A checksum of a labelmap's voxels, read where the viewer keeps them; null when it has none (contours). */
  private labelChecksum(segmentationId: string): string | null {
    const w = this.getWindow();
    try {
      const seg = w?.services?.segmentationService.getSegmentation(segmentationId) as
        | { representationData?: { Labelmap?: { imageIds?: string[] } } }
        | undefined;
      const ids = seg?.representationData?.Labelmap?.imageIds;
      const cache = (w?.cornerstone as { cache?: { getImage(id: string): unknown } } | undefined)?.cache;
      if (!ids?.length || !cache) return null;
      const parts: string[] = [];
      for (const id of ids) {
        const img = cache.getImage(id) as
          | { voxelManager?: { getScalarData(): ArrayLike<number> }; getPixelData?(): ArrayLike<number> }
          | undefined;
        const px = img?.voxelManager ? img.voxelManager.getScalarData() : img?.getPixelData?.();
        parts.push(px ? bufferSignature(px) ?? '0' : '-');
      }
      return parts.join('.');
    } catch {
      return null;
    }
  }

  /** How each segmentation of the study's own looked when it came, by id. */
  private studyLabels = new Map<string, string | null>();

  /** Note how a segmentation of the study's own looks now, as it came (`force`: it has just finished loading). */
  private noteAsLoaded(segmentationId: string, force = false): void {
    if (!force && this.studyLabels.has(segmentationId)) return;
    if (this.fromStudy(segmentationId)) this.studyLabels.set(segmentationId, this.labelChecksum(segmentationId));
  }

  /**
   * A segmentation's part of the work a reload would lose (#152), or null.
   * One made here counts once labels were drawn or written in it, while it
   * has a segment (an empty one, or one whose only Keep was undone, holds
   * nothing to lose). One that came with the study (DICOM-SEG, RTSTRUCT)
   * counts only once its voxels differ from how they came: the viewer may
   * announce its labels as changed while it shows them, with nothing changed.
   */
  segmentationWork(segmentationId: string): WorkPart | null {
    if (!this.fromStudy(segmentationId)) {
      // No segment left (an empty one made here, or its only Keep undone): nothing to lose.
      const seg = this.getWindow()?.services?.segmentationService.getSegmentation(segmentationId);
      if (seg && !Object.values(seg.segments).some((v) => !!v)) return null;
      // Made for the brush (#186): nothing to lose until something is painted in it.
      if (this.blankForBrush(segmentationId)) return null;
      return segmentationPart(segmentationId);
    }
    if (!this.studyLabels.has(segmentationId)) {
      this.noteAsLoaded(segmentationId);
      return null;
    }
    const now = this.labelChecksum(segmentationId);
    if (now === this.studyLabels.get(segmentationId)) return null;
    return { key: segmentationKey(segmentationId), signature: now ?? 'changed' };
  }

  /**
   * Follow OHIF's segmentation events in the current viewer document: a data
   * change marks the segmentation as possibly edited (the export then checks
   * which segments really changed); a removed segmentation is forgotten.
   */
  private trackEdits(): void {
    const w = this.getWindow();
    const svc = w?.services?.segmentationService;
    // Keyed by the service: OHIF may make its services again in the same document.
    if (!w || !svc || this.editWatched.has(svc)) return;
    this.editWatched.add(svc);
    // A new viewer document: what was kept about the old one's segmentations is of no use.
    this.addedSegments.clear();
    this.recentWrites.clear();
    this.watchRemovals(w);
    this.guardBrush(w);
    // The study's own segmentations already here: as they are, they came with it.
    try {
      for (const x of svc.getSegmentations?.() ?? []) this.noteAsLoaded((x as { segmentationId: string }).segmentationId);
      measurementsPart(this.marksForWork());
    } catch {
      /* the viewer document is going away */
    }
    const idOf = (payload: unknown): string | undefined => {
      const id = (payload as { segmentationId?: unknown } | null)?.segmentationId;
      return typeof id === 'string' ? id : undefined;
    };
    const modified = svc.EVENTS?.SEGMENTATION_DATA_MODIFIED;
    if (modified) {
      svc.subscribe(modified, (p) => {
        const id = idOf(p);
        this.provenance.markModified(id);
        // Changed labels are work a reload would lose until they are exported (#152).
        // The study's own segmentations are compared with how they came instead (segmentationWork).
        if (id === undefined) noteSegmentationsEdited(this.listSegmentations().map((x) => x.segmentationId));
        else {
          this.noteAsLoaded(id);
          noteSegmentationEdited(id);
        }
        // Labels changed by somebody else (a brush, undo): what follows is no longer only the echo of a bridge write.
        if (this.quiet === 0) {
          if (id) this.recentWrites.delete(id);
          else this.recentWrites.clear();
        }
      });
    }
    // A DICOM-SEG or RTSTRUCT of the study: how it looks when it has finished
    // loading is how it came (saved work). One that loaded before this was
    // listening was noted above.
    const loaded = svc.EVENTS?.SEGMENTATION_LOADING_COMPLETE;
    if (loaded) {
      svc.subscribe(loaded, (p) => {
        const id = idOf(p);
        if (id) this.noteAsLoaded(id, true);
      });
    }
    // A measurement as it came from the study (a structured report) is saved work too.
    const marks = w.services?.measurementService;
    const added = marks?.EVENTS?.MEASUREMENT_ADDED;
    if (marks && added) marks.subscribe(added, () => void measurementsPart(this.marksForWork()));
    const removed = svc.EVENTS?.SEGMENTATION_REMOVED;
    if (removed) {
      svc.subscribe(removed, (p) => {
        const id = idOf(p);
        if (id) this.forgetSegmentation(id);
        this.prune();
      });
    }
    const changed = svc.EVENTS?.SEGMENTATION_MODIFIED;
    if (changed) {
      svc.subscribe(changed, (p) => {
        const id = idOf(p);
        // Put back: the bridge has told everyone already, so this announcement of the viewer's is not passed on.
        if (id && this.quiet === 0 && this.restoreDroppedSegments(id) && p && typeof p === 'object') this.echoDecisions.set(p, true);
      });
    }
    const representation = svc.EVENTS?.SEGMENTATION_REPRESENTATION_MODIFIED;
    if (representation) {
      svc.subscribe(representation, (p) => {
        const vp = (p as { viewportId?: unknown } | null)?.viewportId;
        if (this.quiet === 0) this.keepPersonPainting(typeof vp === 'string' ? vp : undefined);
      });
    }
    // Another study opened in the same document: its segmentations go without a removal event.
    const ds = w.services?.displaySetService;
    for (const name of ['DISPLAY_SETS_ADDED', 'DISPLAY_SETS_REMOVED']) {
      const key = ds?.EVENTS?.[name];
      if (key) ds!.subscribe(key, () => this.prune());
    }
  }

  /**
   * Record a person's deletion of a segment as it happens: OHIF's
   * removeSegment (what the panel's Delete calls) is wrapped once per viewer
   * document. OHIF 3.13.18 clears the voxels of only the first segment
   * deleted in a segmentation, so the voxels cannot tell a deletion from
   * OHIF's statistics dropping a segment (#149 review, N1).
   */
  private watchRemovals(w: OhifWindowLike): void {
    const svc = w.services?.segmentationService as (NonNullable<OhifWindowLike['services']>['segmentationService'] & { __tamiasWrapped?: boolean }) | undefined;
    const original = svc?.removeSegment;
    if (!svc || !original || svc.__tamiasWrapped) return;
    svc.__tamiasWrapped = true;
    svc.removeSegment = function (this: unknown, segmentationId: string, segmentIndex: number, options?: { skipRecordingHistory?: boolean }) {
      if (!w.__tamiasBridgeRemoving && typeof segmentationId === 'string' && Number.isInteger(segmentIndex)) {
        const all = (w.__tamiasRemovedSegments ??= new Map());
        const set = all.get(segmentationId) ?? new Set<number>();
        set.add(segmentIndex);
        all.set(segmentationId, set);
      }
      return original.call(this, segmentationId, segmentIndex, options);
    };
  }

  /** Record `value` as deleted by the person from a segmentation (see {@link watchRemovals}). */
  private noteRemovedByPerson(segmentationId: string, value: number): void {
    const w = this.getWindow();
    if (!w) return;
    const all = (w.__tamiasRemovedSegments ??= new Map());
    const set = all.get(segmentationId) ?? new Set<number>();
    set.add(value);
    all.set(segmentationId, set);
  }

  /** Segment values a person deleted from a segmentation of the viewer document as it is now. */
  private removedByPerson(segmentationId: string): Set<number> | undefined {
    return this.getWindow()?.__tamiasRemovedSegments?.get(segmentationId);
  }

  /**
   * True while a person is in the middle of a labelmap stroke (brush,
   * eraser, threshold brush): cornerstone's tool then holds its edit data and
   * an open undo step, pushed on the history at mouse-up.
   */
  private strokeInProgress(): boolean {
    try {
      const groups = this.getWindow()?.cornerstoneTools?.ToolGroupManager?.getAllToolGroups?.() ?? [];
      for (const g of groups) {
        for (const tool of Object.values(g?._toolInstances ?? {})) {
          const t = tool as { createMemo?: unknown; _editData?: unknown; memo?: unknown } | null;
          if (t && typeof t.createMemo === 'function' && t._editData && t.memo) return true;
        }
      }
    } catch {
      /* no tool state to read: no stroke known */
    }
    return false;
  }

  /** Resolves once no stroke is in progress (at once when none is); throws after {@link STROKE_WAIT_MS}. */
  private async strokeEnded(): Promise<void> {
    if (!this.strokeInProgress()) return;
    const until = Date.now() + STROKE_WAIT_MS;
    while (this.strokeInProgress()) {
      if (Date.now() >= until) throw new Error(STROKE_REFUSED);
      await sleep(40);
    }
  }

  /** Remove a segment as the bridge (undo of a write that added it): no step on OHIF's history, not a person's deletion. */
  private removeSegmentQuietly(segmentationId: string, value: number): boolean {
    const w = this.getWindow();
    const svc = w?.services?.segmentationService;
    if (!w || !svc?.removeSegment) return false;
    w.__tamiasBridgeRemoving = (w.__tamiasBridgeRemoving ?? 0) + 1;
    this.quiet++;
    try {
      svc.removeSegment(segmentationId, value, { skipRecordingHistory: true });
      return true;
    } catch {
      return false;
    } finally {
      this.quiet--;
      w.__tamiasBridgeRemoving--;
    }
  }

  /**
   * Drop what is kept about segmentations the viewer no longer has (another
   * study opened in the same document removes them without an event) and
   * about segments added more than a minute ago.
   */
  private prune(): void {
    const w = this.getWindow();
    const svc = w?.services?.segmentationService;
    if (!svc) return;
    const gone = new Set<string>();
    for (const id of [...this.addedSegments.keys(), ...this.recentWrites.keys(), ...this.labelRefs.keys(), ...(w.__tamiasRemovedSegments?.keys() ?? [])]) {
      if (!svc.getSegmentation(id)) gone.add(id);
    }
    for (const id of gone) this.forgetSegmentation(id);
    const now = Date.now();
    for (const [id, kept] of this.addedSegments) {
      for (const [value, k] of kept) if (now > k.until) kept.delete(value);
      if (!kept.size) this.addedSegments.delete(id);
    }
  }

  /**
   * Viewports paint into a person's segmentation, never into a scratch
   * layer, while the person has one there: when OHIF makes a preview the
   * active segmentation (it does with any segmentation it has just shown, and
   * a click on the preview in its panel does), the person's is made active
   * again. With no segmentation of the person's in the viewport, the preview
   * stays active (#149 review, N4) until a labelmap tool is in hand: then an
   * empty one of the person's is made and painted into (#186).
   */
  private keepPersonPainting(viewportId?: string, previous?: string): void {
    const svc = this.getWindow()?.services?.segmentationService;
    if (!svc?.getActiveSegmentation || !svc.setActiveSegmentation || this.guarding) return;
    let vps: string[];
    try {
      vps = viewportId ? [viewportId] : [this.services().viewportGridService.getActiveViewportId()];
    } catch {
      return;
    }
    const scratch = this.scratchIds();
    this.guarding = true;
    try {
      for (const vp of vps) {
        const active = svc.getActiveSegmentation(vp)?.segmentationId;
        if (active && !scratch.has(active)) {
          this.personPainting.set(vp, active);
          continue;
        }
        if (!active) continue;
        const shownHere = (id: string) => !!svc.getSegmentation(id) && !scratch.has(id) && (svc.getViewportIdsWithSegmentation?.(id) ?? [vp]).includes(vp);
        const wanted = [previous, this.personPainting.get(vp)].find((id): id is string => !!id && shownHere(id)) ?? svc.getSegmentations().map((x) => x.segmentationId).find(shownHere);
        if (wanted) svc.setActiveSegmentation(vp, wanted);
        // None of the person's here, and the brush (or another labelmap tool) is in hand: one is made for it (#186).
        else if (this.labelmapToolActive(vp)) void this.segmentationForBrush(vp, active);
      }
    } catch {
      /* the viewer document is going away */
    } finally {
      this.guarding = false;
    }
  }

  /**
   * True when the primary mouse tool of a viewport paints labels: a brush,
   * an eraser, a threshold brush, a scissor (cornerstone's labelmap tools
   * have getOperationData), or one of the labelmap tools without it that
   * still write into the active segmentation (#186). Every annotation tool
   * (Length, Probe, a rectangle) has createMemo too: that tells nothing.
   */
  private labelmapToolActive(viewportId: string): boolean {
    const w = this.getWindow();
    try {
      const vp = w?.services?.cornerstoneViewportService?.getCornerstoneViewport(viewportId);
      const g = w?.cornerstoneTools?.ToolGroupManager?.getToolGroupForViewport?.(viewportId, vp?.renderingEngineId);
      const name = g?.getActivePrimaryMouseButtonTool?.();
      if (!name) return false;
      const tool = g?._toolInstances?.[name] as { getOperationData?: unknown } | undefined;
      return typeof tool?.getOperationData === 'function' || LABELMAP_TOOLS_WITHOUT_OPERATION_DATA.has(name);
    } catch {
      return false;
    }
  }

  /**
   * True when a stroke in `viewportId` would paint into a tool's preview:
   * a preview is the viewport's active segmentation and a labelmap tool is
   * in hand (the person has no segmentation of their own shown there).
   */
  private wouldPaintPreview(viewportId: string): boolean {
    try {
      const active = this.getWindow()?.services?.segmentationService.getActiveSegmentation?.(viewportId)?.segmentationId;
      return !!active && this.isScratch(active) && this.labelmapToolActive(viewportId);
    } catch {
      return false;
    }
  }

  /** What is kept about the segmentations made for the brush, in the viewer document as it is now. */
  private brushState(): NonNullable<OhifWindowLike['__tamiasBrush']> {
    const w = this.getWindow();
    if (!w) return { making: new Map(), blank: new Map() };
    return (w.__tamiasBrush ??= { making: new Map(), blank: new Map() });
  }

  /**
   * True when this bridge acts for the brush in its viewer document: the
   * one that started following it last. The app has one bridge; a second
   * one (a test's, bundled apart) takes over, so only one makes a
   * segmentation for the brush, and it is the code under test.
   */
  private ownsBrush(): boolean {
    const owner = this.getWindow()?.__tamiasBrush?.owner;
    return !owner || owner === this;
  }

  /** True when a segmentation made for the brush holds nothing yet (#186). */
  private blankForBrush(segmentationId: string): boolean {
    const blank = this.getWindow()?.__tamiasBrush?.blank;
    return !!blank?.has(segmentationId) && this.labelChecksum(segmentationId) === blank.get(segmentationId);
  }

  /**
   * Give the brush in `viewportId` a segmentation of the person's to paint
   * into, in place of the preview `scratchId` (#186). One of the person's on
   * the preview's series that the viewport does not show yet (the one made
   * for the brush first, as in a pane MPR has just opened) is shown there
   * and made active. Only when there is none is a new one made: empty (one
   * segment, nothing painted), shown and made the one painted into. A
   * person's strokes never land in a tool's preview, which is not saved,
   * exported or warned about. One made here is not work to lose, and is not
   * listed, until something is painted in it. True once the brush has one.
   */
  private segmentationForBrush(viewportId: string, scratchId: string): Promise<boolean> {
    if (!this.ownsBrush()) return Promise.resolve(false);
    const state = this.brushState();
    const making = state.making.get(scratchId);
    if (making) return making;
    const run = (async () => {
      try {
        const svc = this.services().segmentationService;
        const { ds, dims } = this.labelPlanes(scratchId);
        const onSeries = (id: string) => {
          const seg = svc.getSegmentation(id);
          return !!seg && !this.isScratch(id) && this.displaySetForSegmentation(seg)?.displaySetInstanceUID === ds.displaySetInstanceUID;
        };
        let id = [...state.blank.keys(), ...svc.getSegmentations().map((x) => x.segmentationId)].find(onSeries);
        if (!id) {
          id = await this.writeLabelmap({
            labels: new Uint8Array(dims[0] * dims[1] * dims[2]),
            dims,
            name: BRUSH_SEGMENTATION_NAME,
            segments: [{ index: 1, label: 'Segment 1' }],
            displaySetInstanceUID: ds.displaySetInstanceUID,
          });
          state.blank.set(id, this.labelChecksum(id));
        }
        if (svc.getActiveSegmentation?.(viewportId)?.segmentationId !== id) {
          if (!(svc.getViewportIdsWithSegmentation?.(id) ?? []).includes(viewportId)) await svc.addSegmentationRepresentation(viewportId, { segmentationId: id });
          svc.setActiveSegmentation?.(viewportId, id);
        }
        const seg = svc.getSegmentation(id);
        if (seg && !Object.values(seg.segments).some((v) => v?.active)) {
          const first = Object.keys(seg.segments).find((k) => !!seg.segments[k]);
          if (first !== undefined) svc.setActiveSegment?.(id, Number(first));
        }
        this.personPainting.set(viewportId, id);
        return true;
      } catch {
        // The preview went in the meantime: nothing to paint into it, nothing to say.
        if (this.getWindow()?.services?.segmentationService.getSegmentation(scratchId)) {
          this.getWindow()?.services?.uiNotificationService?.show({ title: 'Segmentation', message: BRUSH_REFUSED, type: 'warning' });
        }
        return false;
      } finally {
        state.making.delete(scratchId);
      }
    })();
    state.making.set(scratchId, run);
    return run;
  }

  /** A stroke that would have painted into a preview was held back: once the brush has a segmentation, say so (L1). */
  private strokeHeld(viewportId: string): void {
    const active = this.getWindow()?.services?.segmentationService.getActiveSegmentation?.(viewportId)?.segmentationId;
    this.keepPersonPainting(viewportId);
    const making = active ? this.brushState().making.get(active) : undefined;
    void making?.then((ok) => {
      if (ok) this.getWindow()?.services?.uiNotificationService?.show({ title: 'Segmentation', message: BRUSH_READY, type: 'info' });
    });
  }

  /**
   * Keep the person's brush out of a tool's preview (#186): when a labelmap
   * tool is made active while a preview is the segmentation painted into, a
   * segmentation of the person's is given to it; a stroke that would still
   * start in a preview (before that one is ready) is held back, not painted.
   * Listened to once per viewer window, on behalf of the bridge that owns the brush (see ownsBrush).
   */
  private guardBrush(w: OhifWindowLike): void {
    const state: NonNullable<OhifWindowLike['__tamiasBrush']> = (w.__tamiasBrush ??= { making: new Map(), blank: new Map() });
    // This bridge acts from now on: the listeners below, added once, call whichever bridge owns the brush.
    state.owner = this;
    state.onToolActivated = () => {
      if (this.quiet === 0) this.keepPersonPainting();
    };
    state.onPress = (vp) => {
      if (!this.wouldPaintPreview(vp)) return false;
      this.strokeHeld(vp);
      return true;
    };
    if (state.guarded) return;
    state.guarded = true;
    const activated = w.cornerstoneTools?.Enums?.Events?.TOOL_ACTIVATED ?? 'CORNERSTONE_TOOLS_TOOL_ACTIVATED';
    try {
      w.cornerstone?.eventTarget?.addEventListener(activated, () => state.onToolActivated?.());
    } catch {
      /* no event target: the stroke guard below still holds */
    }
    const hold = (e: Event) => {
      if ((e as MouseEvent).button !== undefined && (e as MouseEvent).button !== 0) return;
      const el = (e.target as Element | null)?.closest?.('[data-viewport-uid]');
      const vp = el?.getAttribute('data-viewport-uid');
      if (!vp || !state.onPress?.(vp)) return;
      e.stopImmediatePropagation();
      e.preventDefault();
    };
    // On the document, caught on the way down (capture): before the viewport's own listeners.
    w.document?.addEventListener?.('mousedown', hold, true);
    w.document?.addEventListener?.('touchstart', hold, true);
  }


  /** Set while {@link keepPersonPainting} changes the active segmentation itself. */
  private guarding = false;
  /** By viewport: the person's segmentation it last painted into. */
  private personPainting = new Map<string, string>();

  /**
   * Segments a plane write added, by segmentation, kept for a minute: OHIF
   * 3.13.18 computes segment statistics on a copy of the segment list taken
   * when it starts (a second after a change of labels) and writes that copy
   * back when it is done, seconds later on a large series. A segment added in
   * between leaves the list while its voxels stay (#149: seen on the example
   * CT). Such a segment is put back, with its name and colour.
   */
  private addedSegments = new Map<string, Map<number, { label?: string; color?: number[]; token: string; until: number }>>();

  /**
   * Put back segments a plane write added that OHIF dropped from the list
   * (see {@link addedSegments}). Never one a person deleted (recorded as it
   * happens, see {@link watchRemovals}), and never one whose voxels are gone.
   * True when it put one back (and told everyone).
   */
  private restoreDroppedSegments(segmentationId: string): boolean {
    const kept = this.addedSegments.get(segmentationId);
    const svc = this.getWindow()?.services?.segmentationService;
    const seg = svc?.getSegmentation(segmentationId);
    if (!kept || !svc?.addSegment || !seg) return false;
    let token: string | undefined;
    const removed = this.removedByPerson(segmentationId);
    for (const [value, k] of kept) {
      if (Date.now() > k.until || removed?.has(value)) {
        kept.delete(value);
        continue;
      }
      if (seg.segments[String(value)]) continue;
      // Dropped by the statistics: its voxels are still there. Without voxels there is nothing to put back.
      let held = false;
      try {
        held = holdsValue(this.labelPlanes(segmentationId).slices, value);
      } catch {
        held = false;
      }
      if (!held) {
        kept.delete(value);
        continue;
      }
      const painting = Object.entries(seg.segments).find(([, v]) => v?.active)?.[0];
      this.quiet++;
      try {
        svc.addSegment(segmentationId, {
          segmentIndex: value,
          ...(k.label ? { label: k.label } : {}),
          ...(k.color ? { color: k.color } : {}),
          ...(this.isScratch(segmentationId) ? { isLocked: true } : {}),
        });
        if (painting !== undefined) svc.setActiveSegment?.(segmentationId, Number(painting));
      } catch {
        continue;
      } finally {
        this.quiet--;
      }
      token = k.token;
    }
    if (!kept.size) this.addedSegments.delete(segmentationId);
    if (token === undefined) return false;
    this.recentWrites.set(segmentationId, { until: Date.now() + ECHO_WINDOW_MS, meta: this.segmentationMeta(segmentationId) });
    this.announce({ type: 'segmentations-changed', source: 'bridge', token, segmentationId });
    return true;
  }

  /** Drop what the bridge keeps about a segmentation that is gone. */
  private forgetSegmentation(segmentationId: string): void {
    this.provenance.forget(segmentationId);
    this.labelRefs.delete(segmentationId);
    this.scratchIds().delete(segmentationId);
    this.recentWrites.delete(segmentationId);
    this.addedSegments.delete(segmentationId);
    this.getWindow()?.__tamiasBrush?.blank.delete(segmentationId);
    this.getWindow()?.__tamiasRemovedSegments?.delete(segmentationId);
  }

  /** Tell every subscriber of a change the bridge made itself. */
  private announce(e: BridgeEvent): void {
    for (const cb of [...this.listeners]) cb(e);
  }

  /* -------------------------- Writing into labels --------------------------
   *
   * Scratch rules: a scratch segmentation (WriteLabelmapInput.scratch) is a
   * tool's live preview. It is drawn, and OHIF's own segmentation panel
   * lists it (OHIF 3.13.18 offers no way to filter that panel), but the
   * bridge leaves it out of listSegmentations() unless asked, so the app's
   * lists, Export step, close-study warning and Benchmark pickers never see
   * it; readSegmentation() and dicomSegBytes() refuse it; writes into it are
   * not put on the undo history; removeSegmentation() removes it (and, by
   * default, only it). A tool keeps the result in the person's segmentation
   * with writePlane(s)IntoSegmentation and `origin`.
   */

  /** Ids of the scratch segmentations of the viewer document as it is now. */
  private scratchIds(): Set<string> {
    const w = this.getWindow();
    if (!w) return new Set();
    if (!w.__tamiasScratch) w.__tamiasScratch = new Set();
    return w.__tamiasScratch;
  }

  /** True when `segmentationId` is a tool's working layer (see WriteLabelmapInput.scratch). */
  isScratch(segmentationId: string): boolean {
    return this.scratchIds().has(segmentationId);
  }

  /**
   * Segmentations the bridge wrote into in the last {@link ECHO_WINDOW_MS},
   * with what their list entry looked like then: OHIF announces new segment
   * statistics a few seconds after any change of labels, and those echoes of
   * a bridge write are not passed on (M3 of the #149 review).
   */
  private recentWrites = new Map<string, { until: number; meta: string }>();

  /** What a person can change of a segmentation without touching its labels (name, segments, lock, active segment); statistics left out. */
  private segmentationMeta(segmentationId: string): string {
    const seg = this.getWindow()?.services?.segmentationService.getSegmentation(segmentationId);
    if (!seg) return '';
    const segments = Object.entries(seg.segments).map(([k, v]) => {
      const x = v as (OhifSegment & { locked?: unknown; visible?: unknown; color?: unknown }) | undefined;
      return [k, x?.label ?? null, x?.locked ?? null, x?.active ?? null, x?.visible ?? null, x?.color ?? null];
    });
    return JSON.stringify([seg.label ?? null, segments]);
  }

  /**
   * True for OHIF's late statistics echo of a bridge write: the same list
   * entry as the one last told, no other change of labels since. A change
   * that is passed on (a person renames, locks, makes a segment active)
   * becomes the entry later announcements are compared with, so changing it
   * back is passed on too (#149 review, N3). Decided once per announcement,
   * the same for every subscriber.
   */
  private isEcho(eventName: string, segmentationId: string | undefined, payload?: unknown): boolean {
    if (eventName !== 'SEGMENTATION_MODIFIED' || !segmentationId) return false;
    const key = payload && typeof payload === 'object' ? payload : undefined;
    const decided = key ? this.echoDecisions.get(key) : undefined;
    if (decided !== undefined) return decided;
    const r = this.recentWrites.get(segmentationId);
    let echo = false;
    if (r && Date.now() > r.until) this.recentWrites.delete(segmentationId);
    else if (r) {
      const now = this.segmentationMeta(segmentationId);
      echo = now === r.meta;
      if (!echo) r.meta = now;
    }
    if (key) this.echoDecisions.set(key, echo);
    return echo;
  }

  /** What {@link isEcho} decided, by announcement (OHIF passes one payload object to all its listeners). */
  private echoDecisions = new WeakMap<object, boolean>();

  /**
   * The label arrays of a labelmap by slice of its series (`undefined` where
   * the viewer has none). They are the viewer's own arrays: writing into
   * them changes the segmentation.
   */
  private labelSlices(
    lm: NonNullable<OhifSegmentation['representationData']['Labelmap']>,
    ds: OhifDisplaySet
  ): Array<{ [i: number]: number; length: number; BYTES_PER_ELEMENT?: number } | undefined> {
    const cache = this.win().cornerstone!.cache;
    const refIndex = new Map(ds.imageIds!.map((id, k) => [id, k]));
    const out: Array<{ [i: number]: number; length: number; BYTES_PER_ELEMENT?: number } | undefined> = new Array(ds.imageIds!.length).fill(undefined);
    (lm.imageIds ?? []).forEach((id, idx) => {
      const ref = lm.referencedImageIds?.[idx];
      const k = ref !== undefined ? refIndex.get(ref) ?? -1 : idx;
      const img = k >= 0 && k < out.length ? cache.getImage(id) : undefined;
      if (img) out[k] = img.voxelManager ? img.voxelManager.getScalarData() : (img.getPixelData() as unknown as number[]);
    });
    return out;
  }

  /**
   * The labelmap of a segmentation that exists, ready to read or write one
   * plane: its slices, grid and series. Throws in plain words otherwise.
   * With `value`, refuses a segment OHIF keeps apart from the rest.
   */
  private labelPlanes(segmentationId: unknown, value?: number) {
    if (typeof segmentationId !== 'string') throw new Error(SEGMENTATION_GONE);
    const seg = this.services().segmentationService.getSegmentation(segmentationId);
    if (!seg) throw new Error(SEGMENTATION_GONE);
    const lm = seg.representationData.Labelmap;
    if (!lm?.imageIds?.length) throw new Error('Only labelmap segmentations can be written into or read by plane');
    const ds = this.displaySetForSegmentation(seg);
    if (!ds) throw new Error('The series this segmentation belongs to is not loaded');
    // A segment OHIF keeps in another labelmap (it overlaps another segment) is not in these arrays.
    const binding = value === undefined ? undefined : lm.segmentBindings?.[String(value)];
    if (binding && ((lm.primaryLabelmapId && binding.labelmapId && binding.labelmapId !== lm.primaryLabelmapId) || (binding.labelValue ?? value) !== value)) {
      throw new Error('This segment overlaps another one and is stored apart from the rest; a slice cannot be written into it or read from it');
    }
    const { dims } = this.gridOf(ds);
    const slices = this.labelSlices(lm, ds);
    const bytes = slices.find((x) => x)?.BYTES_PER_ELEMENT ?? 1;
    return { seg, lm, ds, dims, slices, bytes: (bytes >= 4 ? 4 : bytes >= 2 ? 2 : 1) as 1 | 2 | 4 };
  }

  /**
   * Write a slice mask into one label of a segmentation that exists, in
   * place: the segmentation keeps its id, its other planes and (unless the
   * mode says otherwise) its other labels, and the viewer repaints. One
   * plane of {@link writePlanesIntoSegmentation}, which says what happens.
   */
  async writePlaneIntoSegmentation(input: WritePlaneInput): Promise<WritePlaneResult> {
    const { plane, mask, ...rest } = (input ?? {}) as WritePlaneInput;
    const r = await this.writePlanesIntoSegmentation({ ...rest, planes: [{ plane, mask }] });
    return { segmentationId: r.segmentationId, changedVoxels: r.changedVoxels, addedSegment: r.addedSegment, token: r.token, undoable: r.undoable };
  }

  /**
   * Write slice masks into one label of a segmentation that exists, in
   * place, as one change: one repaint, one `segmentations-changed`, one step
   * of the viewer's undo history.
   *
   * - `mode: 'fill-empty-and-same'` adds the masks to the label and never
   *   erases a voxel; `'replace'` makes the label on each plane exactly its
   *   mask and overwrites other labels under it (see {@link PlaneWriteMode}).
   *   Planes are written in order; where two cross, the later one wins.
   * - A `segmentValue` that is not a segment yet adds it with `segment`'s
   *   name and colour. The segment the person paints with stays the active one.
   * - Undo: the write goes on OHIF's undo history (cornerstone's
   *   DefaultHistoryMemo, the one the viewer's undo and redo work on), in
   *   order with the person's brush strokes: undo takes back exactly the
   *   voxels this call changed, redo makes them again. A segment the call
   *   added leaves the list on undo when no voxel holds it any more, and
   *   comes back on redo. Writes into a scratch segmentation are not put on
   *   it. `undoable` in the result says which.
   * - During a person's brush stroke (mouse still down) a write into a
   *   segmentation that is not scratch waits for the stroke to end, then
   *   lands after it on the history; after 15 s it gives up, writes nothing
   *   and throws ("A brush stroke in the viewer has not ended ... Try again").
   *   Scratch writes never wait.
   * - A segment a person deleted is never put back by the bridge. When a
   *   later write adds the same value again, the voxels OHIF left behind on
   *   the deletion are cleared first (they count in `changedVoxels` and come
   *   back on undo), so the new segment is only what this write puts.
   * - With `origin`, the segment is recorded as a tool's (see
   *   {@link WritePlaneInput.origin}) before anyone is told: a subscriber
   *   asking {@link segmentOrigins} on the event already gets it. Costs one
   *   step per changed voxel, no read of the volume.
   * - Subscribers get one `segmentations-changed` with `source: 'bridge'`
   *   and this call's `token` by the time it returns, or none when no voxel
   *   changed and no segment was added. OHIF's own statistics echo of it,
   *   seconds later, is held back; a person's edit in that time is not.
   *
   * Everything is checked first (planes are whole planes of the grid,
   * masks hold only 0 and 1 and have the plane's size, the label value
   * fits); a call that throws has changed nothing, added no segment and told
   * nobody. The id is looked up in the viewer as it is now, so an id from
   * before a viewer restart fails with a plain message instead of writing
   * somewhere else. Labelmaps only (no contours); axial, coronal or sagittal
   * planes of the series' voxel grid only.
   */
  async writePlanesIntoSegmentation(input: WritePlanesInput): Promise<WritePlanesResult> {
    if (!input || typeof input !== 'object') throw new Error('Nothing to write');
    // Not in the middle of a person's brush stroke: its undo step would take back part of this write's voxels (N2).
    if (typeof input.segmentationId === 'string' && !this.isScratch(input.segmentationId)) await this.strokeEnded();
    this.prune();
    const w = this.win();
    const svc = this.services().segmentationService;
    const { segmentationId, segmentValue: value, planes, mode } = input;
    if (typeof segmentationId !== 'string' || !svc.getSegmentation(segmentationId)) throw new Error(SEGMENTATION_GONE);
    if (mode !== 'fill-empty-and-same' && mode !== 'replace') throw new Error(`Unknown write mode "${String(mode)}"`);
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) throw new Error('The label value must be a whole number from 1 up');
    if (input.origin !== undefined && input.origin !== 'semiautomatic' && input.origin !== 'automatic') {
      throw new Error(`Unknown origin "${String(input.origin)}" (semiautomatic or automatic)`);
    }
    if (!Array.isArray(planes) || planes.length === 0) throw new Error('No planes to write');
    const { seg, dims, slices, bytes } = this.labelPlanes(segmentationId, value);
    const max = 2 ** (8 * bytes) - 1;
    if (value > max) throw new Error(`This segmentation holds label values up to ${max}`);
    const exists = !!seg.segments[String(value)];
    if (!exists && !svc.addSegment) throw new Error('This viewer cannot add a segment to a segmentation');
    planes.forEach((p, i) => {
      try {
        checkPlaneWrite(slices, dims, (p as PlaneMask | undefined)?.plane, (p as PlaneMask | undefined)?.mask);
      } catch (e) {
        throw new Error(planes.length > 1 ? `Plane ${i + 1} of ${planes.length}: ${(e as Error).message}` : (e as Error).message);
      }
    });
    const token = typeof input.token === 'string' && input.token ? input.token : randomId();
    // Nothing below throws: a call that got here writes.
    this.trackEdits();

    const log = new VoxelChangeLog(bytes);
    const perPlane: number[] = [];
    let added: AddedSegment | undefined;
    let cleared = 0;
    // No await in here: the viewer's own events of this change are held back, then told once.
    this.quiet++;
    try {
      if (!exists) {
        const painting = Object.entries(seg.segments).find(([, v]) => v?.active)?.[0];
        const label = input.segment?.label || undefined;
        const color = input.segment?.color ? hexToRgba(input.segment.color) : undefined;
        const scratch = this.isScratch(segmentationId);
        added = { value, label, color, scratch };
        svc.addSegment!(segmentationId, { segmentIndex: value, ...(label ? { label } : {}), ...(color ? { color } : {}), ...(scratch ? { isLocked: true } : {}) });
        const kept = this.addedSegments.get(segmentationId) ?? new Map();
        kept.set(value, { label, color, token, until: Date.now() + 60_000 });
        this.addedSegments.set(segmentationId, kept);
        // A person deleted this value before and OHIF left its voxels behind: they are not part of the new segment.
        const removed = this.removedByPerson(segmentationId);
        if (removed?.has(value)) {
          cleared = clearValue(slices, dims, value, log);
          removed.delete(value);
          added.reAdded = true;
        }
        // OHIF makes a new segment the active one; the person's brush stays on theirs.
        if (painting !== undefined) svc.setActiveSegment?.(segmentationId, Number(painting));
        const { labelListId, labelValue } = input.segment ?? {};
        if (labelListId && labelValue !== undefined) {
          const refs = this.labelRefs.get(segmentationId) ?? new Map<number, SegmentLabelRef>();
          refs.set(value, { labelListId, labelValue });
          this.labelRefs.set(segmentationId, refs);
        }
      }
      for (const p of planes) perPlane.push(writePlaneIntoSlices(slices, dims, p.plane, p.mask, value, mode, log));
      // Changing the arrays alone repaints nothing: cornerstone redraws the labelmap on this event.
      if (log.length) w.cornerstoneTools!.segmentation.triggerSegmentationEvents.triggerSegmentationDataModified(segmentationId);
    } finally {
      this.quiet--;
    }
    // One plane changes a voxel at most once; planes that cross (or a plane over cleared voxels) can change one twice, or change it back.
    const changedVoxels = planes.length === 1 && !cleared ? log.length : netChangedVoxels(log);
    const recorded = !!input.origin && (changedVoxels > 0 || !exists);
    if (recorded) {
      const algorithm: SegmentAlgorithm = {
        name: 'Interactive tool',
        version: 'unknown',
        ...input.algorithm,
        type: input.origin === 'automatic' ? 'AUTOMATIC' : 'SEMIAUTOMATIC',
      };
      this.provenance.recordToolWrite(segmentationId, value, algorithm, log);
    }
    const undoable = changedVoxels > 0 && !this.isScratch(segmentationId) && this.pushUndo(segmentationId, token, log, recorded, added);
    if (changedVoxels || !exists) {
      this.recentWrites.set(segmentationId, { until: Date.now() + ECHO_WINDOW_MS, meta: this.segmentationMeta(segmentationId) });
      this.announce({ type: 'segmentations-changed', source: 'bridge', token, segmentationId });
    }
    return { segmentationId, changedVoxels, addedSegment: !exists, token, undoable, perPlane };
  }

  /**
   * Put a write on the viewer's undo history: one entry that takes back
   * exactly the voxels of `log` (and makes them again on redo), looking the
   * segmentation up as it is then. False when the viewer has no history.
   */
  private pushUndo(segmentationId: string, token: string, log: VoxelChangeLog, recorded: boolean, added?: AddedSegment): boolean {
    const history = this.getWindow()?.cornerstone?.utilities?.HistoryMemo?.DefaultHistoryMemo;
    if (!history?.push) return false;
    try {
      history.push({
        id: `tamias-plane-write-${token}`,
        operationType: 'labelmap',
        segmentationId,
        restoreMemo: (undo?: boolean) => this.replayWrite(segmentationId, log, undo !== false, recorded, added, token),
      });
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Undo (or redo) a write on the viewer's history; nothing when the
   * segmentation is gone. A segment the write added leaves the list on undo
   * when no voxel holds it any more (a person's voxels keep it), without a
   * step of its own on the history, and comes back on redo (L-a).
   */
  private replayWrite(segmentationId: string, log: VoxelChangeLog, undo: boolean, recorded: boolean, added?: AddedSegment, token?: string): void {
    try {
      const { seg, dims, slices } = this.labelPlanes(segmentationId);
      replayChanges(slices, dims, log, undo);
      if (recorded) this.provenance.applyChanges(segmentationId, log, undo);
      const svc = this.services().segmentationService;
      const listed = added ? !!seg.segments[String(added.value)] : false;
      // A value the person had deleted: its left-behind voxels are back, the segment is not (#186).
      if (added && undo && listed && (added.reAdded || !holdsValue(slices, added.value))) {
        this.addedSegments.get(segmentationId)?.delete(added.value);
        this.removeSegmentQuietly(segmentationId, added.value);
        if (added.reAdded) this.noteRemovedByPerson(segmentationId, added.value);
      } else if (added && !undo && !listed && svc.addSegment) {
        if (added.reAdded) this.removedByPerson(segmentationId)?.delete(added.value);
        const painting = Object.entries(seg.segments).find(([, v]) => v?.active)?.[0];
        this.quiet++;
        try {
          svc.addSegment(segmentationId, {
            segmentIndex: added.value,
            ...(added.label ? { label: added.label } : {}),
            ...(added.color ? { color: added.color } : {}),
            ...(added.scratch ? { isLocked: true } : {}),
          });
          if (painting !== undefined) svc.setActiveSegment?.(segmentationId, Number(painting));
        } finally {
          this.quiet--;
        }
        const kept = this.addedSegments.get(segmentationId) ?? new Map();
        kept.set(added.value, { label: added.label, color: added.color, token: token ?? randomId(), until: Date.now() + 60_000 });
        this.addedSegments.set(segmentationId, kept);
      }
      this.win().cornerstoneTools!.segmentation.triggerSegmentationEvents.triggerSegmentationDataModified(segmentationId);
    } catch {
      /* removed since, or the viewer restarted: nothing to take back */
    }
  }

  /**
   * One plane of one segmentation, without copying the volume: the plane's
   * image row by row, in the orientation the plane writes take their mask
   * (a mask written with `replace` reads back identical). With
   * `segmentValue`, 1 where the voxel holds that label and 0 elsewhere;
   * without, the label values (0 for values that are not a segment, such as
   * an unaccepted preview of OHIF's own tools). Works on scratch
   * segmentations too. Throws in plain words for a stale id, a plane that is
   * not a whole plane of the grid, or a segment stored apart.
   */
  readSegmentationPlane(input: { segmentationId: string; segmentValue?: number; plane: PlaneRef }): Uint8Array | Uint16Array {
    const { segmentationId, segmentValue, plane } = (input ?? {}) as { segmentationId: string; segmentValue?: number; plane: PlaneRef };
    if (segmentValue !== undefined && (typeof segmentValue !== 'number' || !Number.isInteger(segmentValue) || segmentValue < 1)) {
      throw new Error('The label value must be a whole number from 1 up');
    }
    const { seg, dims, slices } = this.labelPlanes(segmentationId, segmentValue);
    return readPlaneFromSlices(slices, dims, plane, segmentValue, (v) => !!seg.segments[String(v)]);
  }

  /**
   * Remove a segmentation from the viewer: by default only a tool's working
   * layer (scratch). It leaves {@link listSegmentations}, every viewport
   * stops drawing it, its label images are freed, and subscribers get one
   * `segmentations-changed` (`source: 'bridge'`, `token` when given). Not
   * undoable.
   *
   * A tool must never pass a person's segmentation. Removing one that is not
   * scratch (a result being replaced) needs `onlyScratch: false`; without
   * it the call throws and nothing is removed.
   *
   * Returns false, and tells nobody, when the viewer has no segmentation
   * with this id: it was removed already, or the id is from before the
   * viewer restarted. Nothing else is ever removed in its place.
   */
  removeSegmentation(segmentationId: string, opts: { onlyScratch?: boolean; token?: string } = {}): boolean {
    const svc = this.services().segmentationService;
    const seg = svc.getSegmentation(segmentationId);
    if (!seg) {
      this.forgetSegmentation(segmentationId);
      return false;
    }
    if ((opts.onlyScratch ?? true) && !this.isScratch(segmentationId)) {
      throw new Error("This segmentation is not a tool's working layer; nothing was removed. To remove a person's segmentation, pass { onlyScratch: false }.");
    }
    if (!svc.remove) throw new Error('This viewer cannot remove a segmentation');
    const lm = seg.representationData.Labelmap;
    this.quiet++;
    try {
      svc.remove(segmentationId);
    } finally {
      this.quiet--;
    }
    this.forgetSegmentation(segmentationId);
    // OHIF keeps the label images of a removed segmentation in cornerstone's cache: one per slice.
    if (!lm?.volumeId) {
      const cache = this.getWindow()?.cornerstone?.cache;
      for (const id of lm?.imageIds ?? []) {
        try {
          cache?.removeImageLoadObject?.(id, { force: true });
        } catch {
          /* not cached (any more) */
        }
      }
    }
    this.announce({ type: 'segmentations-changed', source: 'bridge', ...(opts.token ? { token: opts.token } : {}), segmentationId });
    return true;
  }

  /**
   * Origin of each segment of a segmentation: AUTOMATIC (model output as
   * written), SEMIAUTOMATIC (edited model output, or an interactive tool's)
   * or MANUAL (drawn by hand). Empty for segmentations the bridge did not
   * write. A segment a tool wrote into names every algorithm that did
   * (`algorithms`, a model first) and is SEMIAUTOMATIC with `edited` when it
   * also holds a person's voxels. Reads the labels back when OHIF reported a
   * change or a tool wrote into a segment.
   */
  async segmentOrigins(segmentationId: string): Promise<Map<number, SegmentOrigin>> {
    const seg = this.services().segmentationService.getSegmentation(segmentationId);
    if (!seg) throw new Error('Segmentation not found');
    const indices = Object.entries(seg.segments)
      .filter(([, v]) => !!v)
      .map(([k]) => Number(k));
    let current: ArrayLike<number> | undefined;
    if (this.provenance.needsLabels(segmentationId)) {
      try {
        current = (await this.readSegmentation(segmentationId, { includeScratch: true })).labels;
      } catch {
        // Unreadable: the segments count as edited rather than as untouched.
      }
    }
    return this.provenance.origins(segmentationId, indices, current);
  }

  /**
   * Put back where each segment of a restored segmentation came from (#152):
   * `origins` as {@link segmentOrigins} gave them when the masks were kept,
   * `labels` the label volume written with {@link writeLabelmap}. A model's
   * untouched segment exports as AUTOMATIC again; a person's change after
   * the restore makes it SEMIAUTOMATIC.
   */
  restoreProvenance(segmentationId: string, origins: ReadonlyMap<number, SegmentOrigin>, labels: ArrayLike<number>): void {
    this.provenance.recordRestored(segmentationId, origins, labels);
  }

  private displaySetForSegmentation(seg: OhifSegmentation): OhifDisplaySet | null {
    const ref = seg.representationData.Labelmap?.referencedImageIds?.[0];
    if (!ref) return null;
    const all = this.services().displaySetService.getActiveDisplaySets();
    return all.find((d) => d.imageIds?.includes(ref)) ?? null;
  }

  /**
   * The segmentations in the viewer, without the scratch ones (a tool's
   * working layer) unless `includeScratch`: this is what the app mirrors
   * into its lists, counts and the Export step.
   */
  listSegmentations(opts: { includeScratch?: boolean } = {}): SegmentationSummary[] {
    const s = this.getWindow()?.services;
    if (!s) return [];
    const scratch = this.scratchIds();
    // One made for the brush that holds nothing yet is not a result: not exported, counted or listed (#186).
    const all = s.segmentationService.getSegmentations().filter((seg) => opts.includeScratch || !this.blankForBrush(seg.segmentationId));
    return (opts.includeScratch ? all : all.filter((seg) => !scratch.has(seg.segmentationId))).map((seg) => ({
      segmentationId: seg.segmentationId,
      label: seg.label ?? seg.segmentationId,
      segments: Object.entries(seg.segments)
        .filter(([, v]) => !!v)
        .map(([k, v]) => ({ index: Number(k), label: v!.label ?? `Segment ${k}` })),
      displaySetInstanceUID: this.displaySetForSegmentation(seg)?.displaySetInstanceUID ?? null,
      ...(scratch.has(seg.segmentationId) ? { scratch: true as const } : {}),
    }));
  }

  /**
   * Read an OHIF labelmap back as a label volume on its source series grid.
   * Refuses a scratch segmentation (a tool's working layer is not a result)
   * unless `includeScratch`; a tool reads its own layer by plane with
   * {@link readSegmentationPlane}.
   */
  async readSegmentation(segmentationId: string, opts: { includeScratch?: boolean } = {}): Promise<ReadSegmentationResult> {
    const w = this.win();
    const s = this.services();
    const seg = s.segmentationService.getSegmentation(segmentationId);
    if (!seg) throw new Error('Segmentation not found');
    if (!opts.includeScratch && this.isScratch(segmentationId)) throw new Error(SCRATCH_REFUSED);
    const ds = this.displaySetForSegmentation(seg);
    if (!ds) throw new Error('The series this segmentation belongs to is not loaded');
    const vol = await this.geometryOf(ds);
    const lm = seg.representationData.Labelmap;
    const cache = w.cornerstone!.cache;
    let labels: Uint8Array | Uint16Array;
    if (lm?.imageIds?.length) {
      const refIndex = new Map(ds.imageIds!.map((id, k) => [id, k]));
      const slices: ArrayLike<number>[] = [];
      const sliceIndex: number[] = [];
      lm.imageIds.forEach((id, idx) => {
        const img = cache.getImage(id);
        const ref = lm.referencedImageIds?.[idx];
        slices.push(img ? (img.voxelManager ? img.voxelManager.getScalarData() : img.getPixelData()) : []);
        sliceIndex.push(ref !== undefined ? refIndex.get(ref) ?? -1 : idx);
      });
      labels = gatherLabelSlices(slices, sliceIndex, vol.dims);
    } else if (lm?.volumeId && cache.getVolume) {
      const data = cache.getVolume(lm.volumeId)?.voxelManager?.getCompleteScalarDataArray();
      if (!data) throw new Error('Segmentation volume is not in the cache');
      labels = gatherLabelSlices(
        Array.from({ length: vol.dims[2] }, (_, k) => {
          const per = vol.dims[0] * vol.dims[1];
          return Array.prototype.slice.call(data, k * per, (k + 1) * per) as number[];
        }),
        Array.from({ length: vol.dims[2] }, (_, k) => k),
        vol.dims
      );
    } else {
      throw new Error('Only labelmap segmentations can be read');
    }
    const segments = Object.entries(seg.segments)
      .filter(([, v]) => !!v)
      .map(([k, v]) => ({ index: Number(k), label: v!.label ?? `Segment ${k}` }));
    // A preview the user has not accepted is not part of the segmentation.
    dropPreviewLabels(labels, segments.map((x) => x.index));
    return {
      ...vol,
      labels,
      segments,
      displaySetInstanceUID: ds.displaySetInstanceUID,
      seriesInstanceUID: ds.SeriesInstanceUID,
    };
  }

  /** Geometry of a display set (default: active viewport) without loading pixel data. */
  async displaySetGeometry(displaySetInstanceUID?: string): Promise<VolumeGeometry> {
    return this.geometryOf(this.displaySet(displaySetInstanceUID));
  }

  /** Geometry of a display set without loading pixel data. */
  async geometryOf(ds: OhifDisplaySet): Promise<VolumeGeometry> {
    return this.geometryNow(ds);
  }

  /** The same, kept per image list: read on every scroll and every plane write. */
  private gridOf(ds: OhifDisplaySet): VolumeGeometry {
    let g = this.geometries.get(ds.imageIds!);
    if (!g) this.geometries.set(ds.imageIds!, (g = this.geometryNow(ds)));
    return g;
  }

  private geometryNow(ds: OhifDisplaySet): VolumeGeometry {
    const cs = this.win().cornerstone!;
    const planes = ds.imageIds!.map((id) => cs.metaData.get('imagePlaneModule', id) as ImagePlane);
    if (planes.some((p) => !p?.imagePositionPatient)) throw new Error('Series has no patient geometry');
    return geometryFromImagePlanes(planes);
  }

  /** Warning text when the display set's slices are unevenly spaced, else null. */
  spacingWarningOf(ds: OhifDisplaySet): string | null {
    try {
      const cs = this.win().cornerstone!;
      const pos = ds.imageIds!.map((id) => (cs.metaData.get('imagePlaneModule', id) as ImagePlane | undefined)?.imagePositionPatient);
      if (pos.some((p) => !p)) return null;
      return sliceSpacingWarning(pos as Vec3[]);
    } catch {
      return null;
    }
  }

  /**
   * Take marks out of the viewer by their annotation ids (a tool's prompts,
   * once used or cleared), as the measurement panel's Delete does: they
   * leave the image and the measurement list. Ids the viewer does not have
   * are passed over. Returns how many were taken out.
   */
  removeAnnotations(uids: readonly string[]): number {
    const w = this.getWindow();
    const m = w?.services?.measurementService;
    if (!w || !uids.length) return 0;
    const known = new Set((m?.getMeasurements() ?? []).map((x) => x.uid).filter((u): u is string => typeof u === 'string'));
    const annotations = new Set((w.cornerstoneTools?.annotation.state.getAllAnnotations() ?? []).map((a) => a.annotationUID));
    let n = 0;
    for (const uid of uids) {
      try {
        if (m?.remove && known.has(uid)) m.remove(uid);
        else if (annotations.has(uid) && w.cornerstoneTools?.annotation.state.removeAnnotation) w.cornerstoneTools.annotation.state.removeAnnotation(uid);
        else continue;
        n++;
      } catch {
        /* gone in the meantime */
      }
    }
    if (n) this.renderActive();
    return n;
  }

  /** Uids of the model boxes drawn last (drawBoxes), taken out before the next are drawn. */
  private drawnBoxes: string[] = [];

  /**
   * Draw a box model's boxes on a display set, read-only: one locked
   * rectangle per box on the image it names (`slice`, the index goToSlice
   * takes), corners in continuous pixels of that image with the origin at the
   * top-left corner of its top-left pixel (src/lib/boxes/coords.ts). The boxes
   * drawn before are taken out first; `[]` only takes them out. Their ROI
   * statistics are hidden: the text is the label. Like every overlay they are
   * not measurements (see {@link addReadOnly}). Returns how many were drawn.
   */
  async drawBoxes(boxes: readonly DrawnBox[], displaySetInstanceUID?: string): Promise<number> {
    const w = this.win();
    this.removeReadOnly(this.drawnBoxes);
    this.drawnBoxes = [];
    if (!boxes.length) return 0;
    const ds = this.displaySet(displaySetInstanceUID);
    const cs = w.cornerstone!;
    const run = `tamias-box-${Date.now().toString(36)}`;
    const planeOf = (id: string) => cs.metaData.get('imagePlaneModule', id) as (ImagePlane & { frameOfReferenceUID?: string }) | undefined;
    const anns = boxAnnotations(boxes, ds.imageIds ?? [], planeOf, (n) => `${run}-${n}`);
    this.drawnBoxes = this.addReadOnly(anns.map((annotation) => ({ annotation, style: { textBoxVisibility: false } })));
    this.renderActive();
    return anns.length;
  }

  /**
   * Add marks the reader cannot change: locked, styled, and kept out of
   * OHIF's measurement service. They go into cornerstone's annotation store
   * directly, which sends no "annotation added" event, so OHIF never makes
   * measurements of them: they are not in the measurement list, not in its
   * exports and not unsaved work (lib/state/unsaved-work.ts). A mark on an
   * image with no frame of reference (DX, CR) goes in the group of the
   * active viewport, where the viewer looks for it. Returns their ids.
   */
  private addReadOnly(items: readonly { annotation: Record<string, unknown>; style: Record<string, unknown> }[]): string[] {
    if (!items.length) return [];
    const ct = this.win().cornerstoneTools;
    const manager = ct?.annotation.state.getAnnotationManager?.();
    if (!manager) throw new Error('The viewer cannot draw overlays (its annotation store is not loaded).');
    let viewportGroup: string | undefined;
    try {
      const el = this.activeViewport()?.element;
      viewportGroup = el ? manager.getGroupKey?.(el) : undefined;
    } catch {
      viewportGroup = undefined;
    }
    const uids: string[] = [];
    for (const { annotation, style } of items) {
      const meta = annotation.metadata as { FrameOfReferenceUID?: string };
      if (!meta.FrameOfReferenceUID && viewportGroup) meta.FrameOfReferenceUID = viewportGroup;
      manager.addAnnotation(annotation, meta.FrameOfReferenceUID);
      const uid = annotation.annotationUID as string;
      try {
        ct?.annotation.locking?.setAnnotationLocked?.(uid, true);
        ct?.annotation.config?.style?.setAnnotationStyles?.(uid, style);
      } catch {
        /* cosmetic: the mark is drawn in the viewer's own style */
      }
      uids.push(uid);
    }
    return uids;
  }

  /** Take out marks added by {@link addReadOnly}, again without telling the measurement service. */
  private removeReadOnly(uids: readonly string[]): void {
    if (!uids.length) return;
    const manager = this.getWindow()?.cornerstoneTools?.annotation.state.getAnnotationManager?.();
    for (const uid of uids) {
      try {
        manager?.removeAnnotation(uid);
      } catch {
        /* gone with the viewer */
      }
    }
    this.renderActive();
  }

  /** Uids of the findings shown last (showFindings), taken out before the next are shown. */
  private shownFindings: string[] = [];
  /** The key to the overlays shown, in a corner of the viewport. */
  private legend: HTMLElement | null = null;

  /**
   * Show a reference's and products' findings on the series shown, read-only
   * (#258, V1), and open it at an image: `at`, or else the image of the first
   * finding (the reference's first). Each layer has its own colour and dash
   * pattern (src/lib/overlays/styles.ts) and a key in the viewport names
   * them: "Reference", "Product 1", … in the order given, never by a
   * product's name. Findings are the shared geometry types; boxes, polygons,
   * masks and points on DICOM instances of the series are drawn (see
   * src/lib/ohif/overlays.ts), others are counted in `notShown`. The overlays
   * are not measurements and not unsaved work ({@link addReadOnly}). The
   * findings shown before are taken out first. Throws, before anything
   * changes, when `at` is not an image of the series or there are more
   * products than styles.
   */
  async showFindings(req: ShowFindingsRequest, displaySetInstanceUID?: string): Promise<ShownFindings> {
    const layers = overlayLayers(req.reference, req.products);
    const ds = this.displaySet(displaySetInstanceUID);
    const cs = this.win().cornerstone!;
    const imageIds = ds.imageIds ?? [];
    const sops = imageIds.map((id) => (cs.metaData.get('sopCommonModule', id) as { sopInstanceUID?: string } | undefined)?.sopInstanceUID);
    const at = req.at ? imageIndexOf(req.at, sops) : imageIds.length === 1 ? 0 : null;
    if (at === -1) throw new Error('The image to open is not in the series shown.');
    this.clearFindings();
    const planeOf = (id: string) => cs.metaData.get('imagePlaneModule', id) as (ImagePlane & { frameOfReferenceUID?: string }) | undefined;
    const plan = planOverlays(layers, { imageIds, sopInstanceUids: sops, planeOf }, at, Date.now().toString(36));
    this.shownFindings = this.addReadOnly(plan.overlays.map((o) => ({ annotation: o.annotation, style: annotationStyle(o.style) })));
    const slice = at ?? plan.firstSlice;
    if (slice !== null) await this.goToSlice(slice);
    this.showLegend(layers);
    this.renderActive();
    return { drawn: plan.drawn, notShown: plan.notShown, slice, layers: layers.map(({ key, name, style }) => ({ key, name, style })) };
  }

  /**
   * SOP Instance UID of each image of the series shown, by index (undefined
   * for an image without one). The review queue pseudonymises these with the
   * profile's salt to find the image a pseudonymous finding names; they stay
   * in memory.
   */
  sopInstanceUids(displaySetInstanceUID?: string): (string | undefined)[] {
    const ds = this.displaySet(displaySetInstanceUID);
    const cs = this.win().cornerstone!;
    return (ds.imageIds ?? []).map((id) => (cs.metaData.get('sopCommonModule', id) as { sopInstanceUID?: string } | undefined)?.sopInstanceUID);
  }

  /** Take the findings shown by {@link showFindings} and their key out of the viewer. */
  clearFindings(): void {
    this.removeReadOnly(this.shownFindings);
    this.shownFindings = [];
    this.legend?.remove();
    this.legend = null;
  }

  /** The key to the layers, at the foot of the active viewport: a line in each layer's style, and its name. */
  private showLegend(layers: readonly OverlayLayer[]): void {
    this.legend?.remove();
    this.legend = null;
    const el = this.activeViewport()?.element;
    if (!el) return;
    const doc = el.ownerDocument;
    const box = doc.createElement('div');
    box.setAttribute('data-tamias-overlay-legend', '');
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', 'Overlay key');
    // Solid, never frosted: it sits on the image (src/index.css keeps glass off viewers).
    box.style.cssText =
      'position:absolute;left:50%;bottom:24px;transform:translateX(-50%);z-index:10;display:flex;gap:14px;align-items:center;' +
      'padding:4px 10px;border-radius:4px;background:#000000;color:#ffffff;font:12px/16px system-ui,sans-serif;pointer-events:none;white-space:nowrap';
    const svgNs = 'http://www.w3.org/2000/svg';
    for (const l of layers) {
      const item = doc.createElement('span');
      item.setAttribute('data-layer', l.key);
      item.style.cssText = 'display:inline-flex;gap:6px;align-items:center';
      const svg = doc.createElementNS(svgNs, 'svg');
      svg.setAttribute('width', '28');
      svg.setAttribute('height', '8');
      svg.setAttribute('aria-hidden', 'true');
      const line = doc.createElementNS(svgNs, 'line');
      for (const [k, v] of Object.entries({ x1: '1', y1: '4', x2: '27', y2: '4', stroke: l.style.color, 'stroke-width': String(l.style.lineWidth) })) line.setAttribute(k, v);
      if (l.style.lineDash) line.setAttribute('stroke-dasharray', l.style.lineDash);
      svg.append(line);
      item.append(svg, doc.createTextNode(l.name));
      box.append(item);
    }
    el.append(box);
    this.legend = box;
  }

  /**
   * Hide the text the viewer writes next to marks (a box prompt's ROI
   * statistics): the mark stays, its numbers do not cover the image.
   */
  hideAnnotationText(uids: readonly string[]): void {
    const style = this.getWindow()?.cornerstoneTools?.annotation.config?.style;
    if (!style?.setAnnotationStyles || !uids.length) return;
    for (const uid of uids) {
      try {
        style.setAnnotationStyles(uid, { textBoxVisibility: false });
      } catch {
        /* cosmetic */
      }
    }
    this.renderActive();
  }

  /** Redraw the active viewport (marks and their text). */
  private renderActive(): void {
    const s = this.getWindow()?.services;
    try {
      const id = s?.viewportGridService.getActiveViewportId();
      if (id) s?.cornerstoneViewportService?.getCornerstoneViewport(id)?.render?.();
    } catch {
      /* the viewer document is going away */
    }
  }

  /** What the viewer's undo history holds now: something to take back, something to make again. */
  historyState(): { canUndo: boolean; canRedo: boolean } {
    const h = this.getWindow()?.cornerstone?.utilities?.HistoryMemo?.DefaultHistoryMemo;
    return { canUndo: !!h?.canUndo, canRedo: !!h?.canRedo };
  }

  /**
   * The viewer's own undo (what its Undo button and Ctrl+Z do): takes back
   * the last step of its history, a brush stroke or a write of a tool.
   * False when there was nothing to take back.
   */
  undo(): boolean {
    const h = this.getWindow()?.cornerstone?.utilities?.HistoryMemo?.DefaultHistoryMemo;
    if (!h?.undo || !h.canUndo) return false;
    h.undo();
    return true;
  }

  /** The viewer's own redo: makes the last step taken back again. False when there was none. */
  redo(): boolean {
    const h = this.getWindow()?.cornerstone?.utilities?.HistoryMemo?.DefaultHistoryMemo;
    if (!h?.redo || !h.canRedo) return false;
    h.redo();
    return true;
  }

  /**
   * Rename a segment in place, as a rename in OHIF's segmentation panel
   * does. False, and nothing changed, for an empty name, or a segmentation
   * or segment the viewer does not have.
   */
  renameSegment(segmentationId: string, segmentIndex: number, label: string): boolean {
    const svc = this.getWindow()?.services?.segmentationService;
    const name = label.trim();
    const seg = svc?.getSegmentation(segmentationId);
    if (!svc?.setSegmentLabel || !seg || !name || !seg.segments[String(segmentIndex)]) return false;
    svc.setSegmentLabel(segmentationId, segmentIndex, name);
    return true;
  }

  /** Point / box annotations on a display set, as voxel prompts (for SAM). */
  async listPrompts(displaySetInstanceUID?: string): Promise<VoxelPrompt[]> {
    const w = this.win();
    const ds = this.displaySet(displaySetInstanceUID);
    const g = await this.geometryOf(ds);
    const ids = new Set(ds.imageIds);
    const all = w.cornerstoneTools?.annotation.state.getAllAnnotations() ?? [];
    const onSeries = all.filter((a) => !a.metadata?.referencedImageId || ids.has(a.metadata.referencedImageId));
    return annotationsToPrompts(onSeries, g);
  }

  /**
   * The measurements in the viewer, one row each. `text` is the value the
   * viewer shows next to the mark ("37.9 mm"); `values` are the numbers behind
   * it. `sliceIndex` and `plane` say where the mark is, in the numbering
   * {@link goToSlice} takes; they are left out when the viewer no longer has
   * the series or gives nothing to place the mark by. No study, series or
   * image identifier is passed on.
   */
  listMeasurements(): MeasurementSummary[] {
    const s = this.getWindow()?.services;
    const m = s?.measurementService;
    if (!s || !m) return [];
    return m.getMeasurements().map((x) => {
      const { axis, ds, ...place } = this.measurementPlace(s, x);
      const reader = axis !== undefined && place.sliceIndex !== undefined && ds ? this.readerNumber(ds, axis, place.sliceIndex, this.viewAlong(ds, axis)) : null;
      return {
        uid: String(x.uid ?? ''),
        toolName: String(x.toolName ?? ''),
        label: String(x.label ?? ''),
        ...measurementText(x.displayText),
        ...place,
        ...(reader ? { readerSlice: reader } : {}),
        values: measurementValues(x.data),
      };
    });
  }

  /**
   * The plane a measurement was drawn on. A mark on a slice of the series
   * names its image; one drawn on a reformatted view names none, so the plane
   * comes from the view direction and the mark's first point, the way
   * {@link getViewPlane} reads a camera.
   */
  private measurementPlace(
    s: NonNullable<OhifWindowLike['services']>,
    x: Record<string, unknown>
  ): Pick<MeasurementSummary, 'sliceIndex' | 'plane'> & { axis?: VoxelAxis; ds?: OhifDisplaySet } {
    try {
      const ds = typeof x.displaySetInstanceUID === 'string' ? s.displaySetService.getDisplaySetByUID(x.displaySetInstanceUID) : undefined;
      if (!ds?.imageIds?.length) return {};
      const g = this.gridOf(ds);
      const image = typeof x.referencedImageId === 'string' ? ds.imageIds.indexOf(x.referencedImageId) : -1;
      const normal = (x.metadata as { viewPlaneNormal?: unknown } | undefined)?.viewPlaneNormal;
      const point = Array.isArray(x.points) ? (x.points[0] as unknown) : undefined;
      const isVec = (v: unknown): v is number[] => (Array.isArray(v) || ArrayBuffer.isView(v)) && (v as ArrayLike<unknown>).length === 3;
      if (!isVec(normal)) {
        // No view direction kept: the image the mark is on is the plane.
        if (image < 0) return {};
        return { sliceIndex: image, plane: normalAxis(g, g.direction.slice(6, 9))?.orientation ?? 'oblique', axis: 2, ds };
      }
      const along = normalAxis(g, normal);
      if (!along) return { plane: 'oblique' };
      if (along.axis === 2 && image >= 0) return { sliceIndex: image, plane: along.orientation, axis: 2, ds };
      const index = isVec(point) ? Math.round(worldToVoxel(g, point)[along.axis]) : -1;
      return index >= 0 && index < g.dims[along.axis] ? { sliceIndex: index, plane: along.orientation, axis: along.axis, ds } : { plane: along.orientation };
    } catch {
      return {};
    }
  }

  /** The label list and value each segment of a segmentation was made from (by segment index). */
  segmentLabelRefs(segmentationId: string): Map<number, SegmentLabelRef> {
    return new Map(this.labelRefs.get(segmentationId) ?? []);
  }

  /**
   * A segmentation as a DICOM-SEG file (Part-10 bytes), built by OHIF's
   * `generateSegmentation` command against the series it labels. Segments
   * get the coded concepts and colours of their label: found by the list and
   * value they were made from (in `lists`), else by name in `schema`.
   *
   * `type` is the kind of SEG: 'binary' (the classic Segmentation Storage,
   * one 1-bit frame per segment and slice, uncompressed: what most PACS and
   * older tools read; the default) or 'labelmap' (Label Map Segmentation
   * Storage, one value per voxel, RLE). OHIF writes a segmentation whose
   * segments overlap as binary whatever is asked, since a label map cannot
   * hold two segments on one voxel; {@link dicomSeg} says what was written.
   */
  async dicomSegBytes(
    segmentationId: string,
    opts: {
      schema?: LabelSchema | null;
      lists?: readonly LabelList[];
      type?: DicomSegType;
      /** Written as ImageComments (a note about the source image, #176). */
      comments?: string;
    } = {}
  ): Promise<Uint8Array<ArrayBuffer>> {
    return (await this.dicomSeg(segmentationId, opts)).bytes;
  }

  /** {@link dicomSegBytes}, with the kind of SEG that was written (binary when the segments overlap). */
  async dicomSeg(
    segmentationId: string,
    opts: {
      schema?: LabelSchema | null;
      lists?: readonly LabelList[];
      type?: DicomSegType;
      /** Written as ImageComments (a note about the source image, #176). */
      comments?: string;
    } = {}
  ): Promise<{ bytes: Uint8Array<ArrayBuffer>; type: DicomSegType }> {
    const cm = this.win().commandsManager;
    if (!cm) throw new Error('OHIF commands are not available');
    if (!this.services().segmentationService.getSegmentation(segmentationId)) throw new Error('Segmentation not found');
    if (this.isScratch(segmentationId)) throw new Error(SCRATCH_REFUSED);
    const asked = opts.type ?? 'binary';
    const generate = async (type: DicomSegType) =>
      (await cm.runCommand('generateSegmentation', { segmentationId, options: dicomSegSaveOptions(type) })) as
        | { dataset?: Record<string, unknown> }
        | undefined;
    let out = await generate(asked);
    // Overlapping segments: the viewer falls back to a binary SEG but keeps
    // the label map's RLE transfer syntax, so its 1-bit frames would be RLE.
    // Write it again as classic binary, uncompressed, as readers expect.
    if (asked === 'labelmap' && out?.dataset && dicomSegTypeOf(out.dataset.SOPClassUID) === 'binary') out = await generate('binary');
    if (!out?.dataset) throw new Error('The viewer did not produce a DICOM-SEG for this segmentation');
    // Copy into this window's realm: dcmjs tests ArrayBuffer / typed arrays
    // with instanceof, which fails for objects made in the viewer iframe.
    const dataset = structuredClone(out.dataset);
    const origins = await this.segmentOrigins(segmentationId);
    nameSegDataset(dataset, this.services().segmentationService.getSegmentation(segmentationId)?.label, origins);
    const [{ applySchemaToSegDataset }, { segDatasetToPart10 }] = await Promise.all([
      import('../labels/dicom'),
      import('./dicom-seg'),
    ]);
    applySchemaToSegDataset(dataset, opts.schema ?? null, { refs: this.segmentLabelRefs(segmentationId), lists: opts.lists ?? [] });
    if (opts.comments) dataset.ImageComments = opts.comments;
    const type = dicomSegTypeOf(dataset.SOPClassUID);
    if (!type) throw new Error('The viewer did not produce a DICOM-SEG for this segmentation');
    return { bytes: segDatasetToPart10(dataset), type };
  }

  /**
   * Subscribe to the viewer events the shell cares about, in the viewer
   * document as it is now (subscribe again after the viewer restarts).
   * Returns an unsubscribe.
   *
   * `segmentations-changed` says who made the change (`source`). A change
   * the bridge makes itself ({@link writePlanesIntoSegmentation},
   * {@link removeSegmentation}) arrives once, when it is done, as `source:
   * 'bridge'` with the call's `token`; the viewer's own announcements of its
   * steps, and its statistics echo seconds later, are held back. A
   * segmentation {@link writeLabelmap} creates arrives as the viewer
   * announces it (`source: 'viewer'`); its statistics echo is held back too.
   * Everything
   * else (a brush stroke, undo, a SEG loaded, a segment renamed) arrives as
   * `source: 'viewer'`, also right after a bridge write.
   */
  subscribe(cb: (e: BridgeEvent) => void): () => void {
    const w = this.getWindow();
    const s = w?.services;
    if (!w || !s) return () => undefined;
    this.showMarkersOnMount(w);
    resetToolsAfterMpr(w);
    // Edits made in the viewer itself (its brush) are followed from the start, not only after a bridge write (#152).
    this.trackEdits();
    const subs: Array<{ unsubscribe(): void }> = [];
    const on = (svc: PubSub | undefined, names: string[], ev: BridgeEvent, then?: () => void) => {
      if (!svc) return;
      for (const n of names) {
        const key = svc.EVENTS?.[n];
        if (!key) continue;
        subs.push(
          svc.subscribe(key, (payload) => {
            if (ev.type === 'segmentations-changed') {
              if (this.quiet > 0) return;
              const id = (payload as { segmentationId?: unknown } | null | undefined)?.segmentationId;
              const segmentationId = typeof id === 'string' ? id : undefined;
              if (this.isEcho(n, segmentationId, payload)) return;
              cb({ type: 'segmentations-changed', source: 'viewer', ...(segmentationId ? { segmentationId } : {}) });
            } else {
              cb(ev);
            }
            then?.();
          })
        );
      }
    };
    on(
      s.segmentationService,
      ['SEGMENTATION_ADDED', 'SEGMENTATION_MODIFIED', 'SEGMENTATION_REMOVED', 'SEGMENTATION_DATA_MODIFIED'],
      { type: 'segmentations-changed', source: 'viewer' }
    );
    on(s.measurementService, ['MEASUREMENT_ADDED', 'MEASUREMENT_UPDATED', 'MEASUREMENT_REMOVED', 'MEASUREMENTS_CLEARED'], {
      type: 'measurements-changed',
    });

    // slice-changed: cornerstone announces a new image on the viewport's
    // element, also when it only redraws the slice it had. Compare with the
    // slice last reported, and listen on the window while the event travels
    // down, so a viewport OHIF mounts later is heard too.
    const key = (v: ViewSlice | null) => (v ? `${v.viewportId}:${v.axis}:${v.index}` : null);
    let last = key(this.viewSlice());
    const sliceMayHaveChanged = () => {
      const now = this.viewSlice();
      const k = key(now);
      if (!now || k === last) return;
      last = k;
      cb({ type: 'slice-changed', index: now.index, axis: now.axis, viewportId: now.viewportId });
    };
    const onNewImage = (e: Event) => {
      const from = (e as CustomEvent<{ viewportId?: string } | undefined>).detail?.viewportId;
      let active: string | undefined;
      try {
        active = s.viewportGridService.getActiveViewportId();
      } catch {
        return; // the viewer document is going away
      }
      if (from === undefined || from === active) sliceMayHaveChanged();
    };
    const names = w.cornerstone?.Enums?.Events;
    const imageEvents = [names?.STACK_NEW_IMAGE ?? 'CORNERSTONE_STACK_NEW_IMAGE', names?.VOLUME_NEW_IMAGE ?? 'CORNERSTONE_VOLUME_NEW_IMAGE'];
    for (const type of imageEvents) w.addEventListener?.(type, onNewImage, true);

    // Another viewport became active, or the layout changed: its slice is the current one now.
    on(s.viewportGridService, ['ACTIVE_VIEWPORT_ID_CHANGED', 'GRID_STATE_CHANGED'], { type: 'active-display-set-changed' }, sliceMayHaveChanged);
    on(s.displaySetService, ['DISPLAY_SETS_ADDED'], { type: 'display-sets-added' });
    this.listeners.add(cb);
    return () => {
      subs.forEach((x) => x.unsubscribe());
      this.listeners.delete(cb);
      try {
        for (const type of imageEvents) w.removeEventListener?.(type, onNewImage, true);
      } catch {
        /* the viewer document is gone */
      }
    };
  }
}
