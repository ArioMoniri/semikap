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
  manifestUrlFor,
  annotationSeriesLabel,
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
} from './bridge-core';
import type { DicomJsonManifest } from './dicom-json';
import { segDatasetToPart10 } from './dicom-seg';
import { proxyFailure, type IdcProxyError } from '../idc/proxy-errors';
import { watchWindow } from '../diagnostics/crash-log';
import { OfflineAssetsError } from '../offline/assets';
import { prepareLocalStudy, type LocalStudy, type LocalStudyFile } from './local-study';
import type { ConvertModality } from './nifti-to-dicom';
import { checkPlaneWrite, normalAxis, planeFromCamera, writePlaneIntoSlices, type PlaneRef, type PlaneWriteMode, type ViewPlane, type VoxelAxis } from './planes';
import { geometryFromImagePlanes, sliceSpacingWarning, type ImagePlane, type Vec3, type VolumeGeometry } from './geometry';
import { applySegmentOrigins, lo, SegmentProvenance, type SegmentAlgorithm, type SegmentOrigin } from './seg-provenance';
import { applySchemaToSegDataset, type SegmentLabelRef } from '../labels/dicom';
import type { LabelList } from '../labels/lists';
import type { LabelSchema } from '../labels/schema';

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
    };
    segmentationService: PubSub & {
      createLabelmapForDisplaySet(
        ds: OhifDisplaySet,
        options: { label?: string; segments?: Record<number, { label: string; active?: boolean }> }
      ): Promise<string>;
      addSegmentationRepresentation(viewportId: string, opts: { segmentationId: string }): Promise<void>;
      getSegmentation(id: string): OhifSegmentation | undefined;
      getSegmentations(): OhifSegmentation[];
      setSegmentColor(viewportId: string, segmentationId: string, index: number, color: number[]): void;
      setActiveSegmentation?(viewportId: string, segmentationId: string): void;
      /** Adds a segment and makes it the active one. `color` is RGBA, 0 to 255. */
      addSegment?(segmentationId: string, config?: { segmentIndex?: number; label?: string; color?: number[] }): void;
      setActiveSegment?(segmentationId: string, segmentIndex: number): void;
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
    measurementService?: PubSub & { getMeasurements(): Array<Record<string, unknown>> };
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
            getCurrentImageId?(): string | undefined;
            getCurrentImageIdIndex?(): number;
            getImageIds?(): string[];
            setImageIdIndex?(index: number): unknown;
            getCamera?(): { viewPlaneNormal?: number[]; focalPoint?: number[] };
            /** The on-screen canvas cornerstone draws into. */
            canvas?: { width: number; height: number; getContext(type: '2d'): { getImageData(x: number, y: number, w: number, h: number): { data: ArrayLike<number> } } | null };
            /** The image the viewport has loaded for its current slice. */
            csImage?: CsImage & { imageId?: string; color?: boolean; rgba?: boolean };
            getProperties?(): { voiRange?: { lower: number; upper: number }; invert?: boolean };
          }
        | undefined;
    };
    uiNotificationService?: { show(opts: { title: string; message: string; type?: string }): void };
  };
  commandsManager?: { runCommand(name: string, args?: Record<string, unknown>): unknown };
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
    utilities?: { jumpToSlice?(element: HTMLElement, opts: { imageIndex: number }): Promise<void> | void };
  };
  cornerstoneTools?: {
    segmentation: { triggerSegmentationEvents: { triggerSegmentationDataModified(id: string): void } };
    annotation: { state: { getAllAnnotations(): AnnotationLike[] } };
  };
  history: { pushState(data: unknown, unused: string, url: string): void };
  location: { origin: string; pathname: string; search: string; replace?(url: string): void };
  dispatchEvent(e: Event): boolean;
  addEventListener?(type: string, listener: (e: Event) => void, capture?: boolean): void;
  removeEventListener?(type: string, listener: (e: Event) => void, capture?: boolean): void;
  performance?: { timeOrigin: number };
  /** Paused in a background tab, as cornerstone's drawing is. */
  requestAnimationFrame?(callback: () => void): unknown;
  document?: { visibilityState?: string; readyState?: string };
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
   * A working layer of a tool (a preview), not a result: marked `scratch` in
   * {@link OhifBridge.listSegmentations} so lists, counts and exports can
   * leave it out. Remove it with {@link OhifBridge.removeSegmentation}.
   */
  scratch?: boolean;
}

