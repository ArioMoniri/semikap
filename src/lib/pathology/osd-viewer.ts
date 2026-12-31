// OpenSeadragon-based whole-slide viewer.
//
// Tiles never come from a URL: a custom tile source overrides
// `downloadTileStart`, maps the OSD tile to a level-0 rectangle
// (tile-geometry.ts) and paints the loader's RGBA pixels into a canvas.
// Every byte stays in memory. Tile reads go through a queue that cancels
// the tiles that leave the view (tile-queue.ts, #285).

import OpenSeadragon from 'openseadragon';
import type { SlideAssociatedImages, SlideDisplayWindow, SlideMetadata, SlideStackControl, TileLoader } from '../../types';
import { drawerForRenderer, webglRendererName } from './osd-drawer';
import {
  adjustmentTable,
  applyAdjustmentTable,
  DEFAULT_DISPLAY,
  normaliseDisplay,
  type SlideDisplaySettings,
} from './display';
import { osdMaxLevel, osdTileRegion, tileWanted, type SlideView, type TileRegion } from './tile-geometry';
import { createTileQueue, type TileQueue } from './tile-queue';
import { isAbortError } from './tilesources/tiff-decode-pool';
import { parseHex } from './overlay';
import { applyStainNorm } from './baseline/stain-norm';
import {
  ORIENTATION_KEYS,
  UPRIGHT,
  applyAffine,
  composeAffine,
  invertAffine,
  mirror,
  osdRotation,
  turn,
  viewTransform,
  type Affine,
  type Orientation,
} from './view-transform';
import { ShapeDraw, ShapeIndex, paddedRegion, viewRect, type Marker, type PackedShapes } from './vector-layer';
import type { BoxGridParts } from '../geometry/grid';
import { bucketCounts, pointsInView, type BucketCounts, type CellPart } from './cell-markers';
import { createCellClient, type CellClient } from './cell-client';
import { chooseScaleBar, screenUmPerPx } from './scale-bar';
import { bandHeight, drawBand, type FigureKey } from './figure';
import { BRUSH_PALETTE, clampOpacity, defaultRasterLooks, drawnAlpha, type LayerLook, type RasterLayerKey } from './layers';

export type DragMode = 'pan' | 'distance' | 'brush' | 'eraser';


const TILE_SIZE = 512;
/** A tile parked out of view is read anyway after this long, so that
 *  OpenSeadragon's own request timeout (below) is never reached. */
const PARKED_RESUME_MS = 60_000;
const TILE_TIMEOUT_MS = 300_000;

/** Main-thread time a frame may spend drawing vector layers (ms). */
const VECTOR_BUDGET_MS = 8;

/** A view of the vector canvas: the level-0 → CSS px transform and the canvas size in CSS and device pixels. */
interface VectorView {
  m: Affine;
  w: number;
  h: number;
  bw: number;
  bh: number;
}

/** A layer being drawn for one view, in steps. */
interface VectorJob {
  canvas: HTMLCanvasElement;
  view: VectorView;
  draw: ShapeDraw;
}

interface VectorLayer {
  shapes: VectorShapes;
  index: ShapeIndex;
  style: VectorStyle;
  visible: boolean;
  /** 0..1, applied when the layer's bitmap is composed: a change draws no shapes. */
  opacity: number;
  /** The layer drawn for `view`. */
  cache: { canvas: HTMLCanvasElement; view: VectorView } | null;
  job: VectorJob | null;
  /** A canvas to draw the next job into. */
  spare: HTMLCanvasElement | null;
  /** The layer's points the GPU draws (#369), counted, so the rest is drawn in the mode the whole layer would be. */
  gpuPoints?: BucketCounts;
}

/**
 * The 2D context of a vector-layer canvas, made unaccelerated (#258 V2): the
 * layer's raster, its bitmaps and the blits between them then happen on the
 * main thread, inside the frame budget, where they are measured. With a GPU
 * canvas (software GL on CI) the same work queued in the graphics process
 * unmeasured, and a later task waited seconds for it. Reading the canvas back
 * (as the budgeted batches and the tests do) is also cheap then.
 */
function vectorContext(c: HTMLCanvasElement): CanvasRenderingContext2D | null {
  return c.getContext('2d', { willReadFrequently: true });
}

const sameView = (a: VectorView, b: VectorView): boolean =>
  a.w === b.w &&
  a.h === b.h &&
  a.bw === b.bw &&
  a.bh === b.bh &&
  (['a', 'b', 'c', 'd', 'e', 'f'] as const).every((k) => Math.abs(a.m[k] - b.m[k]) <= 1e-9 * Math.max(1, Math.abs(b.m[k])));

export interface DistanceMeasurement {
  /** Length in microns (null when MPP unknown). */
  microns: number | null;
  /** Length in level-0 pixels. */
  pixels: number;
  /** Endpoints in level-0 pixels. */
  start: [number, number];
  end: [number, number];
}

export interface ProbeReading {
  px: [number, number];
  mpp: [number, number] | null;
}

export interface LevelRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A pre-coloured image laid over a level-0 rectangle of the slide. */
export interface MaskOverlay {
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
  /** Region the image covers, level-0 pixels. */
  level0: LevelRect;
  /** 0..1, multiplied with the per-pixel alpha. */
  opacity: number;
}

/** Overlay layers, drawn in this order (model result, then the built-in tools' masks, then SAM). */
export type OverlayLayer = 'model' | 'baseline' | 'sam';

/** How a vector layer is drawn: an outline colour, a dash and a point marker (lib/overlays/styles.ts). */
export interface VectorStyle {
  /** "#rrggbb". */
  color: string;
  /** Dash lengths in screen pixels, "8,4"; "" for a solid line. */
  lineDash: string;
  lineWidth: number;
  marker: Marker;
  /** Two parallel lines with a clear gap between them (the reference, #287 PV2). */
  double?: boolean;
}

/** A packed layer and its grid, as the vector worker hands them over (vector-load.ts). */
export interface VectorShapes {
  packed: PackedShapes;
  grid: BoxGridParts;
  /**
   * A layer of many points (#369): its points sorted for the GPU, and its
   * other shapes. Where WebGL2 starts, the GPU draws the points and the 2D
   * layer the rest; elsewhere the 2D layer draws everything.
   */
  cells?: CellPart | null;
}

export interface BrushBuffer {
  buffer: Uint8Array;
  width: number;
  height: number;
  /** Level-0 rectangle the brush buffer covers (always the whole slide). */
  level0: LevelRect;
}