export interface SegmentationSummary {
  segmentationId: string;
  label: string;
  segments: { index: number; label: string }[];
  displaySetInstanceUID: string | null;
  /** Present (true) on a tool's working layer (see {@link WriteLabelmapInput.scratch}). */
  scratch?: true;
}

/** Where {@link OhifBridge.goToSlice} put the active viewport. */
export interface SliceTarget {
  /** The slice now shown: a plane index of the series' voxel grid along `axis`. */
  index: number;
  /** Voxel axis the viewport looks along (2 for a stack or an axial view). */
  axis: VoxelAxis;
  /** True when the requested slice was outside the series and the nearest end is shown instead. */
  clamped: boolean;
}

export interface WritePlaneInput {
  /** An id from {@link OhifBridge.listSegmentations} of the viewer as it is now (ids change when the viewer restarts). */
  segmentationId: string;
  /** Label value to write: the segment's index, 1 or more. A value that is not a segment yet adds one. */
  segmentValue: number;
  /** The plane of the series' voxel grid to write, as {@link OhifBridge.getViewPlane} returns it. */
  plane: PlaneRef;
  /** The plane's mask, row by row (planeSize in planes.ts gives its size); non-zero means inside. */
  mask: ArrayLike<number>;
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
   * DICOM-SEG, with `edited` once a person changes it. Leave it out for a
   * preview or a hand-drawn mask (costs one read of the label volume).
   */
  origin?: 'semiautomatic' | 'automatic';
  /** Name and version of that tool or model, for the DICOM-SEG. */
  algorithm?: Pick<SegmentAlgorithm, 'name' | 'version' | 'family'>;
}

export interface WritePlaneResult {
  /** The id written into: always the one passed in. */
  segmentationId: string;
  /** Voxels whose label changed (0: nothing was written and nobody was told). */
  changedVoxels: number;
  /** True when `segmentValue` was not a segment before and one was added. */
  addedSegment: boolean;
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
  /** The value text the viewer shows next to the mark, on one line. */
  text: string;
  /** The viewer's second line (series and image number), when it keeps one. */
  secondary?: string[];
  /**
   * The plane the mark is on, counted along that plane's axis of the series
   * grid: for a mark on a slice of the series, the same number
   * {@link OhifBridge.getCurrentSliceIndex} gives when that slice is shown.
   */
  sliceIndex?: number;
  /** Anatomical name of that plane; `oblique` when the view was tilted against the grid. */
  plane?: ViewPlane['orientation'] | 'oblique';
  /** Numbers behind the text; empty when the viewer has worked out none. */
  values?: MeasurementValue[];
}

export type BridgeEvent =
  | { type: 'segmentations-changed' }
  | { type: 'measurements-changed' }
  | { type: 'active-display-set-changed' }
  | { type: 'display-sets-added' }
  /**
   * The active viewport shows another slice (scrolled, jumped, or another
   * viewport became active): once per change, not per redraw. `index` and
   * `axis` are a plane of the series' voxel grid, as {@link OhifBridge.getViewPlane}
   * gives it and {@link OhifBridge.goToSlice} takes it. Not sent while the view is oblique.
   * Moves made faster than the viewer draws are reported as one change, to the
   * slice that ends up shown.
   */
  | { type: 'slice-changed'; index: number; axis: VoxelAxis };

/** A segmentation id the viewer does not have (any more). */
const SEGMENTATION_GONE = 'The viewer no longer has this segmentation (it was removed, or the study was opened again).';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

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
  /** OHIF documents whose errors are recorded. */
  private watched = new WeakSet<object>();
  /** Errors the OHIF document reported since the current open started. */
  private viewerErrors: string[] = [];
  /** What wrote each segmentation the bridge created, and whether a person may have edited it since. */
  private provenance = new SegmentProvenance();
  /** By segmentation, then segment index: the label list and value each segment was made from. */
  private labelRefs = new Map<string, Map<number, SegmentLabelRef>>();
  /** OHIF documents whose segmentation edits are tracked. */
  private editWatched = new WeakSet<object>();
  /** Working layers of tools (see WriteLabelmapInput.scratch). */
  private scratch = new Set<string>();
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

  async waitForReady(timeoutMs = 60_000): Promise<void> {
    const t0 = Date.now();
    let checked = t0;
    while (!this.isReady()) {
      if (this.unavailable) throw new OfflineAssetsError();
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
      if (!w?.addEventListener || this.watched.has(w)) return;
    } catch {
      return; // The browser's error page (another origin): nothing to watch.
    }
    this.watched.add(w);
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
    await this.waitForReady();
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
      await this.waitForReady();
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
  private drawState(): 'drawn' | 'blank' | 'missing' | 'loading' | 'unknown' {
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
      const rgba = this.canvasPixels(canvas);
      if (!rgba) return 'unknown';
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
   */
  private canvasPixels(canvas: NonNullable<ViewportCanvas>): ArrayLike<number> | null {
    const Offscreen = (globalThis as { OffscreenCanvas?: typeof OffscreenCanvas }).OffscreenCanvas;
    if (Offscreen) {
      const scale = Math.min(1, 128 / Math.max(canvas.width, canvas.height));
      const w = Math.max(1, Math.round(canvas.width * scale));
      const h = Math.max(1, Math.round(canvas.height * scale));
      try {
        let sample = this.drawSample;
        if (!sample || sample.canvas.width !== w || sample.canvas.height !== h) {
          const small = new Offscreen(w, h);
          const ctx = small.getContext('2d', { willReadFrequently: true });
          sample = ctx ? { canvas: small, ctx } : null;
          this.drawSample = sample;
        }
        if (sample) {
          sample.ctx.clearRect?.(0, 0, w, h);
          sample.ctx.drawImage(canvas as unknown as CanvasImageSource, 0, 0, w, h);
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
        const state = this.drawState();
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
    const study = await prepareLocalStudy(files, {
      ...(opts.createUrl ? { createUrl: opts.createUrl } : {}),
      ...(opts.modality ? { modality: opts.modality } : {}),
    });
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
    this.opening++;
    let ds: OhifDisplaySet;
    try {
      ds = await this.openUntilDrawn(async (restart) => {
        if (restart) {
          await this.waitForReady();
          await this.restartViewer(seq);
        }
        const shown = await this.openPath(
          studyInstanceUID,
          seriesInstanceUIDs,
          (mode) =>
            buildViewerPath({ mode, dataSource: 'idc', studyInstanceUIDs: [studyInstanceUID], seriesInstanceUIDs }),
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
    const major = n.indexOf(Math.max(...n));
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

  /**
   * Give the viewer keyboard focus after a study opens, so the arrow keys
   * page through slices (OHIF's hotkeys listen on its own document) without
   * a click into the viewport first.
   */
  focusViewer(): void {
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

  /** The active cornerstone viewport, or undefined while OHIF has none. */
  private activeViewport() {
    try {
      const s = this.services();
      return s.cornerstoneViewportService?.getCornerstoneViewport(s.viewportGridService.getActiveViewportId());
    } catch {
      return undefined;
    }
  }

  /** Scroll the active viewport to `index`: cornerstone's jumpToSlice, else the viewport's own API. */
  private async scrollActiveViewport(index: number): Promise<void> {
    this.stopLateSettle?.();
    const vp = this.activeViewport();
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
   * The slice the active viewport shows, as a plane of the series' voxel
   * grid, without waiting for anything. `count` is the number of planes along
   * `axis`; `mirrored` when the viewport numbers its slices against that
   * axis (a volume viewport counts along its camera, whichever way the voxel
   * axis runs). Null when nothing is shown or the view is oblique.
   */
  private viewSlice(): { axis: VoxelAxis; index: number; count: number; mirrored: boolean } | null {
    try {
      const vp = this.activeViewport();
      const k = vp?.getCurrentImageIdIndex?.();
      if (!vp || typeof k !== 'number') return null;
      const ds = this.tryActiveDisplaySet();
      const cam = vp.type && vp.type !== 'stack' ? vp.getCamera?.() : undefined;
      if (cam?.viewPlaneNormal && cam.focalPoint && ds?.imageIds?.length) {
        const g = this.gridOf(ds);
        const plane = planeFromCamera(g, cam.viewPlaneNormal, cam.focalPoint);
        if (!plane) return null;
        const n = cam.viewPlaneNormal;
        const a = plane.axis * 3;
        const along = n[0]! * g.direction[a]! + n[1]! * g.direction[a + 1]! + n[2]! * g.direction[a + 2]!;
        return { axis: plane.axis, index: plane.index, count: g.dims[plane.axis], mirrored: along < 0 };
      }
      // A stack viewport shows the series' own slices, in their order.
      return { axis: 2, index: k, count: vp.getImageIds?.().length || ds?.imageIds?.length || 0, mirrored: false };
    } catch {
      return null; // the viewer is starting, or the series has no patient geometry
    }
  }

  /**
   * Show slice `index` in the active viewport and wait until it is shown.
   *
   * `index` counts planes of the series' voxel grid along the axis the
   * viewport looks along: the same numbering as {@link getViewPlane}, the
   * `slice-changed` event and the planes of {@link readSegmentation}. On a
   * stack or an axial view that is also {@link getCurrentSliceIndex}. An
   * index outside the series goes to the nearest end and the result says so
   * (`clamped`); a fraction goes to the nearest slice.
   *
   * Throws, in plain words, when nothing is shown, the view is oblique, or
   * the viewport did not get there within {@link goToSliceWaitMs}.
   */
  async goToSlice(index: number): Promise<SliceTarget> {
    if (!Number.isFinite(index)) throw new Error('The slice number is not a number');
    this.sliceMoves++;
    if (!this.activeViewport()?.element) throw new Error('No image is shown in the viewer, so there is no slice to go to');
    const view = this.viewSlice();
    if (!view) throw new Error('The viewport shows an oblique plane, which has no slice number. Use an axial, coronal or sagittal view.');
    const wanted = Math.round(index);
    const target = Math.max(0, view.count > 0 ? Math.min(view.count - 1, wanted) : wanted);
    await this.scrollActiveViewport(view.mirrored ? view.count - 1 - target : target);
    const arrived = () => {
      const now = this.viewSlice();
      return now?.axis === view.axis && now.index === target;
    };
    for (const t0 = Date.now(); !arrived(); await sleep(25)) {
      if (Date.now() - t0 > this.goToSliceWaitMs) throw new Error(`The viewer did not move to slice ${target + 1}. Try again once the image is shown.`);
    }
    return { index: target, axis: view.axis, clamped: target !== wanted };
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

  /** Keep the viewport on `target` for ~2.5 s against a reset to `start` (see jumpToMiddleSlice). */
  private async holdSlice(target: number, start: number, seq: number): Promise<void> {
    let retries = 0;
    const moves = this.sliceMoves;
    for (const t0 = Date.now(); Date.now() - t0 < 2_500 && retries < 5; ) {
      await sleep(100);
      if (seq !== this.openSeq || moves !== this.sliceMoves) return;
      const k = this.activeViewport()?.getCurrentImageIdIndex?.();
      if (typeof k !== 'number' || k === target) continue;
      if (k !== start) return; // the user scrolled
      retries++;
      try {
        await this.scrollActiveViewport(target);
      } catch {
        return;
      }
    }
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
    const specs: SegmentSpec[] = input.segments.length ? input.segments : [{ index: 1, label: 'Segment 1' }];
    specs.forEach((seg, i) => {
      segments[seg.index] = { label: seg.label, ...(i === 0 ? { active: true } : {}) };
    });
    const segmentationId = await s.segmentationService.createLabelmapForDisplaySet(ds, {
      label: input.name,
      segments,
    });
    this.trackEdits();
    if (input.scratch) this.scratch.add(segmentationId);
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
      await s.segmentationService.addSegmentationRepresentation(vpId, { segmentationId });
      specs.forEach((seg, i) => {
        try {
          s.segmentationService.setSegmentColor(vpId, segmentationId, seg.index, hexToRgba(seg.color, i));
        } catch {
          /* colour is cosmetic */
        }
      });
    }
    return segmentationId;
  }

  /**
   * Follow OHIF's segmentation events in the current viewer document: a data
   * change marks the segmentation as possibly edited (the export then checks
   * which segments really changed); a removed segmentation is forgotten.
   */
  private trackEdits(): void {
    const w = this.getWindow();
    const svc = w?.services?.segmentationService;
    if (!w || !svc || this.editWatched.has(w)) return;
    this.editWatched.add(w);
    const idOf = (payload: unknown): string | undefined => {
      const id = (payload as { segmentationId?: unknown } | null)?.segmentationId;
      return typeof id === 'string' ? id : undefined;
    };
    const modified = svc.EVENTS?.SEGMENTATION_DATA_MODIFIED;
    if (modified) svc.subscribe(modified, (p) => this.provenance.markModified(idOf(p)));
    const removed = svc.EVENTS?.SEGMENTATION_REMOVED;
    if (removed) {
      svc.subscribe(removed, (p) => {
        const id = idOf(p);
        if (id) this.forgetSegmentation(id);
      });
    }
  }

  /** Drop what the bridge keeps about a segmentation that is gone. */
  private forgetSegmentation(segmentationId: string): void {
    this.provenance.forget(segmentationId);
    this.labelRefs.delete(segmentationId);
    this.scratch.delete(segmentationId);
  }

  /** Tell every subscriber of a change the bridge made itself. */
  private announce(e: BridgeEvent): void {
    for (const cb of [...this.listeners]) cb(e);
  }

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
   * Write a slice mask into one label of a segmentation that exists, in
   * place: the segmentation keeps its id, its other planes and (unless the
   * mode says otherwise) its other labels, and the viewer repaints.
   *
   * - `mode: 'fill-empty-and-same'` adds the mask to the label and never
   *   erases a voxel; `'replace'` makes the label on that plane exactly the
   *   mask and overwrites other labels under it (see {@link PlaneWriteMode}).
   * - A `segmentValue` that is not a segment yet adds it with `segment`'s
   *   name and colour. The segment the person paints with stays the active one.
   * - With `origin`, the segment is recorded as a tool's (see {@link WritePlaneInput.origin}).
   * - Subscribers get one `segmentations-changed` by the time the call
   *   returns, or none when no voxel changed. (OHIF sends its own about a
   *   second later, once it has recomputed the segment statistics.)
   *
   * Everything is checked first; a call that throws has changed nothing. The
   * id is looked up in the viewer as it is now, so an id from before a viewer
   * restart fails with a plain message instead of writing somewhere else.
   * Labelmaps only (no contours), axial, coronal or sagittal planes only.
   */
  async writePlaneIntoSegmentation(input: WritePlaneInput): Promise<WritePlaneResult> {
    const w = this.win();
    const svc = this.services().segmentationService;
    const { segmentationId, segmentValue: value, plane, mask, mode } = input;
    const seg = svc.getSegmentation(segmentationId);
    if (!seg) throw new Error(SEGMENTATION_GONE);
    if (mode !== 'fill-empty-and-same' && mode !== 'replace') throw new Error(`Unknown write mode "${String(mode)}"`);
    if (!Number.isInteger(value) || value < 1) throw new Error('The label value must be a whole number from 1 up');
    const lm = seg.representationData.Labelmap;
    if (!lm?.imageIds?.length) throw new Error('Only labelmap segmentations can be written into');
    const ds = this.displaySetForSegmentation(seg);
    if (!ds) throw new Error('The series this segmentation belongs to is not loaded');
    // A segment OHIF keeps in another labelmap (it overlaps another segment) is not in these arrays.
    const binding = lm.segmentBindings?.[String(value)];
    if (binding && ((lm.primaryLabelmapId && binding.labelmapId && binding.labelmapId !== lm.primaryLabelmapId) || (binding.labelValue ?? value) !== value)) {
      throw new Error('This segment overlaps another one and is stored apart from the rest; a slice cannot be written into it');
    }
    const { dims } = this.gridOf(ds);
    const slices = this.labelSlices(lm, ds);
    const bytes = slices.find((x) => x)?.BYTES_PER_ELEMENT ?? 1;
    const max = 2 ** (8 * Math.min(bytes, 4)) - 1;
    if (value > max) throw new Error(`This segmentation holds label values up to ${max}`);
    const exists = !!seg.segments[String(value)];
    if (!exists && !svc.addSegment) throw new Error('This viewer cannot add a segment to a segmentation');
    checkPlaneWrite(slices, dims, plane, mask);
    this.trackEdits();

    let changedVoxels = 0;
    // No await in here: the viewer's own events of this change are held back, then told once.
    this.quiet++;
    try {
      if (!exists) {
        const painting = Object.entries(seg.segments).find(([, v]) => v?.active)?.[0];
        svc.addSegment!(segmentationId, {
          segmentIndex: value,
          ...(input.segment?.label ? { label: input.segment.label } : {}),
          ...(input.segment?.color ? { color: hexToRgba(input.segment.color) } : {}),
        });
        // OHIF makes a new segment the active one; the person's brush stays on theirs.
        if (painting !== undefined) svc.setActiveSegment?.(segmentationId, Number(painting));
        const { labelListId, labelValue } = input.segment ?? {};
        if (labelListId && labelValue !== undefined) {
          const refs = this.labelRefs.get(segmentationId) ?? new Map<number, SegmentLabelRef>();
          refs.set(value, { labelListId, labelValue });
          this.labelRefs.set(segmentationId, refs);
        }
      }
      changedVoxels = writePlaneIntoSlices(slices, dims, plane, mask, value, mode);
      // Changing the arrays alone repaints nothing: cornerstone redraws the labelmap on this event.
      if (changedVoxels) w.cornerstoneTools!.segmentation.triggerSegmentationEvents.triggerSegmentationDataModified(segmentationId);
    } finally {
      this.quiet--;
    }
    if (changedVoxels || !exists) this.announce({ type: 'segmentations-changed' });
    if (input.origin && (changedVoxels || !exists)) {
      const algorithm: SegmentAlgorithm = {
        name: 'Interactive tool',
        version: 'unknown',
        ...input.algorithm,
        type: input.origin === 'automatic' ? 'AUTOMATIC' : 'SEMIAUTOMATIC',
      };
      this.provenance.recordSegmentWrite(segmentationId, value, algorithm, (await this.readSegmentation(segmentationId)).labels);
    }
    return { segmentationId, changedVoxels, addedSegment: !exists };
  }

  /**
   * Remove a segmentation from the viewer: a tool's working layer, or a
   * result that is being replaced. It leaves {@link listSegmentations},
   * every viewport stops drawing it, its label images are freed, and
   * subscribers get one `segmentations-changed`. Not undoable.
   *
   * Returns false, and tells nobody, when the viewer has no segmentation
   * with this id: it was removed already, or the id is from before the
   * viewer restarted. Nothing else is ever removed in its place.
   */
  removeSegmentation(segmentationId: string): boolean {
    const svc = this.services().segmentationService;
    const seg = svc.getSegmentation(segmentationId);
    if (!seg) {
      this.forgetSegmentation(segmentationId);
      return false;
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
    this.announce({ type: 'segmentations-changed' });
    return true;
  }

  /**
   * Origin of each segment of a segmentation: AUTOMATIC (model output as
   * written), SEMIAUTOMATIC (edited model output, or an interactive tool's)
   * or MANUAL (drawn by hand). Empty for segmentations the bridge did not
   * write. Reads the labels back only when OHIF reported a change.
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
        current = (await this.readSegmentation(segmentationId)).labels;
      } catch {
        // Unreadable: the segments count as edited rather than as untouched.
      }
    }
    return this.provenance.origins(segmentationId, indices, current);
  }

  private displaySetForSegmentation(seg: OhifSegmentation): OhifDisplaySet | null {
    const ref = seg.representationData.Labelmap?.referencedImageIds?.[0];
    if (!ref) return null;
    const all = this.services().displaySetService.getActiveDisplaySets();
    return all.find((d) => d.imageIds?.includes(ref)) ?? null;
  }

  listSegmentations(): SegmentationSummary[] {
    const s = this.getWindow()?.services;
    if (!s) return [];
    return s.segmentationService.getSegmentations().map((seg) => ({
      segmentationId: seg.segmentationId,
      label: seg.label ?? seg.segmentationId,
      segments: Object.entries(seg.segments)
        .filter(([, v]) => !!v)
        .map(([k, v]) => ({ index: Number(k), label: v!.label ?? `Segment ${k}` })),
      displaySetInstanceUID: this.displaySetForSegmentation(seg)?.displaySetInstanceUID ?? null,
      ...(this.scratch.has(seg.segmentationId) ? { scratch: true as const } : {}),
    }));
  }

  /** Read an OHIF labelmap back as a label volume on its source series grid. */
  async readSegmentation(segmentationId: string): Promise<ReadSegmentationResult> {
    const w = this.win();
    const s = this.services();
    const seg = s.segmentationService.getSegmentation(segmentationId);
    if (!seg) throw new Error('Segmentation not found');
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
    return m.getMeasurements().map((x) => ({
      uid: String(x.uid ?? ''),
      toolName: String(x.toolName ?? ''),
      label: String(x.label ?? ''),
      ...measurementText(x.displayText),
      ...this.measurementPlace(s, x),
      values: measurementValues(x.data),
    }));
  }

  /**
   * The plane a measurement was drawn on. A mark on a slice of the series
   * names its image; one drawn on a reformatted view names none, so the plane
   * comes from the view direction and the mark's first point, the way
   * {@link getViewPlane} reads a camera.
   */
  private measurementPlace(s: NonNullable<OhifWindowLike['services']>, x: Record<string, unknown>): Pick<MeasurementSummary, 'sliceIndex' | 'plane'> {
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
        return { sliceIndex: image, plane: normalAxis(g, g.direction.slice(6, 9))?.orientation ?? 'oblique' };
      }
      const along = normalAxis(g, normal);
      if (!along) return { plane: 'oblique' };
      if (along.axis === 2 && image >= 0) return { sliceIndex: image, plane: along.orientation };
      const index = isVec(point) ? Math.round(worldToVoxel(g, point)[along.axis]) : -1;
      return index >= 0 && index < g.dims[along.axis] ? { sliceIndex: index, plane: along.orientation } : { plane: along.orientation };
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
   */
  async dicomSegBytes(
    segmentationId: string,
    opts: { schema?: LabelSchema | null; lists?: readonly LabelList[] } = {}
  ): Promise<Uint8Array<ArrayBuffer>> {
    const cm = this.win().commandsManager;
    if (!cm) throw new Error('OHIF commands are not available');
    if (!this.services().segmentationService.getSegmentation(segmentationId)) throw new Error('Segmentation not found');
    const out = (await cm.runCommand('generateSegmentation', { segmentationId })) as { dataset?: Record<string, unknown> } | undefined;
    if (!out?.dataset) throw new Error('The viewer did not produce a DICOM-SEG for this segmentation');
    // Copy into this window's realm: dcmjs tests ArrayBuffer / typed arrays
    // with instanceof, which fails for objects made in the viewer iframe.
    const dataset = structuredClone(out.dataset);
    const origins = await this.segmentOrigins(segmentationId);
    nameSegDataset(dataset, this.services().segmentationService.getSegmentation(segmentationId)?.label, origins);
    applySchemaToSegDataset(dataset, opts.schema ?? null, { refs: this.segmentLabelRefs(segmentationId), lists: opts.lists ?? [] });
    return segDatasetToPart10(dataset);
  }

  /**
   * Subscribe to the viewer events the shell cares about, in the viewer
   * document as it is now (subscribe again after the viewer restarts).
   * Returns an unsubscribe. A change the bridge makes itself in several
   * steps ({@link writePlaneIntoSegmentation}, {@link removeSegmentation})
   * arrives as one `segmentations-changed` when it is done, not one per step.
   */
  subscribe(cb: (e: BridgeEvent) => void): () => void {
    const w = this.getWindow();
    const s = w?.services;
    if (!w || !s) return () => undefined;
    const subs: Array<{ unsubscribe(): void }> = [];
    const on = (svc: PubSub | undefined, names: string[], ev: BridgeEvent, then?: () => void) => {
      if (!svc) return;
      for (const n of names) {
        const key = svc.EVENTS?.[n];
        if (!key) continue;
        subs.push(
          svc.subscribe(key, () => {
            if (ev.type === 'segmentations-changed' && this.quiet > 0) return;
            cb(ev);
            then?.();
          })
        );
      }
    };
    on(
      s.segmentationService,
      ['SEGMENTATION_ADDED', 'SEGMENTATION_MODIFIED', 'SEGMENTATION_REMOVED', 'SEGMENTATION_DATA_MODIFIED'],
      { type: 'segmentations-changed' }
    );
    on(s.measurementService, ['MEASUREMENT_ADDED', 'MEASUREMENT_UPDATED', 'MEASUREMENT_REMOVED', 'MEASUREMENTS_CLEARED'], {
      type: 'measurements-changed',
    });

    // slice-changed: cornerstone announces a new image on the viewport's
    // element, also when it only redraws the slice it had. Compare with the
    // slice last reported, and listen on the window while the event travels
    // down, so a viewport OHIF mounts later is heard too.
    const key = (v: { axis: VoxelAxis; index: number } | null) => (v ? `${v.axis}:${v.index}` : null);
    let last = key(this.viewSlice());
    const sliceMayHaveChanged = () => {
      const now = this.viewSlice();
      const k = key(now);
      if (!now || k === last) return;
      last = k;
      cb({ type: 'slice-changed', index: now.index, axis: now.axis });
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