export interface OsdViewer {
  meta: SlideMetadata;
  /** Display window, for slides with more than 8 bits per sample. Call
   *  refreshTiles() after changing it. */
  display?: SlideDisplayWindow;
  /** Label, macro and overview images of the file (A2). Read only while the
   *  user has the label and macro switch on; never drawn into the view. */
  associated?: SlideAssociatedImages;
  /** The visible level-0 region after the view moved, at most once a frame (A2). */
  onVisibleRegion(listener: (region: LevelRect | null) => void): () => void;
  /** Centre the view on a level-0 point, keeping the zoom (A2). */
  panTo(level0X: number, level0Y: number): void;
  /** Channels and focal plane, for slides with several (A1). Call
   *  refreshTiles() after changing it. */
  stack?: SlideStackControl;
  setDragMode(mode: DragMode): void;
  /** Measurement events: a finished line, or null when cleared. */
  onMeasure(listener: (m: DistanceMeasurement | null) => void): () => void;
  onProbe(listener: (p: ProbeReading | null) => void): () => void;
  /** Set the calibration used by the ruler and the probe. */
  setCalibration(mppX: number | null, mppY: number | null): void;
  fit(): void;
  zoomBy(factor: number): void;
  oneToOne(): void;
  /** Return to the home view, upright and unmirrored, and clear the
   *  measurement. Overlays stay. */
  reset(): void;
  /** A quarter turn on screen: 1 clockwise, -1 anticlockwise. */
  turn(step: 1 | -1): void;
  /** Mirror the view left to right. */
  mirror(): void;
  orientation(): Orientation;
  onOrientation(listener: (o: Orientation) => void): () => void;
  /** Level-0 pixel → viewer-element CSS pixel, for the view on screen now. */
  viewTransform(): Affine;
  /** The current view (slide + overlays) as PNG. Under the image, a band
   *  drawn on the figure's canvas (#287 PV4): a scale bar (when the slide's
   *  µm per pixel is known) and `keys`, the shown layers by name, on one
   *  row, then `caption` (the display settings, #286). */
  screenshot(caption?: string, keys?: readonly FigureKey[]): Promise<Blob | null>;
  /** µm one screen (CSS) pixel spans now, along the screen's x axis; null without a resolution. */
  screenUmPerPx(): number | null;
  /** Zoom about the view's centre until one screen pixel spans `um` µm (within the viewer's zoom limits). */
  zoomToUmPerPx(um: number): void;
  /** Called after the view is drawn for a new zoom, pan, turn or size (the scale bar, #287 PV4). */
  onViewDrawn(listener: () => void): () => void;
  /** How tiles are shown (#286): the slide's colour profile, brightness,
   *  contrast and gamma. Display only: `readLevel0Region` and every other
   *  reader get the stored pixels. Re-reads the tiles when it changes. */
  setDisplay(settings: SlideDisplaySettings): void;
  setOverlay(layer: OverlayLayer, overlay: MaskOverlay | null): void;
  /**
   * Read-only vector shapes (reference and products, #258 V2), drawn as
   * outlines above every other layer in the order they were first set. Null
   * takes the layer away. The viewer is not rebuilt.
   */
  setShapes(key: string, shapes: VectorShapes | null, style?: VectorStyle): void;
  setShapesVisible(key: string, visible: boolean): void;
  /**
   * Show or hide a layer and set its opacity (#287 PV2): a vector layer by
   * its key, or the model result, the brush or the SAM mask. Display only:
   * the masks and the brush buffer are not changed. Unknown keys are ignored.
   */
  setLayerLook(key: string, look: Partial<LayerLook>): void;
  /** Called after each brush stroke, undo and clear: whether anything is painted. */
  onBrushChange(listener: (painted: boolean) => void): () => void;
  /** Fit a level-0 region in the view, with `padding` of its size around it on each side. */
  goToRegion(rect: LevelRect, padding?: number): void;
  setBrushLabel(label: number): void;
  /** Brush radius in level-0 pixels. */
  setBrushRadius(radius: number): void;
  undoBrush(): void;
  clearBrush(): void;
  getBrushBuffer(): BrushBuffer;
  /** Level-0 rectangle currently visible, clipped to the slide. */
  getVisibleRegion(): LevelRect | null;
  readLevel0Region(
    level0X: number,
    level0Y: number,
    level0W: number,
    level0H: number,
    targetW: number,
    targetH: number
  ): Promise<{ rgba: Uint8ClampedArray; width: number; height: number }>;
  /** Viewer-element CSS pixel → level-0 pixel (the exact inverse of
   *  viewTransform); null outside the slide. */
  canvasToLevel0(canvasX: number, canvasY: number): { x: number; y: number } | null;
  /** Level-0 pixel → viewer-element CSS pixel. */
  level0ToCanvas(slideX: number, slideY: number): { x: number; y: number } | null;
  /** Report the cursor at a viewer-element CSS pixel to the probe
   *  listeners (null: cursor left). For layers that sit above the viewer
   *  and take the pointer, such as the SAM prompt layer. */
  probeAt(canvasX: number | null, canvasY?: number): void;
  /** Re-read every tile, e.g. after the display window changed. */
  refreshTiles(): void;
  destroy(): void;
  /** The view now (#287 PV6): the level-0 pixel at the viewer's centre and CSS pixels per level-0 pixel. */
  getView(): SlideViewState;
  /** Go to a view at once. */
  setView(v: SlideViewState): void;
  /** Called whenever the view moves, zooms, turns or mirrors. */
  onViewChange(listener: () => void): () => void;
  /** Turn and mirror to this orientation. */
  setOrientation(o: Orientation): void;
  /** A vector layer as set, to draw it in another pane; null when there is none. */
  getShapes(key: string): { shapes: VectorShapes; style: VectorStyle } | null;
  /** The keys of the vector layers, in the order they are drawn. */
  shapeKeys(): string[];
  /** A raster overlay as set, to draw it in another pane. */
  getOverlay(layer: OverlayLayer): MaskOverlay | null;
}

/** A view of a slide: its centre in level-0 pixels and its scale in CSS pixels per level-0 pixel. */
export interface SlideViewState {
  cx: number;
  cy: number;
  scale: number;
}

/**
 * OpenSeadragon keys that are off (#281): R rotate, F flip, J and K previous
 * and next page. By `keyCode`, as OpenSeadragon's own key handler reads them,
 * so they are off on every keyboard layout.
 */
const VIEWER_KEYS_OFF = new Set([82, 70, 74, 75]);

export function createOsdViewer(opts: {
  element: HTMLElement;
  loader: TileLoader;
  /** False when another viewer shares the loader (a compare pane, #287 PV6): destroy() leaves it open. */
  ownsLoader?: boolean;
}): OsdViewer {
  const { loader } = opts;
  const meta: SlideMetadata = { ...loader.meta };

  /** How tiles are drawn (#286); only the slide view's own tile reads use it. */
  let display: SlideDisplaySettings = { ...DEFAULT_DISPLAY };
  let displayTimer: ReturnType<typeof setTimeout> | null = null;
  // Set right after the viewer is made; tiles asked for before that are wanted.
  let viewerRef: OpenSeadragon.Viewer | null = null;
  const tileQueue: TileQueue = createTileQueue({
    read: async (r, signal) => {
      const shown = display;
      const tile = await loader.readRegion(r.x, r.y, r.width, r.height, r.targetWidth, r.targetHeight, {
        signal,
        colourProfile: shown.colourProfile,
      });
      if (shown.stainNorm) applyStainNorm(tile.rgba, shown.stainNorm);
      const lut = adjustmentTable(shown);
      if (lut) applyAdjustmentTable(tile.rgba, lut);
      return tile;
    },
    wanted: (r) => (viewerRef ? tileWanted(r, currentViews(viewerRef)) : true),
    isAbort: isAbortError,
    resumeAfterMs: PARKED_RESUME_MS,
    // Tiles being read, on the viewer element: lets tests wait for the view
    // to settle without taking screenshots.
    onChange: ({ reading }) => {
      opts.element.dataset.tilesReading = String(reading);
    },
  });
  const drawer = drawerForRenderer(webglRendererName());

  const viewer = OpenSeadragon({
    element: opts.element,
    showNavigationControl: false,
    showNavigator: true,
    navigatorAutoFade: true,
    navigatorBackground: '#0b1d3a',
    navigatorOpacity: 0.75,
    navigatorSizeRatio: 0.18,
    navigatorPosition: 'BOTTOM_RIGHT',
    immediateRender: false,
    preserveImageSizeOnResize: true,
    visibilityRatio: 0.5,
    constrainDuringPan: true,
    minZoomImageRatio: 0.5,
    maxZoomPixelRatio: 8,
    crossOriginPolicy: false,
    ajaxWithCredentials: false,
    // A new tile is drawn at once, not faded in over several frames: each
    // fade frame redraws the whole view, which costs the most where there is
    // no GPU (#285).
    blendTime: 0,
    smoothTileEdgesMinZoom: Infinity,
    showFullPageControl: false,
    // A failed decode is retried before the tile is given up.
    tileRetryMax: 2,
    tileRetryDelay: 300,
    // Parked tiles (tile-queue.ts) stay open requests; see PARKED_RESUME_MS.
    timeout: TILE_TIMEOUT_MS,
    // While tiles are re-read (refreshTiles), the old and the new tile set
    // are the same slide at the same place, so the viewport's coordinate
    // conversions stay exact with two items in the world.
    silenceMultiImageWarnings: true,
    ...(drawer ? { drawer } : {}),
    tileSources: buildTileSource(meta, 0, tileQueue) as unknown as OpenSeadragon.TileSourceOptions,
  } as OpenSeadragon.Options);
  viewerRef = viewer;
  // Whether every tile of the current view is drawn, on the viewer element,
  // for tests (with data-tiles-reading).
  viewer.addHandler('fully-loaded-change', (e) => {
    opts.element.dataset.viewLoaded = String((e as unknown as { fullyLoaded: boolean }).fullyLoaded);
  });
  const reviewTiles = () => tileQueue.review();
  // While the view moves or its tiles are still arriving, the 2D canvas
  // drawer draws without smoothing; once the view rests with every tile in,
  // it is drawn smoothed once (#285). Where there is no GPU, smoothed drawing
  // of a screen of scaled tiles, redone in every frame of a zoom and for
  // every tile that arrives, was the main thread's largest cost.
  if (drawer === 'canvas') {
    let animating = false;
    let loaded = false;
    let smoothed = true;
    const update = () => {
      const on = !animating && loaded;
      if (on === smoothed) return;
      smoothed = on;
      (viewer as unknown as { drawer?: { setImageSmoothingEnabled?(v: boolean): void } }).drawer?.setImageSmoothingEnabled?.(on);
    };
    viewer.addHandler('animation-start', () => {
      animating = true;
      update();
    });
    viewer.addHandler('animation-finish', () => {
      animating = false;
      update();
    });
    viewer.addHandler('fully-loaded-change', (e) => {
      loaded = (e as unknown as { fullyLoaded: boolean }).fullyLoaded;
      update();
    });
  }
  viewer.addHandler('animation', reviewTiles);
  viewer.addHandler('animation-finish', reviewTiles);
  viewer.addHandler('resize', reviewTiles);
  viewer.addHandler('rotate', reviewTiles);
  const parkedTimer = setInterval(reviewTiles, 10_000);
  let tileGeneration = 0;

  // OpenSeadragon's own R (rotate), F (flip), J and K (page) keys turn or
  // mirror the tiles only: the masks, brush, ruler and cursor readout are not
  // drawn through that view, so they would sit over the wrong tissue
  // (issue #281). Turn those keys off; the arrow, W/A/S/D, + / - and 0 keys
  // still pan, zoom and fit.
  viewer.addHandler('canvas-key', (e) => {
    const key = e.originalEvent as KeyboardEvent | undefined;
    if (!key) return;
    if (VIEWER_KEYS_OFF.has(key.keyCode)) {
      e.preventDefaultAction = true;
      return;
    }
    if (key.ctrlKey || key.metaKey || key.altKey) return;
    const k = key.key.toLowerCase();
    if (k === ORIENTATION_KEYS.turnRight || k === ORIENTATION_KEYS.turnLeft || k === ORIENTATION_KEYS.mirror) {
      e.preventDefaultAction = true;
      key.preventDefault();
      if (key.repeat) return;
      if (k === ORIENTATION_KEYS.mirror) setOrientation(mirror(orientation));
      else setOrientation(turn(orientation, k === ORIENTATION_KEYS.turnRight ? 1 : -1));
    }
  });

  const measureListeners = new Set<(m: DistanceMeasurement | null) => void>();
  const drawnListeners = new Set<() => void>();
  const brushListeners = new Set<(painted: boolean) => void>();
  const probeListeners = new Set<(p: ProbeReading | null) => void>();
  const orientationListeners = new Set<(o: Orientation) => void>();
  const regionListeners = new Set<(r: LevelRect | null) => void>();
  let viewFrame = 0;
  const emitView = () => {
    if (viewFrame || regionListeners.size === 0) return;
    viewFrame = requestAnimationFrame(() => {
      viewFrame = 0;
      if (destroyed) return;
      const r = api.getVisibleRegion();
      regionListeners.forEach((fn) => fn(r));
    });
  };
  let orientation: Orientation = UPRIGHT;

  let dragMode: DragMode = 'pan';
  /** In-progress measurement start, while the button is held. */
  let measureStart: [number, number] | null = null;
  /** Line on screen: the drag preview, then the finished measurement. */
  let measureLine: [[number, number], [number, number]] | null = null;

  const overlayCanvas = document.createElement('canvas');
  Object.assign(overlayCanvas.style, {
    position: 'absolute',
    inset: '0',
    width: '100%',
    height: '100%',
    pointerEvents: 'none',
  });
  overlayCanvas.dataset.testid = 'pathology-overlay-canvas';
  viewer.canvas.appendChild(overlayCanvas);
  // The vector layer: its own canvas above the masks, the brush and the ruler.
  const vectorCanvas = overlayCanvas.cloneNode() as HTMLCanvasElement;
  vectorCanvas.dataset.testid = 'pathology-vector-canvas';
  viewer.canvas.appendChild(vectorCanvas);
  const vectors = new Map<string, VectorLayer>();
  // Cell markers on the GPU (#369): a canvas above the vector layer that the
  // cell worker draws on (cell-client.ts), made on the animation frame after
  // the first layer of many points arrives. Null until then, and 'none'
  // where a canvas cannot be handed to a worker, or WebGL2 does not start or
  // link there: the 2D layer then draws the points.
  let cells: CellClient | null | 'none' = null;
  /** The layers whose points go to the GPU, with all their shapes, for the 2D layer should the GPU fail. */
  const cellKeys = new Map<string, { full: VectorShapes; style: VectorStyle }>();
  /** Of those, the ones not given to the GPU yet. */
  const cellsPending = new Set<string>();
  let cellAttachFrame = 0;
  /** The GPU canvas holds nothing now. */
  let cellsBlank = true;
  /** The last view sent to the worker, and the last it drew. */
  let cellsAsked = 0;
  let cellsShown = 0;
  const gpu = (): CellClient | null => (cells && cells !== 'none' ? cells : null);
  const giveToGpu = (r: CellClient, key: string) => {
    const c = cellKeys.get(key);
    if (!c?.full.cells) return;
    r.setLayer(key, c.full.cells, { color: c.style.color, marker: c.style.marker });
    const layer = vectors.get(key);
    r.setVisible(key, (layer?.visible ?? true) && (layer?.opacity ?? 1) > 0);
  };
  const attachCells = () => {
    cellAttachFrame = 0;
    if (destroyed || cellsPending.size === 0) return;
    const t0 = performance.now();
    if (cells === null) {
      cells =
        createCellClient({
          uploaded: () => repaint(),
          failed: () => cellsTo2D(),
          ready: (ms) => {
            const c = gpu();
            // How long the worker took to make its context: for the performance tests.
            if (c) c.canvas.dataset.contextMs = ms.toFixed(1);
          },
          drawn: (seq, frame) => {
            const c = gpu();
            if (!c) return;
            cellsShown = Math.max(cellsShown, seq);
            const d = c.canvas.dataset;
            d.cells = String(frame.drawn);
            d.inView = String(frame.inView);
            d.mode = frame.lod;
            d.workerMs = frame.ms.toFixed(3);
            d.draws = String(Number(d.draws ?? 0) + 1);
            showViewState();
          },
        }) ?? 'none';
      if (cells === 'none') return cellsTo2D();
      Object.assign(cells.canvas.style, { position: 'absolute', inset: '0', width: '100%', height: '100%', pointerEvents: 'none' });
      cells.canvas.dataset.testid = 'pathology-cell-canvas';
      viewer.canvas.appendChild(cells.canvas);
    }
    const r = gpu();
    if (r) for (const key of cellsPending) giveToGpu(r, key);
    cellsPending.clear();
    // Main-thread time to start the worker (once) and hand it the layers: for the performance tests.
    if (r) r.canvas.dataset.attachMs = (performance.now() - t0).toFixed(1);
  };
  /** No GPU after all: the 2D layer draws every layer's points. */
  const cellsTo2D = () => {
    const r = gpu();
    cells = 'none';
    for (const [key, { full }] of cellKeys) {
      const layer = vectors.get(key);
      if (layer) vectors.set(key, { ...layer, shapes: full, index: new ShapeIndex(full.packed, full.grid), cache: null, job: null, gpuPoints: undefined });
    }
    cellKeys.clear();
    cellsPending.clear();
    if (r) {
      r.canvas.remove();
      r.destroy();
    }
    repaint();
  };
  /**
   * Ask the worker to draw the GPU's cell markers for the view: every
   * repaint, as the main thread's part is one message whatever the cells.
   * The worker draws the latest view it has, once per frame. While the view
   * moves, its frame can come a frame after the slide's; once the view
   * rests, the viewer reads "settled" only when the worker has drawn it.
   */
  const drawCells = (v: VectorView) => {
    const r = gpu();
    if (!r) return;
    const t0 = performance.now();
    let shown = false;
    for (const key of cellKeys.keys()) if (vectors.get(key)?.visible) shown = true;
    if (!shown && cellsBlank) return;
    cellsAsked = r.draw(v.m, v.w, v.h, v.bw, v.bh);
    cellsBlank = !shown;
    const d = r.canvas.dataset;
    d.frameMs = (performance.now() - t0).toFixed(3);
    d.frames = String(Number(d.frames ?? 0) + 1);
  };
  /** The view the vector canvas was last composed for. */
  let vectorView: VectorView | null = null;
  let vectorFrame = 0;
  // OpenSeadragon's canvas takes focus (arrow keys pan, + and - zoom): name it.
  viewer.canvas.setAttribute('role', 'img');
  viewer.canvas.setAttribute('aria-label', 'Slide');

  const overlays: Record<OverlayLayer, { overlay: MaskOverlay; canvas: HTMLCanvasElement } | null> =
    { model: null, baseline: null, sam: null };
  /** Show or hide and opacity of the rasters (#287 PV2). The built-in tools' layer has its own switch in their panel. */
  const rasterLooks = defaultRasterLooks();
  const rasterAlpha = (k: RasterLayerKey): number => drawnAlpha(rasterLooks[k]);

  // Brush buffer: capped at 4096 px on the long edge and mapped onto the
  // whole slide, so painting stays memory-bounded on 100k px slides.
  const BRUSH_MAX = 4096;
  const brushScale = Math.min(1, BRUSH_MAX / Math.max(meta.width, meta.height));
  const brushW = Math.max(1, Math.round(meta.width * brushScale));
  const brushH = Math.max(1, Math.round(meta.height * brushScale));
  const brushBuffer = new Uint8Array(brushW * brushH);
  const brushUndoStack: Uint8Array[] = [];
  const BRUSH_UNDO_LIMIT = 16;
  let brushLabel = 1;
  let brushRadius = 24;
  let brushStrokeActive = false;
  /** The painted brush layer; 'empty' when nothing is painted, so a repaint
   *  (twice per animation frame) does not scan the whole buffer again. */
  let brushCanvas: HTMLCanvasElement | 'empty' | null = null;

  // OSD can flush a queued draw after destroy(); repaint must then no-op.
  let destroyed = false;

  /**
   * The one view transform: level-0 pixel → viewer-element CSS pixel, for the
   * view as drawn now. Zoom and pan come from OpenSeadragon unturned; the
   * quarter turn and the mirror are ours, composed as OpenSeadragon draws
   * them (turn about the viewport centre, then mirror the canvas about its
   * centre). Every layer draws through it, and the pointer maps back through
   * its exact inverse, so a mirrored view reads the right slide pixel.
   */
  const currentTransform = (): Affine => {
    const vp = viewer.viewport;
    const at = (x: number, y: number) =>
      vp.pixelFromPointNoRotate(vp.imageToViewportCoordinates(new OpenSeadragon.Point(x, y)), true);
    const origin = at(0, 0);
    const span = Math.max(1, meta.width);
    const scale = (at(span, 0).x - origin.x) / span;
    const pivot = vp.pixelFromPointNoRotate(vp.getCenter(true), true);
    return viewTransform(
      {
        scale,
        originX: origin.x,
        originY: origin.y,
        pivotX: pivot.x,
        pivotY: pivot.y,
        mirrorX: vp.getContainerSize().x / 2,
      },
      orientation
    );
  };
  /**
   * Viewer-element pixel → level-0 pixel, in the view as it is about to be
   * drawn. OpenSeadragon applies a new container size (Details opened, a
   * window resize) on its next animation frame, keeping the view's centre and
   * scale; a pointer event that arrives before that frame was converted with
   * the old size, so the readout was off by half the change. The pending
   * resize is accounted for here, as the shift OpenSeadragon will make.
   */
  const toImage = (p: OpenSeadragon.Point): [number, number] => {
    const pending = pendingResizeShift();
    return applyAffine(invertAffine(currentTransform()), p.x - pending.x, p.y - pending.y);
  };
  /** Half the change between the container's size now and the size the
   *  viewport still has: what OpenSeadragon's next resize moves the view by. */
  const pendingResizeShift = (): { x: number; y: number } => {
    const el = viewer.container;
    const w = el.clientWidth;
    const h = el.clientHeight;
    const auto = (viewer as unknown as { autoResize?: boolean }).autoResize !== false;
    if (!auto || w <= 0 || h <= 0) return { x: 0, y: 0 };
    const size = viewer.viewport.getContainerSize();
    return { x: (w - size.x) / 2, y: (h - size.y) / 2 };
  };
  const toElement = (x: number, y: number): { x: number; y: number } => {
    const [ex, ey] = applyAffine(currentTransform(), x, y);
    return { x: ex, y: ey };
  };

  /** Every corner of the slide is inside the viewer (to within a pixel), in the view now. */
  const wholeSlideInView = (): boolean => {
    const m = currentTransform();
    const size = viewer.viewport.getContainerSize();
    return (
      [
        [0, 0],
        [meta.width, 0],
        [0, meta.height],
        [meta.width, meta.height],
      ] as const
    ).every(([x, y]) => {
      const [sx, sy] = applyAffine(m, x, y);
      return sx >= -1 && sy >= -1 && sx <= size.x + 1 && sy <= size.y + 1;
    });
  };

  function setOrientation(o: Orientation): void {
    // A turn swaps the slide's width and height on screen. If all of the
    // slide was in view, fit it again when it no longer fits (UI test round 2,
    // finding 8). Zoomed in, the view keeps its centre and zoom: OpenSeadragon
    // turns about the viewport's centre. A mirror changes neither.
    const wasWhole = o.rotation !== orientation.rotation && wholeSlideInView();
    orientation = o;
    // OpenSeadragon draws the tiles; it turns first, then mirrors.
    viewer.viewport.setFlip(o.mirrored);
    viewer.viewport.setRotation(osdRotation(o), true);
    if (wasWhole && !wholeSlideInView()) viewer.viewport.goHome(true);
    viewer.forceRedraw();
    repaint();
    orientationListeners.forEach((fn) => fn(o));
  }

  // The slide canvas's CSS size, kept by a ResizeObserver: reading it in
  // every frame forced a style and layout pass in the middle of OSD's frame.
  let cssSize: { w: number; h: number } | null = null;
  const measure = () => {
    const rect = viewer.canvas.getBoundingClientRect();
    cssSize = { w: Math.max(1, Math.floor(rect.width)), h: Math.max(1, Math.floor(rect.height)) };
  };
  /** Nothing is drawn on the overlay now: it need not be cleared again. */
  let overlayBlank = false;
  const repaint = () => {
    if (destroyed) return;
    if (!cssSize) measure();
    const { w, h } = cssSize!;
    // Back the overlay with device pixels so masks and lines stay sharp on
    // HiDPI screens; drawing below is in CSS pixels.
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    const bw = Math.round(w * dpr);
    const bh = Math.round(h * dpr);
    // The vector layers have their own canvas (V2, #314): composed whatever
    // the overlay below holds.
    const m = currentTransform();
    vectorView = { m, w, h, bw, bh };
    composeVectors();
    drawCells(vectorView);
    drawnListeners.forEach((fn) => fn());
    const resized = overlayCanvas.width !== bw || overlayCanvas.height !== bh;
    if (resized) {
      overlayCanvas.width = bw;
      overlayCanvas.height = bh;
    }
    // An empty overlay that is already clear is left alone: a canvas touched
    // in a frame is copied to the compositor in that frame (#285).
    const empty =
      !(overlays.model && rasterAlpha('model') > 0) &&
      !overlays.baseline &&
      !(overlays.sam && rasterAlpha('sam') > 0) &&
      !measureLine &&
      (rasterAlpha('brush') === 0 || brushIsEmpty());
    if (empty && overlayBlank && !resized) return;
    overlayBlank = empty;
    const ctx = overlayCanvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, bw, bh);
    if (empty) return;
    const sx = bw / w;
    const sy = bh / h;
    ctx.setTransform(sx, 0, 0, sy, 0, 0);
    // Rasters are drawn in level-0 pixels through the view transform (one
    // setTransform per layer); vectors are mapped point by point through
    // the same transform and stroked in screen pixels, so lines and labels
    // keep their size and read upright.
    const toDevice = (): void =>
      ctx.setTransform(sx * m.a, sy * m.b, sx * m.c, sy * m.d, sx * m.e, sy * m.f);
    for (const layer of ['model', 'baseline', 'sam'] as const) {
      const entry = overlays[layer];
      const alpha = entry ? entry.overlay.opacity * (layer === 'baseline' ? 1 : rasterAlpha(layer)) : 0;
      if (entry && alpha > 0) drawImageOverSlide(ctx, toDevice, entry.canvas, entry.overlay.level0, alpha);
    }
    if (rasterAlpha('brush') > 0) drawBrush(ctx, toDevice);
    ctx.setTransform(sx, 0, 0, sy, 0, 0);
    if (measureLine) drawMeasurement(ctx, measureLine[0], measureLine[1]);
  };

  /**
   * The vector layers. Each layer keeps a bitmap of its shapes as drawn for
   * one view transform. Composing the canvas is then one blit per layer,
   * through the change from that transform to the view's (a turn, mirror,
   * pan or zoom is a similarity, so the blit stays registered); a repaint
   * never draws shapes. When the view has changed, the layer is drawn again
   * for the new view by a {@link ShapeDraw} job on animation frames, at most
   * VECTOR_BUDGET_MS a frame for all layers together, and its bitmap is
   * swapped in when the job ends. No main-thread task draws a whole layer.
   */
  /** The vector canvas holds nothing now: it need not be cleared again. */
  let vectorBlank = false;
  const composeVectors = () => {
    const v = vectorView;
    if (!v || destroyed) return;
    const resized = vectorCanvas.width !== v.bw || vectorCanvas.height !== v.bh;
    if (resized) {
      vectorCanvas.width = v.bw;
      vectorCanvas.height = v.bh;
    }
    // No shapes to show and the canvas already clear: leave it untouched, as
    // the empty overlay is (#285); a canvas touched in a frame is copied to
    // the compositor in that frame.
    let shown = false;
    for (const layer of vectors.values()) if (layer.visible && layer.shapes.packed.count > 0) shown = true;
    if (!shown && vectorBlank && !resized) return showViewState();
    vectorBlank = !shown;
    const ctx = vectorContext(vectorCanvas);
    if (!ctx) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, v.bw, v.bh);
    if (!shown) return showViewState();
    let stale = false;
    for (const layer of vectors.values()) {
      if (!layer.visible || layer.shapes.packed.count === 0) continue;
      const c = layer.cache;
      ctx.globalAlpha = layer.opacity;
      if (c && sameView(c.view, v)) {
        // The view it was drawn for: a plain copy, pixel for pixel.
        ctx.drawImage(c.canvas, 0, 0);
      } else if (c) {
        // Level-0 → cache CSS px is c.view.m; to the view now: m ∘ c.view.m⁻¹.
        const d = composeAffine(v.m, invertAffine(c.view.m));
        const sx = v.bw / v.w;
        const sy = v.bh / v.h;
        ctx.setTransform(sx * d.a, sy * d.b, sx * d.c, sy * d.d, sx * d.e, sy * d.f);
        ctx.drawImage(c.canvas, 0, 0, c.view.w, c.view.h);
        ctx.setTransform(1, 0, 0, 1, 0, 0);
      }
      if (!c || !sameView(c.view, v)) stale = true;
    }
    ctx.globalAlpha = 1;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (stale && !vectorFrame) vectorFrame = requestAnimationFrame(drawVectorJobs);
    showViewState();
  };

  /**
   * Whether the view on screen is final, as `data-view` on the viewer element:
   * "moving" while OpenSeadragon animates a zoom or pan, "drawing" while the
   * vector layers are still being drawn for the view now, "settled" when the
   * tiles' view has come to rest and every shown layer is drawn for exactly
   * that view. Pixels that have not changed for a while do not say this: when
   * frames come late (a busy runner), a frame from the middle of a zoom can
   * stay on screen while the zoom itself goes on.
   */
  let viewMoving = false;
  /** The viewport has not reached the zoom and centre it is going to: a zoom or pan was asked for and is under way. */
  const viewHeading = (): boolean => {
    const vp = viewer.viewport;
    if (!vp) return false;
    const z = vp.getZoom(true);
    const zt = vp.getZoom(false);
    const c = vp.getCenter(true);
    const ct = vp.getCenter(false);
    const eps = 1e-9 * Math.max(1, Math.abs(zt));
    return Math.abs(z - zt) > eps || Math.abs(c.x - ct.x) > 1e-9 || Math.abs(c.y - ct.y) > 1e-9;
  };
  function showViewState(): void {
    const v = vectorView;
    let drawing = vectorFrame !== 0 || cellsPending.size > 0 || (gpu() !== null && (gpu()!.uploading() || cellsShown < cellsAsked));
    for (const layer of vectors.values()) {
      if (!layer.visible || layer.shapes.packed.count === 0) continue;
      if (layer.job || !layer.cache || !v || !sameView(layer.cache.view, v)) drawing = true;
    }
    const state = viewMoving || viewHeading() ? 'moving' : drawing ? 'drawing' : 'settled';
    if (opts.element.dataset.view !== state) opts.element.dataset.view = state;
  }
  viewer.addHandler('animation-start', () => {
    viewMoving = true;
    showViewState();
  });
  // Raised at once when a zoom or pan is asked for, before its first frame.
  viewer.addHandler('zoom', () => showViewState());
  viewer.addHandler('pan', () => showViewState());
  viewer.addHandler('animation-finish', () => {
    viewMoving = false;
    // Paint the view it came to rest at, whatever the frame's earlier events did.
    repaint();
    showViewState();
  });

  /** One frame's share of drawing: start or carry on each stale layer's job, within the budget. */
  const drawVectorJobs = () => {
    vectorFrame = 0;
    const v = vectorView;
    if (!v || destroyed) return;
    const deadline = performance.now() + VECTOR_BUDGET_MS;
    const more = () => performance.now() < deadline;
    let swapped = false;
    let pending = false;
    for (const layer of vectors.values()) {
      if (!layer.visible || layer.shapes.packed.count === 0) continue;
      if (!layer.job) {
        if (layer.cache && sameView(layer.cache.view, v)) continue;
        if (!more()) {
          pending = true;
          continue;
        }
        layer.job = startJob(layer, v);
      }
      const job = layer.job;
      if (more() && drawJobStep(layer, job, more)) {
        // The old bitmap's canvas is reused for the next job.
        const old = layer.cache?.canvas;
        layer.cache = { canvas: job.canvas, view: job.view };
        layer.spare = old ?? null;
        layer.job = null;
        swapped = true;
        if (!sameView(job.view, v)) pending = true;
      } else {
        pending = true;
      }
    }
    if (swapped) composeVectors();
    if (pending && !vectorFrame) vectorFrame = requestAnimationFrame(drawVectorJobs);
    showViewState();
  };

  function startJob(layer: VectorLayer, v: VectorView): VectorJob {
    const canvas = layer.spare ?? document.createElement('canvas');
    layer.spare = null;
    if (canvas.width !== v.bw || canvas.height !== v.bh) {
      canvas.width = v.bw;
      canvas.height = v.bh;
    } else {
      // Same size: clear it, rather than give it a new backing store for every job.
      const c = vectorContext(canvas);
      c?.setTransform(1, 0, 0, 1, 0, 0);
      c?.clearRect(0, 0, v.bw, v.bh);
    }
    const gpuInView = layer.gpuPoints ? pointsInView(layer.gpuPoints, viewRect(v.m, v.w, v.h, 0)) : 0;
    const draw = new ShapeDraw(layer.shapes.packed, layer.index, v.m, { width: v.w, height: v.h }, layer.style.marker, gpuInView);
    return { canvas, view: v, draw };
  }

  /**
   * Draw the next part of a job into its canvas; true when it is complete.
   * One batch of shapes at a time, each stroked before the budget is checked
   * again, so the raster work counts against the budget as well as the
   * JavaScript that builds the paths.
   */
  function drawJobStep(layer: VectorLayer, job: VectorJob, more: () => boolean): boolean {
    const ctx = vectorContext(job.canvas);
    if (!ctx) return true;
    const { color, lineDash, lineWidth } = layer.style;
    const dash = lineDash ? lineDash.split(',').map(Number) : [];
    ctx.setTransform(job.view.bw / job.view.w, 0, 0, job.view.bh / job.view.h, 0, 0);
    ctx.lineJoin = 'round';
    let done = false;
    do {
      const stroke = new Path2D();
      const fill = new Path2D();
      const marker = new Path2D();
      // One batch: the step stops at its first check.
      done = job.draw.step({ stroke, fill, marker }, () => false);
      ctx.setLineDash([]);
      if (layer.style.double) {
        // Two lines of lineWidth with a gap of lineWidth between them: a line
        // 3 × lineWidth wide with its middle cut out of this layer's own
        // bitmap, so the tissue shows through the gap. A dark edge runs
        // along the outside of the pair.
        ctx.lineWidth = 3 * lineWidth + 2;
        ctx.strokeStyle = 'rgba(0, 0, 0, 0.6)';
        ctx.stroke(stroke);
        ctx.lineWidth = 3 * lineWidth;
        ctx.strokeStyle = color;
        ctx.stroke(stroke);
        ctx.globalCompositeOperation = 'destination-out';
        ctx.lineWidth = lineWidth;
        ctx.strokeStyle = '#000';
        ctx.stroke(stroke);
        ctx.globalCompositeOperation = 'source-over';
        ctx.strokeStyle = 'rgba(0, 0, 0, 0.6)';
        ctx.lineWidth = lineWidth + 2;
        ctx.stroke(marker);
        ctx.lineWidth = lineWidth;
        ctx.strokeStyle = color;
        ctx.stroke(marker);
      } else {
        ctx.lineWidth = lineWidth + 2;
        ctx.strokeStyle = 'rgba(0, 0, 0, 0.6)';
        ctx.stroke(stroke);
        ctx.stroke(marker);
        ctx.setLineDash(dash);
        ctx.lineWidth = lineWidth;
        ctx.strokeStyle = color;
        ctx.stroke(stroke);
        ctx.setLineDash([]);
        ctx.stroke(marker);
      }
      ctx.globalAlpha = job.draw.mode === 'density' ? 0.55 : 1;
      ctx.fillStyle = color;
      ctx.fill(fill);
      ctx.globalAlpha = 1;
      // The canvas records drawing and rasters it later, when its pixels are
      // next needed. Read one pixel so this batch is rastered now, inside the
      // budget, and never piles up for a later task to pay.
      ctx.getImageData(0, 0, 1, 1);
    } while (!done && more());
    return done;
  }


  // OSD raises both events in the same frame while it animates: paint once.
  let viewPainted = false;
  const repaintView = () => {
    if (viewPainted) return;
    viewPainted = true;
    requestAnimationFrame(() => {
      viewPainted = false;
    });
    repaint();
  };
  const sizeWatch = new ResizeObserver(() => {
    measure();
    repaint();
  });
  sizeWatch.observe(viewer.canvas);
  viewer.addHandler('animation', repaintView);
  viewer.addHandler('update-viewport', emitView);
  viewer.addHandler('resize', emitView);
  // The view moved (a compare pane follows it, #287 PV6).
  const viewListeners = new Set<() => void>();
  const viewChanged = () => viewListeners.forEach((fn) => fn());
  viewer.addHandler('viewport-change', viewChanged);
  viewer.addHandler('update-viewport', repaintView);
  viewer.addHandler('open', repaint);
  // A view asked for before the slide opened (a compare pane, #287 PV6).
  let pendingView: SlideViewState | null = null;
  viewer.addHandler('open', () => {
    const v = pendingView;
    pendingView = null;
    if (v) api.setView(v);
  });
  viewer.addHandler('rotate', repaint);
  viewer.addHandler('flip', repaint);
  const onWindowResize = () => {
    measure();
    repaint();
  };
  window.addEventListener('resize', onWindowResize);

  // The app keeps Pathology mounted under a `hidden` wrapper while another
  // view is on screen. A hidden container measures 0×0, which OSD's
  // auto-resize reads as 1×1: it would shrink the canvas and the viewport
  // to one pixel, and grow them back only on an animation frame after the
  // view is shown again, so the user would first see a blank frame. Pause
  // auto-resize while the container has no size. Resize observations are
  // delivered before the next animation frame, so OSD never resizes to the
  // hidden size; when the view comes back at the size it left with, the
  // canvas and the view are as they were on the first paint.
  // `autoResize` is an OSD option copied onto the viewer and read on every
  // frame; the type definitions only list it among the options.
  const resizing = viewer as unknown as { autoResize: boolean };
  const hiddenWatch = new ResizeObserver((entries) => {
    const box = entries[entries.length - 1]?.contentRect;
    if (!box) return;
    const visible = box.width > 0 && box.height > 0;
    if (visible === resizing.autoResize) return;
    resizing.autoResize = visible;
    // The window may have been resized while hidden: OSD's own observer
    // has flagged the change, and resizes on its next frame.
    if (visible) viewer.forceResize();
  });
  hiddenWatch.observe(viewer.container);

  const measurementFor = (a: [number, number], b: [number, number]): DistanceMeasurement => {
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    return {
      pixels: Math.hypot(dx, dy),
      microns:
        meta.mppX !== null && meta.mppY !== null
          ? Math.hypot(dx * meta.mppX, dy * meta.mppY)
          : null,
      start: a,
      end: b,
    };
  };

  const emitProbe = (px: [number, number] | null) => {
    const mpp: [number, number] | null =
      meta.mppX !== null && meta.mppY !== null ? [meta.mppX, meta.mppY] : null;
    probeListeners.forEach((fn) => fn(px ? { px, mpp } : null));
  };

  const tracker = new OpenSeadragon.MouseTracker({
    element: viewer.element,
    moveHandler: (event) => {
      const pos = (event as { position?: OpenSeadragon.Point }).position;
      if (!pos) return;
      const px = toImage(pos);
      emitProbe(px);
      if (dragMode === 'distance' && measureStart) {
        measureLine = [measureStart, px];
        repaint();
      }
      if ((dragMode === 'brush' || dragMode === 'eraser') && brushStrokeActive) {
        paintBrushAt(px[0], px[1], dragMode === 'eraser' ? 0 : brushLabel);
        repaint();
      }
    },
    pressHandler: (event) => {
      const pos = (event as { position?: OpenSeadragon.Point }).position;
      if (!pos) return;
      const px = toImage(pos);
      if (dragMode === 'distance') {
        measureStart = px;
        measureLine = [px, px];
        repaint();
      } else if (dragMode === 'brush' || dragMode === 'eraser') {
        pushBrushUndo();
        brushStrokeActive = true;
        paintBrushAt(px[0], px[1], dragMode === 'eraser' ? 0 : brushLabel);
        repaint();
      }
    },
    releaseHandler: (event) => {
      if (brushStrokeActive) {
        brushStrokeActive = false;
        emitBrush();
      }
      if (dragMode !== 'distance' || !measureStart) return;
      const pos = (event as { position?: OpenSeadragon.Point }).position;
      const end = pos ? toImage(pos) : (measureLine?.[1] ?? measureStart);
      const m = measurementFor(measureStart, end);
      measureStart = null;
      // Keep the finished line on screen until the next measurement.
      measureLine = [m.start, m.end];
      measureListeners.forEach((fn) => fn(m));
      repaint();
    },
    leaveHandler: () => emitProbe(null),
  });
  tracker.setTracking(true);

  // The browser context menu would interrupt every drag tool.
  const suppressContextMenu = (e: MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
  };
  viewer.element.addEventListener('contextmenu', suppressContextMenu);

  const clearMeasurement = () => {
    measureStart = null;
    measureLine = null;
    measureListeners.forEach((fn) => fn(null));
  };

  const api: OsdViewer = {
    meta,
    ...(loader.display ? { display: loader.display } : {}),
    ...(loader.associated ? { associated: loader.associated } : {}),
    onVisibleRegion(fn) {
      regionListeners.add(fn);
      emitView();
      return () => regionListeners.delete(fn);
    },
    panTo(x, y) {
      viewer.viewport.panTo(viewer.viewport.imageToViewportCoordinates(x, y), false);
    },
    ...(loader.stack ? { stack: loader.stack } : {}),
    setDragMode(mode) {
      dragMode = mode;
      // Tool modes own the mouse; OSD keeps drag-to-pan and wheel zoom
      // only in pan mode.
      viewer.setMouseNavEnabled(mode === 'pan');
      brushStrokeActive = false;
      // The finished measurement stays on screen across tool changes.
      measureStart = null;
    },
    onMeasure(fn) {
      measureListeners.add(fn);
      return () => measureListeners.delete(fn);
    },
    onProbe(fn) {
      probeListeners.add(fn);
      return () => probeListeners.delete(fn);
    },
    onBrushChange(fn) {
      brushListeners.add(fn);
      return () => brushListeners.delete(fn);
    },
    setCalibration(mppX, mppY) {
      meta.mppX = mppX;
      meta.mppY = mppY;
      if (measureLine && !measureStart) {
        const m = measurementFor(measureLine[0], measureLine[1]);
        measureListeners.forEach((fn) => fn(m));
      }
      repaint();
    },
    fit() {
      viewer.viewport.goHome(true);
    },
    zoomBy(factor) {
      viewer.viewport.zoomBy(factor);
      viewer.viewport.applyConstraints();
    },
    oneToOne() {
      viewer.viewport.zoomTo(viewer.viewport.imageToViewportZoom(1), undefined, true);
    },
    reset() {
      if (orientation.rotation !== 0 || orientation.mirrored) setOrientation(UPRIGHT);
      viewer.viewport.goHome(false);
      clearMeasurement();
      repaint();
    },
    turn(step) {
      setOrientation(turn(orientation, step));
    },
    mirror() {
      setOrientation(mirror(orientation));
    },
    orientation() {
      return orientation;
    },
    onOrientation(fn) {
      orientationListeners.add(fn);
      return () => orientationListeners.delete(fn);
    },
    viewTransform() {
      return currentTransform();
    },
    async screenshot(caption, keys = []) {
      const drawer = (viewer as unknown as { drawer?: { canvas?: HTMLCanvasElement } }).drawer;
      const tileCanvas = drawer?.canvas;
      if (!tileCanvas) return null;
      const out = document.createElement('canvas');
      const scale = Math.max(1, tileCanvas.width / Math.max(1, viewer.canvas.clientWidth || tileCanvas.width));
      // The bar at most 200 CSS px, measured on the view drawn now.
      const bar = chooseScaleBar(api.screenUmPerPx(), 200);
      const band = { bar, keys, caption: caption ?? null };
      out.width = tileCanvas.width;
      out.height = tileCanvas.height + bandHeight(band, scale);
      const ctx = out.getContext('2d');
      if (!ctx) return null;
      ctx.drawImage(tileCanvas, 0, 0);
      ctx.drawImage(overlayCanvas, 0, 0, tileCanvas.width, tileCanvas.height);
      ctx.drawImage(vectorCanvas, 0, 0, tileCanvas.width, tileCanvas.height);
      const gl = gpu();
      if (gl) ctx.drawImage(gl.canvas, 0, 0, tileCanvas.width, tileCanvas.height);
      drawBand(ctx, { ...band, top: tileCanvas.height, width: out.width, scale });
      return new Promise<Blob | null>((res) => out.toBlob((b) => res(b), 'image/png'));
    },
    screenUmPerPx() {
      return screenUmPerPx(currentTransform(), meta.mppX, meta.mppY);
    },
    zoomToUmPerPx(um) {
      const now = api.screenUmPerPx();
      if (!now || !(um > 0)) return;
      viewer.viewport.zoomTo(viewer.viewport.getZoom(true) * (now / um), undefined, false);
    },
    onViewDrawn(fn) {
      drawnListeners.add(fn);
      return () => drawnListeners.delete(fn);
    },
    setDisplay(settings) {
      const next = normaliseDisplay(settings);
      if (
        next.colourProfile === display.colourProfile &&
        next.brightness === display.brightness &&
        next.contrast === display.contrast &&
        next.gamma === display.gamma &&
        next.stainNorm === display.stainNorm
      ) {
        return;
      }
      display = next;
      // A slider sends many values while it moves: re-read once it rests.
      if (displayTimer) clearTimeout(displayTimer);
      displayTimer = setTimeout(() => {
        displayTimer = null;
        if (!destroyed) api.refreshTiles();
      }, 120);
    },
    probeAt(canvasX, canvasY) {
      if (canvasX === null || canvasY === undefined) {
        emitProbe(null);
        return;
      }
      emitProbe(toImage(new OpenSeadragon.Point(canvasX, canvasY)));
    },
    refreshTiles() {
      // New tile URLs, so OSD's tile cache cannot serve the old pixels. The
      // new tiles are drawn over the old ones, which are removed once the
      // new view is complete, so the slide does not blank while they load.
      tileGeneration++;
      tileQueue.clear();
      const generation = tileGeneration;
      viewer.addTiledImage({
        tileSource: buildTileSource(meta, generation, tileQueue),
        index: viewer.world.getItemCount(),
        success: (e: { item: OpenSeadragon.TiledImage }) => {
          const item = e.item;
          const dropOld = () => {
            if (destroyed || generation !== tileGeneration) return;
            for (let i = viewer.world.getItemCount() - 1; i >= 0; i--) {
              const other = viewer.world.getItemAt(i);
              if (other !== item) viewer.world.removeItem(other);
            }
          };
          if (item.getFullyLoaded()) dropOld();
          else {
            const onLoaded = (ev: { fullyLoaded: boolean }) => {
              if (!ev.fullyLoaded) return;
              item.removeHandler('fully-loaded-change', onLoaded as never);
              dropOld();
            };
            item.addHandler('fully-loaded-change', onLoaded as never);
          }
        },
      } as unknown as Parameters<OpenSeadragon.Viewer['addTiledImage']>[0]);
    },
    setOverlay(layer, overlay) {
      overlays[layer] = overlay ? { overlay, canvas: rgbaToCanvas(overlay) } : null;
      repaint();
    },
    setShapes(key, shapes, style) {
      if (cellKeys.delete(key)) gpu()?.setLayer(key, null);
      cellsPending.delete(key);
      if (!shapes) {
        vectors.delete(key);
      } else {
        const prev = vectors.get(key);
        const s = style ?? prev?.style;
        if (!s) throw new Error('A new vector layer needs a style.');
        const visible = prev?.visible ?? true;
        // Many points, and WebGL2 not known to be missing: the GPU draws the
        // points, the 2D layer the rest. The GPU gets them on the next frame.
        const toGpu = !!shapes.cells && cells !== 'none';
        const flat = toGpu && shapes.cells ? { packed: shapes.cells.rest.packed, grid: shapes.cells.rest.grid } : shapes;
        if (toGpu) {
          cellKeys.set(key, { full: shapes, style: s });
          cellsPending.add(key);
          if (!cellAttachFrame) cellAttachFrame = requestAnimationFrame(attachCells);
        }
        // New shapes: no bitmap yet; it is drawn in steps from the next frame.
        vectors.set(key, {
          shapes: flat,
          index: new ShapeIndex(flat.packed, flat.grid),
          style: s,
          visible,
          opacity: prev?.opacity ?? 1,
          cache: null,
          job: null,
          spare: null,
          ...(toGpu && shapes.cells ? { gpuPoints: bucketCounts(shapes.cells.points) } : {}),
        });
      }
      repaint();
    },
    setShapesVisible(key, visible) {
      api.setLayerLook(key, { visible });
    },
    setLayerLook(key, look) {
      if (key === 'model' || key === 'sam' || key === 'brush') {
        const now = rasterLooks[key];
        rasterLooks[key] = {
          visible: look.visible ?? now.visible,
          opacity: look.opacity === undefined ? now.opacity : clampOpacity(look.opacity),
        };
        repaint();
        return;
      }
      const layer = vectors.get(key);
      if (!layer) return;
      const visible = look.visible ?? layer.visible;
      const opacity = look.opacity === undefined ? layer.opacity : clampOpacity(look.opacity);
      if (visible === layer.visible && opacity === layer.opacity) return;
      layer.visible = visible;
      layer.opacity = opacity;
      const r = gpu();
      if (cellKeys.has(key) && r) {
        // The GPU draws its points at their own alpha: shown or not, with 0 % as hidden.
        r.setVisible(key, visible && opacity > 0);
        if (vectorView) drawCells(vectorView);
      }
      // A blit of the layer's bitmap, or a job started if the view moved while it was hidden.
      composeVectors();
    },
    goToRegion(rect, padding = 0.25) {
      // At least 64 level-0 px across, so a point does not zoom in without end.
      const r = paddedRegion(rect, padding, 64);
      viewer.viewport.fitBounds(viewer.viewport.imageToViewportRectangle(r.x, r.y, r.width, r.height), false);
    },
    setBrushLabel(label) {
      brushLabel = Math.max(1, Math.min(BRUSH_PALETTE.length, Math.round(label)));
    },
    setBrushRadius(radius) {
      brushRadius = Math.max(1, Math.round(radius));
    },
    undoBrush() {
      const prev = brushUndoStack.pop();
      if (!prev) return;
      brushBuffer.set(prev);
      brushCanvas = null;
      repaint();
      emitBrush();
    },
    clearBrush() {
      pushBrushUndo();
      brushBuffer.fill(0);
      brushCanvas = null;
      repaint();
      emitBrush();
    },
    getBrushBuffer() {
      return {
        buffer: brushBuffer,
        width: brushW,
        height: brushH,
        level0: { x: 0, y: 0, width: meta.width, height: meta.height },
      };
    },
    getVisibleRegion() {
      // The viewer's four corners mapped back to level 0: right when the
      // view is turned or mirrored too.
      const size = viewer.viewport.getContainerSize();
      const inv = invertAffine(currentTransform());
      const corners = [
        applyAffine(inv, 0, 0),
        applyAffine(inv, size.x, 0),
        applyAffine(inv, 0, size.y),
        applyAffine(inv, size.x, size.y),
      ];
      let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
      for (const [cx, cy] of corners) {
        minX = Math.min(minX, cx);
        minY = Math.min(minY, cy);
        maxX = Math.max(maxX, cx);
        maxY = Math.max(maxY, cy);
      }
      const x0 = Math.max(0, Math.floor(minX));
      const y0 = Math.max(0, Math.floor(minY));
      const x1 = Math.min(meta.width, Math.ceil(maxX));
      const y1 = Math.min(meta.height, Math.ceil(maxY));
      if (x1 <= x0 || y1 <= y0) return null;
      return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
    },
    async readLevel0Region(level0X, level0Y, level0W, level0H, targetW, targetH) {
      const tile = await loader.readRegion(level0X, level0Y, level0W, level0H, targetW, targetH);
      return { rgba: tile.rgba, width: tile.width, height: tile.height };
    },
    canvasToLevel0(canvasX, canvasY) {
      const [x, y] = toImage(new OpenSeadragon.Point(canvasX, canvasY));
      if (x < 0 || y < 0 || x > meta.width || y > meta.height) return null;
      return { x: Math.round(x), y: Math.round(y) };
    },
    level0ToCanvas(slideX, slideY) {
      const p = toElement(slideX, slideY);
      return { x: p.x, y: p.y };
    },
    destroy() {
      destroyed = true;
      clearInterval(parkedTimer);
      if (displayTimer) clearTimeout(displayTimer);
      tileQueue.clear();
      if (vectorFrame) cancelAnimationFrame(vectorFrame);
      vectors.clear();
      if (cellAttachFrame) cancelAnimationFrame(cellAttachFrame);
      gpu()?.destroy();
      cellKeys.clear();
      cellsPending.clear();
      orientationListeners.clear();
      regionListeners.clear();
      if (viewFrame) cancelAnimationFrame(viewFrame);
      hiddenWatch.disconnect();
      window.removeEventListener('resize', onWindowResize);
      sizeWatch.disconnect();
      viewer.element.removeEventListener('contextmenu', suppressContextMenu);
      tracker.destroy();
      try {
        viewer.destroy();
      } catch {
        /* some OSD versions throw on double destroy */
      }
      viewListeners.clear();
      drawnListeners.clear();
      if (opts.ownsLoader !== false) loader.dispose();
    },
    getView() {
      const vp = viewer.viewport;
      const c = vp.viewportToImageCoordinates(vp.getCenter(true));
      return { cx: c.x, cy: c.y, scale: vp.viewportToImageZoom(vp.getZoom(true)) };
    },
    setView(v) {
      const vp = viewer.viewport;
      if (!(v.scale > 0) || !Number.isFinite(v.cx) || !Number.isFinite(v.cy)) return;
      // Before the slide is open the viewport has no image to place the view
      // on, and opening goes to the home view: keep it for then.
      if (viewer.world.getItemCount() === 0) {
        pendingView = v;
        return;
      }
      pendingView = null;
      vp.zoomTo(vp.imageToViewportZoom(v.scale), undefined, true);
      vp.panTo(vp.imageToViewportCoordinates(new OpenSeadragon.Point(v.cx, v.cy)), true);
    },
    onViewChange(fn) {
      viewListeners.add(fn);
      return () => viewListeners.delete(fn);
    },
    setOrientation(o) {
      if (o.rotation !== orientation.rotation || o.mirrored !== orientation.mirrored) setOrientation(o);
    },
    getShapes(key) {
      const l = vectors.get(key);
      return l ? { shapes: l.shapes, style: l.style } : null;
    },
    shapeKeys() {
      return [...vectors.keys()];
    },
    getOverlay(layer) {
      return overlays[layer]?.overlay ?? null;
    },
  };
  return api;

  // ── helpers (closure scope) ─────────────────────────────────────────

  /** A raster over a level-0 rectangle, through the view transform. */
  function drawImageOverSlide(
    ctx: CanvasRenderingContext2D,
    toDevice: () => void,
    image: HTMLCanvasElement,
    r: LevelRect,
    opacity: number
  ): void {
    if (r.width <= 0 || r.height <= 0) return;
    ctx.save();
    toDevice();
    ctx.globalAlpha = opacity;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(image, r.x, r.y, r.width, r.height);
    ctx.restore();
  }

  function paintBrushAt(slideX: number, slideY: number, label: number): void {
    const cx = slideX * brushScale;
    const cy = slideY * brushScale;
    const r = Math.max(1, brushRadius * brushScale);
    const r2 = r * r;
    const x0 = Math.max(0, Math.floor(cx - r));
    const x1 = Math.min(brushW, Math.ceil(cx + r));
    const y0 = Math.max(0, Math.floor(cy - r));
    const y1 = Math.min(brushH, Math.ceil(cy + r));
    for (let y = y0; y < y1; y++) {
      const dy = y - cy;
      for (let x = x0; x < x1; x++) {
        const dx = x - cx;
        if (dx * dx + dy * dy <= r2) brushBuffer[y * brushW + x] = label;
      }
    }
    brushCanvas = null;
  }

  function pushBrushUndo(): void {
    brushUndoStack.push(brushBuffer.slice());
    while (brushUndoStack.length > BRUSH_UNDO_LIMIT) brushUndoStack.shift();
  }

  function emitBrush(): void {
    if (brushListeners.size === 0) return;
    const painted = !brushIsEmpty();
    brushListeners.forEach((fn) => fn(painted));
  }

  function brushIsEmpty(): boolean {
    if (brushCanvas === null) {
      // Not built since the last change: build it (or find it empty) now.
      let any = false;
      for (let i = 0; i < brushBuffer.length; i++) {
        if (brushBuffer[i]) {
          any = true;
          break;
        }
      }
      if (!any) brushCanvas = 'empty';
      return !any;
    }
    return brushCanvas === 'empty';
  }

  function drawBrush(ctx: CanvasRenderingContext2D, toDevice: () => void): void {
    if (!brushCanvas) {
      const rgba = new Uint8ClampedArray(brushW * brushH * 4);
      const palette = new Map(BRUSH_PALETTE.map((c) => [c.label, parseHex(c.hex)]));
      let any = false;
      for (let i = 0; i < brushBuffer.length; i++) {
        const rgb = palette.get(brushBuffer[i] as number);
        if (!rgb) continue;
        any = true;
        rgba[i * 4] = rgb[0];
        rgba[i * 4 + 1] = rgb[1];
        rgba[i * 4 + 2] = rgb[2];
        rgba[i * 4 + 3] = 220;
      }
      brushCanvas = any ? rgbaToCanvas({ rgba, width: brushW, height: brushH }) : 'empty';
    }
    if (brushCanvas === 'empty') return;
    drawImageOverSlide(
      ctx,
      toDevice,
      brushCanvas,
      { x: 0, y: 0, width: meta.width, height: meta.height },
      rasterAlpha('brush')
    );
  }

  function drawMeasurement(
    ctx: CanvasRenderingContext2D,
    p0: [number, number],
    p1: [number, number]
  ): void {
    const a = toElement(p0[0], p0[1]);
    const b = toElement(p1[0], p1[1]);
    ctx.save();
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#fbbf24';
    ctx.fillStyle = '#fbbf24';
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
    for (const pt of [a, b]) {
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, 4, 0, Math.PI * 2);
      ctx.fill();
    }
    const label = formatLength(measurementFor(p0, p1));
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    ctx.font = '12px ui-sans-serif, system-ui';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const w = ctx.measureText(label).width + 12;
    ctx.fillStyle = 'rgba(0,0,0,0.7)';
    ctx.fillRect(mid.x - w / 2, mid.y - 10, w, 20);
    ctx.fillStyle = '#fde68a';
    ctx.fillText(label, mid.x, mid.y);
    ctx.restore();
  }
}

/** "12.3 µm", "1.25 mm", or "84 px" when uncalibrated. */
export function formatLength(m: Pick<DistanceMeasurement, 'microns' | 'pixels'>): string {
  if (m.microns === null) return `${m.pixels.toFixed(0)} px`;
  return m.microns >= 1000 ? `${(m.microns / 1000).toFixed(2)} mm` : `${m.microns.toFixed(1)} µm`;
}

function buildTileSource(
  meta: SlideMetadata,
  generation: number,
  tiles: TileQueue
): OpenSeadragon.TileSource {
  const source = new OpenSeadragon.TileSource({
    width: meta.width,
    height: meta.height,
    tileSize: TILE_SIZE,
    tileOverlap: 0,
    minLevel: 0,
    maxLevel: osdMaxLevel(meta.width, meta.height),
    // Required by OSD's contract; never fetched (downloadTileStart below).
    getTileUrl: (level: number, x: number, y: number) => `tile://${generation}/${level}/${x}/${y}`,
  } as unknown as OpenSeadragon.TileSourceOptions);

  source.downloadTileStart = (job) => {
    const m = /^tile:\/\/\d+\/(\d+)\/(\d+)\/(\d+)$/.exec(String(job.src));
    const region: TileRegion | null = m
      ? osdTileRegion(Number(m[1]), Number(m[2]), Number(m[3]), TILE_SIZE, meta.width, meta.height)
      : null;
    if (!region) {
      job.fail('Tile outside the slide', null);
      return;
    }
    tiles.start(
      {
        // OSD's "context2d" cache type is a CanvasRenderingContext2D, not a
        // canvas: its destructor clears ctx.canvas when tiles are evicted
        // or the viewer is destroyed.
        finish: (bm) => job.finish(rgbaToCanvas(bm).getContext('2d'), null, 'context2d'),
        fail: (message) => job.fail(message, null),
        // A replaced tile set or a closed viewer: stop OSD's timer so the
        // request is not reported as failed later.
        drop: () => {
          const id = (job as unknown as { jobId?: number | null }).jobId;
          if (id) window.clearTimeout(id);
        },
      },
      region
    );
  };
  // OSD only aborts on its own timeout; the tile queue cancels reads itself.
  source.downloadTileAbort = () => undefined;
  return source;
}

/** The view now and where an animation is heading, in level-0 pixels. */
function currentViews(viewer: OpenSeadragon.Viewer): SlideView[] {
  const vp = viewer.viewport;
  const dpr = Math.max(1, window.devicePixelRatio || 1);
  const views: SlideView[] = [];
  for (const current of [true, false]) {
    // Axis-aligned in the slide, whatever the view's rotation (#297).
    const r = vp.viewportToImageRectangle(vp.getBounds(current)).getBoundingBox();
    const imageZoom = vp.viewportToImageZoom(vp.getZoom(current));
    if (!(imageZoom > 0)) continue;
    views.push({ x: r.x, y: r.y, width: r.width, height: r.height, level0PerPx: 1 / (imageZoom * dpr) });
  }
  return views;
}

function rgbaToCanvas(img: {
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
}): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = img.width;
  canvas.height = img.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Could not acquire a 2D canvas context.');
  // The tile's own pixels, without a copy, unless they live in shared memory.
  const data =
    img.rgba.buffer instanceof ArrayBuffer
      ? (img.rgba as Uint8ClampedArray<ArrayBuffer>)
      : new Uint8ClampedArray(img.rgba);
  ctx.putImageData(new ImageData(data, img.width, img.height), 0, 0);
  return canvas;
}
