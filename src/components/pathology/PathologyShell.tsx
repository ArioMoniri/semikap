import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Crosshair } from 'lucide-react';
import type { CompareLayer } from './PathologyCompare';
import { CompareArea, CompareSection } from './PathologyCompareArea';
import { useCompare } from './useCompare';
import { LensFactorPicker, PathologyLens } from './PathologyLens';
import type { LensFactor } from '../../lib/pathology/lens';
import { Button } from '../ui/Button';
import { CollapsibleSection } from '../ui/Collapsible';
import { KeyValue, Section } from '../ui/Panel';
import { Segmented, Tabs, tabPanelProps } from '../ui/Tabs';
import { LeftPanel } from '../shell/LeftPanel';
import { InspectorFrame } from '../shell/Inspector';
import { panelNav, takeReopen, watchReopen } from '../../lib/ui/commands';
import type { PanelId } from '../../lib/ui/workspace';
import { useAppStore } from '../../lib/state/store';
import { PathologySlidePicker } from './PathologySlidePicker';
import { useSlideChooser } from './useSlideChooser';
import { PathologyModelSection } from '../library/PathologyModelSection';
import { PathologyEmbeddingPanel } from './PathologyEmbeddingPanel';
import { PathologyRunsPanel } from './PathologyRunsPanel';
import { useRunHistory } from '../../lib/pathology/run-history';
import { PathologyRegistrationPanel } from './PathologyRegistrationPanel';
import { useLibraryStore } from '../../lib/state/libraryStore';
import { useBenchmarkStore } from '../../lib/state/benchmarkStore';
import { noteModelUsed, rememberPathologyModel } from '../../lib/registry/library-actions';
import type { PathologyModelRecord } from '../../lib/pathology/model-record';
import { LicenceLink, PathologyExamplesPanel, type ExampleState } from './PathologyExamplesPanel';
import { ConfirmDialog } from '../ui/Dialog';
import { PathologyError } from './PathologyError';
import { slideProblem, type SlideProblem } from './slide-problem';
import { PathologyTools } from './PathologyTools';
import { PathologyInferencePanel, type PathologyInferenceHandle } from './PathologyInferencePanel';
import { PathologyBaselinePanel } from './PathologyBaselinePanel';
import { slideOpenFailed, slideOpened, slideOpening } from './run-state';
import { PATHOLOGY_WORK, bufferSignature, registerWorkProbe, type WorkPart } from '../../lib/state/unsaved-work';

/** A number for each slide, result and mask, so a new one has a new signature. */
const workIds = new WeakMap<object, number>();
let nextWorkId = 1;
function workId(o: object): number {
  let id = workIds.get(o);
  if (id === undefined) workIds.set(o, (id = nextWorkId++));
  return id;
}
import { PathologyExportPanel, type SamMaskRecord } from './PathologyExportPanel';
import { PathologyLibraryCard } from './PathologyLibraryCard';
import { PathologySamPanel, type SamMode } from './PathologySamPanel';
import { PathologySamOverlay } from './PathologySamOverlay';
import { PathologyViewer, type PathologyViewerHandle } from './PathologyViewer';
import { PathologyDetectionReview } from './PathologyDetectionReview';
import { PathologyOverlayLegend, PathologyOverlaysPanel, type RasterLayerView } from './PathologyOverlays';
import {
  BRUSH_PALETTE,
  RASTER_LAYERS,
  cleanBrushName,
  defaultBrushNames,
  defaultRasterLooks,
  drawnAlpha,
  type LayerLook,
  type RasterLayerKey,
} from '../../lib/pathology/layers';
import { PathologyAgreementLegend, PathologyAgreementPanel } from './PathologyAgreement';
import { useAgreementMap, type AgreementSource } from './useAgreementMap';
import { useSlideOverlays } from './useSlideOverlays';
import { PathologyScaleBar } from './PathologyScaleBar';
import type { FigureKey } from '../../lib/pathology/figure';
import { useReviewerMarks } from './useReviewerMarks';
import { PathologyMarkBar, PathologyMarkOverlay, PathologyMarksPanel } from './PathologyMarks';
import { DEFAULT_MARK_SETTINGS, type MarkSettings } from '../../lib/pathology/reviewer-marks';
import { saveBytes } from '../../lib/fs/filesystem';
import { exportStem } from '../../lib/pathology/export';
import { slideExportName } from '../../lib/pathology/neutral-name';
import {
  formatLength,
  type DistanceMeasurement,
  type DragMode,
  type ProbeReading,
} from '../../lib/pathology/osd-viewer';
import { labelBufferToRgba, resolveLabelColors } from '../../lib/pathology/overlay';
import { heatmapToRgba, scoreAt, scoreText } from '../../lib/pathology/heatmap';
import { HeatmapColourBar } from './HeatmapColourBar';
import { roiAround } from '../../lib/pathology/sam-roi';
import { sha256Streamed } from '../../lib/pathology/sha256';
import { UPRIGHT, type Orientation } from '../../lib/pathology/view-transform';
import { mppIgnoredText, slideMppText, type MppSource } from '../../lib/pathology/mpp-source';
import { slideRecentFile } from '../../lib/pathology/neutral-name';
import { checkAgainstProfileStudies, openedSlideText, type OpenedSlideCheck } from '../../lib/pathology/eval/slide-check';
import { revealed, useReviewSession } from '../../lib/state/review-session';
import { itemSlides, onSlide, pathologyRegion, unitFindings, withinTime } from '../../lib/study/review-open';
import { ReviewBar } from '../shell/ReviewBar';
import { slideStackNotes } from '../../lib/pathology/slide-stack';
import { DicomwebSlidePanel } from './DicomwebSlidePanel';
import { SlideOverviewPanel } from './SlideOverviewPanel';
import { stackLegend } from '../../lib/pathology/stack-view';
import { SlideStackPanel } from './SlideStackPanel';
import { buildModelRecord } from '../../lib/pathology/model-record';
import { BUNDLED_SLIDE, bundledPathologyExample, isBundledSlide } from '../../lib/fs/bundled-examples';
import { updateChecklist, withStepDone, type StepId } from '../../lib/ui/getting-started';
import { detectPathologyFormat } from '../../types';
import type { DisplayRange, PathologyRunOutput, PickedSlide, SlideMetadata, StackView } from '../../types';
import { EmptyState } from '../ui/EmptyState';
import { DisplayWindowControls } from './DisplayWindowControls';
import { SlideDisplayControls } from './SlideDisplayControls';
import { DEFAULT_DISPLAY, displayCaption, displayRecord, type SlideDisplaySettings } from '../../lib/pathology/display';
import { useNotices } from '../../lib/ui/notice-store';

export interface SlideCalibration {
  x: number;
  y: number;
  /** Where the value came from: the slide file, a sidecar, or the user. */
  source: MppSource;
}

export interface ModelResult {
  output: PathologyRunOutput;
  model: PathologyModelRecord;
}

type Step = PanelId<'pathology'>;
type SlideSource = 'local' | 'examples' | 'dicomweb';

const STEP_TABS = panelNav('pathology').map(({ id, label }) => ({ id, label }));

/** The request Home and the palette make: open the example slide and its model now. */
const EXAMPLE_REQUEST = ['pathology-example'] as const;

/**
 * Record a Get started step for the active profile. Home counts the example
 * tissue slide and a model run on it as steps 1 and 2; this is the one place
 * that says so for pathology (lib/ui/getting-started.ts reads recent files
 * for radiology only). A slide of one's own is not the example: it marks
 * neither step.
 */
function markStep(id: StepId): void {
  const profileId = useBenchmarkStore.getState().currentProfileId;
  if (profileId) updateChecklist(profileId, (s) => withStepDone(s, id));
}

interface Props {
  /** The step tab shown (Open, Run, Segment, Export). */
  step: Step;
  onStep(step: Step): void;
  /** Change the step without moving focus there (a finished run readies Export). */
  readyStep(step: Step): void;
  /** Left panel width, shared with Radiology. */
  width: number;
  onWidth(w: number): void;
  collapsed: boolean;
  /** The Details inspector (top bar toggle), shared with Radiology. */
  inspectorOpen: boolean;
}

/**
 * Review › Pathology: the same four steps as Radiology in the left panel
 * (Open, Run, Segment, Export), the OpenSeadragon viewer for non-DICOM slides
 * in the centre with its tools as a floating bar, and Details (slide and
 * model information) on the right. Tile-based ONNX inference, SAM,
 * measurement and export.
 */
export function PathologyShell({ step, onStep, readyStep, width, onWidth, collapsed, inspectorOpen }: Props) {
  const [slide, setSlide] = useState<PickedSlide | null>(null);
  const [meta, setMeta] = useState<SlideMetadata | null>(null);
  const [mpp, setMpp] = useState<SlideCalibration | null>(null);
  const [model, setModel] = useState<PathologyModelRecord | null>(null);
  const [dragMode, setDragMode] = useState<DragMode>('pan');
  const [brushLabel, setBrushLabel] = useState(1);
  const [brushRadius, setBrushRadius] = useState(24);
  /** Brush labels go by name (#287 PV2): "Label 1" … until renamed. */
  const [brushNames, setBrushNames] = useState(() => defaultBrushNames(BRUSH_PALETTE.length));
  /** Show or hide and opacity of the model result, the brush and the SAM mask (#287 PV2). */
  const [rasterLooks, setRasterLooks] = useState(defaultRasterLooks);
  const [brushPainted, setBrushPainted] = useState(false);
  const [measurement, setMeasurement] = useState<DistanceMeasurement | null>(null);
  const [probe, setProbe] = useState<ProbeReading | null>(null);
  const [orientation, setOrientation] = useState<Orientation>(UPRIGHT);
  const [result, setResult] = useState<ModelResult | null>(null);
  /** A heatmap's display threshold (#287 PV5): lower scores are hidden on screen only. */
  const [heatThreshold, setHeatThreshold] = useState(0);
  const [samMode, setSamMode] = useState<SamMode>('off');
  const [samRoiSize, setSamRoiSize] = useState(2048);
  const [samMask, setSamMask] = useState<SamMaskRecord | null>(null);
  // A SAM click outside the slide: shown for a moment with the other readouts.
  const [samMissed, setSamMissed] = useState(0);
  const [source, setSource] = useState<SlideSource>('local');
  // A slide or the example that could not be opened: said under the control used.
  const [error, setError] = useState<SlideProblem | null>(null);
  const [exampleOpening, setExampleOpening] = useState(false);
  const [slideHash, setSlideHash] = useState<Promise<string> | null>(null);
  // The opened slide against the slide lists of locked studies (#258): shown only when it is in one.
  const [lockedCheck, setLockedCheck] = useState<OpenedSlideCheck | null>(null);
  /** Display window of a slide with more than 8 bits per sample. */
  const [display, setDisplay] = useState<{ auto: DisplayRange; current: DisplayRange } | null>(
    null
  );
  /** How the slide is shown (#286): display only, reset for each slide. */
  const [slideView, setSlideView] = useState<SlideDisplaySettings>({ ...DEFAULT_DISPLAY });
  /** Counts slides opened: the overview panel starts again for each (A2). */
  const [slideSeq, setSlideSeq] = useState(0);
  /** Channels and focal plane shown (A1); the viewer's meta follows it. */
  const [stackView, setStackView] = useState<StackView | null>(null);
  const hashAbort = useRef<AbortController | null>(null);
  useEffect(() => () => hashAbort.current?.abort(), []);

  const samRoi = useAppStore((s) => s.samPathology.roi);
  const samLoaded = useAppStore((s) => s.samPathology.modelLoaded);
  const samPreview = useAppStore((s) => !!s.samPathology.preview);

  const viewerRef = useRef<PathologyViewerHandle | null>(null);
  const viewer = useCallback(() => viewerRef.current?.viewer() ?? null, []);
  // Compare layouts and the magnifier lens (#287 PV6, #368).
  const compare = useCompare(useCallback(() => viewerRef.current?.loader() ?? null, []));
  const closeCompare = compare.closeAll;
  const [lens, setLens] = useState(false);
  const [lensFactor, setLensFactor] = useState<LensFactor>(2);
  const [firstPane, setFirstPane] = useState<HTMLDivElement | null>(null);
  const inferenceRef = useRef<PathologyInferenceHandle | null>(null);
  // Read-only reference and product outlines (#258 V2); never unsaved work.
  const overlays = useSlideOverlays(viewer, slide, meta, mpp);
  // The agreement map of the review item open on this slide (#287 PV7).
  const [agreementSource, setAgreementSource] = useState<AgreementSource | null>(null);
  const agreement = useAgreementMap(
    viewer,
    agreementSource,
    slide && meta ? { width: meta.width, height: meta.height, mppX: mpp?.x ?? null, mppY: mpp?.y ?? null, mppSource: mpp?.source ?? 'manual', format: slide.format } : null,
    overlays
  );
  // The reviewer's marks (#287 PV3), on the Reviewer layer with the brush.
  const marks = useReviewerMarks(viewer, slide, meta, mpp, rasterLooks.brush);
  const [markSettings, setMarkSettings] = useState<MarkSettings>(DEFAULT_MARK_SETTINGS);
  // Review-queue items of a locked study open here (#258 Q2): on the slide shown when it is the item's
  // slide (its SHA-256 in the locked slide list), at the item's region, with its findings as the layers.
  const reviewState = useRef({ slide, meta, mpp, slideHash, overlays, viewer });
  reviewState.current = { slide, meta, mpp, slideHash, overlays, viewer };
  useEffect(() => {
    const openItem = (req: { index: number; seq: number }) => {
      const t0 = performance.now();
      const st = useReviewSession.getState();
      const report = (ok: boolean, text: string) => {
        if (useReviewSession.getState().openRequest?.seq !== req.seq) return;
        useReviewSession.getState().report({ seq: req.seq, index: req.index, ok, text, ms: performance.now() - t0 });
      };
      void withinTime(
        (async () => {
        const r = reviewState.current;
        const item = st.queue!.items[req.index];
        if (!item) return;
        const v = r.viewer();
        if (!r.slide || !r.meta || !r.slideHash || !v) return report(false, 'Open this item’s slide in Pathology first (Open, then Local), then open the item again.');
        const sha = (await r.slideHash).toLowerCase();
        const mine = itemSlides(item);
        const key = st.slides.find((x) => x.sha256 === sha && mine.includes(x.slideKey))?.slideKey;
        if (!key) {
          const which = mine.length === 1 ? `slide ${mine[0]}` : `one of its ${mine.length} slides`;
          return report(false, `The slide shown is not this item’s slide (its SHA-256 differs from the locked slide list). Open ${which} in Pathology.`);
        }
        const unit = st.units.get(key);
        const shown = revealed(st.blind, st.done.get(item.id));
        const size = { width: r.meta.width, height: r.meta.height };
        const at = unit ? pathologyRegion(item, unit, st.findingKeys, key, size, r.mpp) : { region: { x: 0, y: 0, ...size }, whole: true };
        const f = unit ? unitFindings(unit, st.findingKeys) : { reference: [], products: [] };
        const open = 'open-review-slide';
        const ref = onSlide(f.reference, key, open);
        const prods = f.products.map((p) => onSlide(p, key, open));
        // The study's findings for this slide replace the layers; a slide without any keeps the layers opened by hand.
        if (ref.length + prods.flat().length > 0) await r.overlays.showFindings(shown ? ref : [], shown ? prods : prods.map(() => []), open);
        setAgreementSource(unit && st.plan ? { plan: st.plan, unit, slideKey: key, findingKeys: st.findingKeys, shown } : null);
        v.goToRegion(at.region, 0);
        const g = at.region;
        const where = at.whole ? 'Whole slide: the study has no region for this item.' : `Region at ${Math.round(g.x)}, ${Math.round(g.y)} px, ${Math.round(g.width)} × ${Math.round(g.height)} px (level 0).`;
        report(true, shown || at.whole ? where : `${where} Its marks are shown after the first look.`);
        })(),
      ).catch((e: unknown) => report(false, (e as Error).message));
    };
    // A request made before this workspace was first shown.
    const now = useReviewSession.getState();
    if (now.openRequest && now.queue?.domain === 'pathology' && now.opened?.seq !== now.openRequest.seq) openItem(now.openRequest);
    return useReviewSession.subscribe((st, prev) => {
      if (!st.openRequest || st.openRequest === prev.openRequest || st.queue?.domain !== 'pathology') return;
      openItem(st.openRequest);
    });
  }, []);
  /** Set by a finished run: Export gets focus if the run's button is gone (see the effect below). */
  const resultFocus = useRef(false);
  const panelRef = useRef<HTMLDivElement | null>(null);

  /** Open a slide; false when it could not be opened (the reason is shown). */
  const handleSlide = useCallback(
    async (s: PickedSlide): Promise<boolean> => {
      setError(null);
      const handle = viewerRef.current;
      // A second pane on this slide shares its tile loader: close it before the slide goes (#287 PV6).
      flushSync(() => closeCompare());
      if (!handle) return false;
      // While the next slide loads, a run on the open slide goes on; it stops once the next one is open (#178).
      slideOpening(s);
      let v;
      try {
        v = await handle.loadSlide(s);
      } catch (e) {
        slideOpenFailed(s);
        setError(slideProblem(s.name, (e as Error).message));
        return false;
      }
      slideOpened(s);
      setSlide(s);
      setAgreementSource(null);
      setMeta({ ...v.meta });
      setDisplay(v.display ? { auto: v.display.auto, current: v.display.current() } : null);
      setSlideView({ ...DEFAULT_DISPLAY });
      setSlideSeq((n) => n + 1);
      setStackView(v.stack ? v.stack.current() : null);
      // Slide checksum for export provenance, hashed in the background.
      hashAbort.current?.abort();
      const ctrl = new AbortController();
      hashAbort.current = ctrl;
      const hash = sha256Streamed(s.bytes, { signal: ctrl.signal });
      hash.catch(() => undefined);
      setSlideHash(hash);
      setLockedCheck(null);
      const profileId = useBenchmarkStore.getState().currentProfileId;
      if (profileId) {
        void hash
          .then((sha256) => checkAgainstProfileStudies(profileId, { name: s.name, sha256 }))
          .then((c) => {
            if (!ctrl.signal.aborted) setLockedCheck(c);
          })
          .catch(() => undefined);
      }
      if (v.meta.mppX !== null && v.meta.mppY !== null) {
        setMpp({ x: v.meta.mppX, y: v.meta.mppY, source: 'file' });
      } else if (s.mpp !== undefined) {
        v.setCalibration(s.mpp, s.mpp);
        setMpp({ x: s.mpp, y: s.mpp, source: 'sidecar' });
      } else {
        setMpp(null);
      }
      v.onProbe(setProbe);
      v.onMeasure(setMeasurement);
      v.onOrientation(setOrientation);
      v.onBrushChange(setBrushPainted);
      setBrushPainted(false);
      // A new viewer starts with every layer shown at its usual opacity.
      setRasterLooks(defaultRasterLooks());
      setOrientation(v.orientation());
      // Carry the active tool over to the new slide.
      v.setDragMode(dragMode);
      v.setBrushLabel(brushLabel);
      v.setBrushRadius(brushRadius);
      setMeasurement(null);
      setProbe(null);
      setResult(null);
      setHeatThreshold(0);
      setSamMask(null);
      setSamMode('off');
      useAppStore
        .getState()
        .setSamPathology({ roi: null, embedding: null, preview: null, prompts: [] });
      // By its format and size: the file name and path stay on screen while the slide is open (#262).
      useAppStore.getState().addRecentFile(slideRecentFile(s, v.meta, { example: isBundledSlide(s) }));
      return true;
    },
    [dragMode, brushLabel, brushRadius, closeCompare]
  );

  // A slide of a locked study is shown with the plan's colour profile setting (#286).
  const planProfile = lockedCheck?.result === 'match' ? lockedCheck.colourProfile : null;
  useEffect(() => {
    if (planProfile) setSlideView((d) => ({ ...d, colourProfile: planProfile === 'applied' }));
  }, [planProfile]);
  useEffect(() => {
    viewer()?.setDisplay(slideView);
  }, [viewer, slideView, slide]);
  const hasProfile = !!meta?.colourProfile;
  const caption = [displayCaption(hasProfile, slideView), meta && stackView ? stackLegend(stackView, meta) : '']
    .filter(Boolean)
    .join(' · ');
  // A review decision records how the open slide is shown (#286).
  useEffect(() => {
    useReviewSession.getState().setDisplay(meta ? displayRecord(hasProfile, slideView) : null);
  }, [meta, hasProfile, slideView]);
  useEffect(() => () => useReviewSession.getState().setDisplay(null), []);

  const handleDisplayRange = useCallback(
    (range: DisplayRange) => {
      const v = viewer();
      if (!v?.display) return;
      v.display.set(range);
      v.refreshTiles();
      setDisplay({ auto: v.display.auto, current: v.display.current() });
    },
    [viewer]
  );

  const handleStackView = useCallback(
    async (next: StackView) => {
      const v = viewer();
      if (!v?.stack) return;
      await v.stack.set(next);
      v.refreshTiles();
      setStackView(v.stack.current());
    },
    [viewer]
  );

  const handleManualMpp = useCallback(
    (value: number) => {
      viewer()?.setCalibration(value, value);
      setMpp({ x: value, y: value, source: 'manual' });
    },
    [viewer]
  );

  const handleDragMode = useCallback(
    (mode: DragMode) => {
      setDragMode(mode);
      viewer()?.setDragMode(mode);
      if (mode !== 'pan') setSamMode('off');
      setMarkSettings((m) => (m.tool ? { ...m, tool: null } : m));
    },
    [viewer]
  );

  const handleBrushLabel = useCallback(
    (label: number) => {
      setBrushLabel(label);
      viewer()?.setBrushLabel(label);
    },
    [viewer]
  );

  const handleBrushName = useCallback((label: number, name: string) => {
    setBrushNames((ns) => ns.map((n, i) => (i === label - 1 ? name : n)));
  }, []);
  const brushLabelNames = brushNames.map((n, i) => cleanBrushName(n, i + 1));

  const handleRasterLook = useCallback(
    (key: RasterLayerKey, look: Partial<LayerLook>) => {
      setRasterLooks((ls) => ({ ...ls, [key]: { ...ls[key], ...look } }));
      viewer()?.setLayerLook(key, look);
    },
    [viewer]
  );
  const rasters: RasterLayerView[] = RASTER_LAYERS.map((l) => ({
    key: l.key,
    name: l.name,
    look: rasterLooks[l.key],
    present: l.key === 'model' ? !!result : l.key === 'brush' ? brushPainted || marks.marks.length > 0 : !!samMask || samPreview,
  }));
  // The figure's key (#287 PV4): the layers drawn, by name only. A hidden
  // layer, or one at 0 %, is not in the figure and so not in its key (PV2).
  const figureKeys: FigureKey[] = [
    ...overlays.layers
      .filter((l) => l.status === 'shown' && drawnAlpha(l) > 0)
      .map((l) => ({ name: l.name, line: l.style })),
    ...rasters.filter((r) => r.present && drawnAlpha(r.look) > 0).map((r) => ({ name: r.name })),
  ];

  const handleBrushRadius = useCallback(
    (r: number) => {
      setBrushRadius(r);
      viewer()?.setBrushRadius(r);
    },
    [viewer]
  );

  const handleSamMode = useCallback(
    (mode: SamMode) => {
      setSamMode(mode);
      // SAM clicks and the drag tools compete for the mouse.
      if (mode !== 'off' && dragMode !== 'pan') {
        setDragMode('pan');
        viewer()?.setDragMode('pan');
      }
      if (mode !== 'off') setMarkSettings((m) => (m.tool ? { ...m, tool: null } : m));
    },
    [dragMode, viewer]
  );

  const handleResult = useCallback(
    // Only a run on the slide open now gets here (run-state.ts).
    (output: PathologyRunOutput, record: PathologyModelRecord, opts?: { stay?: boolean; derived?: boolean }) => {
      setResult({ output, model: record });
      // Every model's run is kept for comparison; a layer made from a run is not (#374).
      if (slide && !opts?.derived) useRunHistory.getState().add(slide, output, record);
      // A similarity map or probe keeps the Run step open: the user goes on from there (#373).
      if (!opts?.stay) readyStep('export');
      // "Run a model on it": on the example, the slide step 1 opened.
      if (isBundledSlide(slide)) markStep('run-model');
      resultFocus.current = true;
      // A heatmap is drawn by the effect below, through its colour map and threshold.
      if (output.kind === 'heatmap') return;
      const colors = resolveLabelColors(record.manifest.output);
      viewer()?.setOverlay('model', {
        rgba: labelBufferToRgba(output.buffer, colors, 'labels', 200, output.transparentLabel),
        width: output.resultWidth,
        height: output.resultHeight,
        level0: output.roi,
        // The layer's opacity (0.55 to start) is set in the layer panel.
        opacity: 1,
      });
    },
    [viewer, readyStep, slide]
  );

  // A heatmap result in viridis, scores under the threshold clear (#287 PV5). Once a frame at most while the slider moves.
  const heatOutput = result?.output.kind === 'heatmap' ? result.output : null;
  useEffect(() => {
    if (!heatOutput) return;
    const id = requestAnimationFrame(() =>
      viewer()?.setOverlay('model', {
        rgba: heatmapToRgba(heatOutput.buffer, heatThreshold),
        width: heatOutput.resultWidth,
        height: heatOutput.resultHeight,
        level0: heatOutput.roi,
        // As for any model result, the layer panel sets its opacity (0.55 to start, #287 PV2).
        opacity: 1,
      })
    );
    return () => cancelAnimationFrame(id);
  }, [heatOutput, heatThreshold, viewer]);
  const heatLabel = result && result.model.manifest.output.type === 'heatmap' ? result.model.manifest.output.label : null;
  const scoreHere = heatOutput && probe ? scoreAt(heatOutput, probe.px[0], probe.px[1]) : null;

  const handleModelLoaded = useCallback((m: PathologyModelRecord) => {
    setModel(m);
    // Every model loaded here is in Library (the example's tissue mask too), listed first in the picker.
    const profileId = useBenchmarkStore.getState().currentProfileId;
    noteModelUsed(profileId, m.hash);
    if (profileId) {
      void rememberPathologyModel(profileId, m)
        .then((added) => added && useBenchmarkStore.getState().bump())
        .catch(() => undefined);
    }
    useAppStore.getState().addRecentFile({
      id: `${Date.now()}-pathmodel-${m.fileName.slice(-12)}`,
      kind: 'model',
      name: m.fileName,
      path: m.fileName,
      bytes: m.bytes.byteLength,
      loadedAt: new Date().toISOString(),
      workspace: 'pathology',
    });
  }, []);

  // Library's Details says "Try on the open slide" while one is open.
  const setSlideOpen = useLibraryStore((s) => s.setSlideOpen);
  useEffect(() => setSlideOpen(!!slide), [slide, setSlideOpen]);

  /** A mark tool takes the mouse: the drag tools go back to Pan and SAM stops placing. */
  const handleMarkSettings = useCallback(
    (m: MarkSettings) => {
      if (m.tool) {
        setDragMode('pan');
        viewer()?.setDragMode('pan');
        setSamMode('off');
      }
      setMarkSettings(m);
    },
    [viewer]
  );
  const saveMarks = useCallback(
    async (text: string) => {
      if (!slide) return false;
      const sha256 = slideHash ? await slideHash.catch(() => null) : null;
      const name = exportStem([slideExportName(slide, sha256, { example: isBundledSlide(slide) }), 'marks']);
      return saveBytes(new TextEncoder().encode(text), `${name}.geojson`, 'GeoJSON', '.geojson');
    },
    [slide, slideHash]
  );
  const markMpp = mpp ? { x: mpp.x, y: mpp.y } : null;

  const samPlacing = samMode === 'roi' || samMode === 'point' || samMode === 'box';
  const handleSamMiss = useCallback(() => setSamMissed((n) => n + 1), []);
  useEffect(() => {
    if (!samMissed) return;
    const id = setTimeout(() => setSamMissed(0), 2500);
    return () => clearTimeout(id);
  }, [samMissed]);

  const handleSetRoi = useCallback(
    (x: number, y: number) => {
      if (!meta) return;
      useAppStore.getState().setSamPathology({
        roi: roiAround(x, y, samRoiSize, meta.width, meta.height),
        embedding: null,
        preview: null,
        prompts: [],
      });
      setSamMode('off');
    },
    [meta, samRoiSize]
  );

  const exampleBusy = useRef(false);
  /**
   * Put focus on the example row's one button (the next step once the example
   * is open). Asked for when the example is opened; done after the render that
   * shows the button, since the "Opening…" button it replaces unmounts.
   */
  const exampleFocus = useRef(0);
  const focusExample = useCallback(() => {
    // Not while it opens; and not long after, when the user has moved on.
    if (exampleBusy.current) return;
    if (Date.now() - exampleFocus.current > 10_000) {
      exampleFocus.current = 0;
      return;
    }
    const el = panelRef.current?.querySelector<HTMLElement>('[data-reopen="pathology-example"]');
    if (!el || el.getClientRects().length === 0) return;
    exampleFocus.current = 0;
    el.focus({ preventScroll: true });
  }, []);

  /**
   * Open the example slide and its model in one go: Examples' Open button,
   * "Open the example" in the empty viewer, and the request from Home or the
   * palette (`requestReopen('pathology-example')`). Then the row shows the
   * next step, "Run on whole slide", with focus on it.
   */
  const openExample = useCallback(async () => {
    setSource('examples');
    onStep('open');
    exampleFocus.current = Date.now();
    // Already opening, or open with a model: nothing to load again.
    if (exampleBusy.current || (isBundledSlide(slide) && model)) return;
    exampleBusy.current = true;
    setExampleOpening(true);
    try {
      const example = await bundledPathologyExample();
      // The model is checked while the slide is read, so the next step shows as soon as the slide does.
      const record = buildModelRecord(example.model.name, example.model.bytes, example.model.manifest);
      record.catch(() => undefined); // reported below, once the slide is open
      const opened = await handleSlide({
        name: example.slide.name,
        bytes: example.slide.bytes,
        format: detectPathologyFormat(example.slide.name),
        hint: example.slide.hint,
        ...(example.slide.mpp ? { mpp: example.slide.mpp } : {}),
      });
      if (!opened) return;
      handleModelLoaded(await record);
      markStep('open-example');
    } catch (e) {
      setError(slideProblem(null, `Could not open the example. ${(e as Error).message}`));
    } finally {
      exampleBusy.current = false;
      // The 10 s to put focus on the next step count from here, not from the click.
      if (exampleFocus.current) exampleFocus.current = Date.now();
      setExampleOpening(false);
    }
  }, [slide, model, onStep, handleSlide, handleModelLoaded]);

  /**
   * The open slide's name when opening the example would throw away work on
   * it (brush strokes, a measurement or a SAM mask), else null. The example
   * already open with its model is not opened again, so nothing is lost then.
   */
  const unsavedWorkOn = useCallback((): string | null => {
    if (!slide || (isBundledSlide(slide) && model)) return null;
    if (measurement || samMask || marks.marks.length > 0) return slide.name;
    return viewer()?.getBrushBuffer().buffer.some((v) => v !== 0) ? slide.name : null;
  }, [slide, model, measurement, samMask, viewer, marks.marks.length]);
  // Leaving or reloading asks first while the slide holds work not yet exported (#152).
  useEffect(() => {
    if (!slide) return;
    return registerWorkProbe(() => {
      const parts: WorkPart[] = [];
      const on = workId(slide);
      if (result) parts.push({ key: PATHOLOGY_WORK.result, signature: `${on}:${workId(result)}` });
      if (measurement) parts.push({ key: PATHOLOGY_WORK.measurement, signature: `${on}:${JSON.stringify(measurement)}` });
      if (samMask) parts.push({ key: PATHOLOGY_WORK.sam, signature: `${on}:${workId(samMask)}` });
      const strokes = bufferSignature(viewer()?.getBrushBuffer().buffer ?? []);
      if (strokes) parts.push({ key: PATHOLOGY_WORK.brush, signature: `${on}:${strokes}` });
      return parts;
    });
  }, [slide, result, measurement, samMask, viewer]);

  // The update dialog says a reload loses this work only when there is some (N1).
  useEffect(() => {
    useNotices.setState({ slideWork: () => unsavedWorkOn() !== null });
    return () => useNotices.setState({ slideWork: null });
  }, [unsavedWorkOn]);

  /** Asked before a request from Home, the palette or Recent replaces a slide with work on it. */
  const [replaceAsk, setReplaceAsk] = useState<string | null>(null);
  /**
   * The control in this view that last had focus. The request comes from the
   * palette or Home, which leave focus nowhere; Cancel puts it back here.
   */
  const lastFocus = useRef<HTMLElement | null>(null);
  const refocus = useRef(false);
  const cancelReplace = useCallback(() => {
    refocus.current = true;
    setReplaceAsk(null);
  }, []);
  // After the question has gone and the page behind it is live again.
  useEffect(() => {
    if (replaceAsk !== null || !refocus.current) return;
    refocus.current = false;
    const el = lastFocus.current;
    if (el?.isConnected && el.getClientRects().length > 0) el.focus({ preventScroll: true });
  }, [replaceAsk]);
  const onSlidePicked = useCallback((s: PickedSlide) => void handleSlide(s), [handleSlide]);
  const profileId = useBenchmarkStore((st) => st.currentProfileId);
  const onSlidePickError = useCallback((message: string) => setError(slideProblem(null, message)), []);
  const { pick: chooseSlide } = useSlideChooser({ onPicked: onSlidePicked, onError: onSlidePickError });
  const compareLayers: CompareLayer[] = [
    ...overlays.layers.filter((l) => l.status === 'shown').map((l) => ({ key: l.key, name: l.name, kind: 'vector' as const })),
    ...(result ? [{ key: 'model', name: 'Model result', kind: 'model' as const }] : []),
  ];
  const requestExample = useCallback(() => {
    const name = unsavedWorkOn();
    if (name === null) void openExample();
    else setReplaceAsk(name);
  }, [unsavedWorkOn, openExample]);

  // Requests from Home and the palette. A recent slide opened again is chosen
  // from Local; the example opens by itself, also when this view mounts after
  // the request was made (first visit).
  const requestExampleRef = useRef(requestExample);
  requestExampleRef.current = requestExample;
  useEffect(
    () =>
      watchReopen((picker) => {
        if (picker === 'pathology-slide') setSource('local');
        if (takeReopen(EXAMPLE_REQUEST)) requestExampleRef.current();
      }),
    []
  );

  const exampleState: ExampleState = exampleOpening
    ? 'opening'
    : isBundledSlide(slide) && model
      ? result
        ? 'done'
        : 'ready'
      : 'closed';

  // After each render: the focus asked for by openExample, once its button is
  // there. A layout effect, so focus is there in the same frame as the button
  // (a passive effect waited behind the slide's first tiles, up to seconds).
  useLayoutEffect(() => {
    if (exampleFocus.current) focusExample();
  });

  // A finished run shows Export. The button that started it is then gone or on
  // a hidden step; keep focus in the panel, on the Export tab.
  useEffect(() => {
    if (!resultFocus.current || !result || step !== 'export') return;
    resultFocus.current = false;
    const at = document.activeElement as HTMLElement | null;
    const lost = !at || at === document.body || (!!panelRef.current?.contains(at) && at.getClientRects().length === 0);
    if (lost) document.getElementById('path-tab-export')?.focus({ preventScroll: true });
  }, [result, step]);

  // Dismissing removes the button that had focus: hand it to the control the message was under.
  const dismissProblem = useCallback(() => {
    setError(null);
    const controls = panelRef.current?.querySelectorAll<HTMLElement>('[data-reopen]') ?? [];
    [...controls].find((el) => el.getClientRects().length > 0)?.focus({ preventScroll: true });
  }, []);
  const problem = error ? <PathologyError problem={error} onDismiss={dismissProblem} /> : null;

  return (
    <main
      aria-label="Pathology"
      data-view="pathology"
      tabIndex={-1}
      className="flex min-h-0 min-w-0 flex-1 outline-none"
      onFocus={(e) => {
        // Not the question itself: React passes its events up from the portal.
        if (e.target !== e.currentTarget && e.currentTarget.contains(e.target)) lastFocus.current = e.target;
      }}
    >
      <LeftPanel width={width} onWidth={onWidth} collapsed={collapsed} keepMounted label="Pathology panel">
        <Tabs items={STEP_TABS} value={step} onChange={onStep} label="Pathology steps" idBase="path" />
        <div ref={panelRef} className="min-h-0 flex-1 overflow-y-auto">
          <div {...tabPanelProps('path', 'open', step === 'open')}>
            <div className="px-3 pt-3">
              <Segmented<SlideSource>
                label="Slide source"
                fill
                items={[
                  { id: 'local', label: 'Local' },
                  { id: 'examples', label: 'Examples' },
                  { id: 'dicomweb', label: 'DICOMweb' },
                ]}
                value={source}
                onChange={setSource}
              />
            </div>
            {source === 'local' && (
              <Section title="Slide">
                <PathologySlidePicker
                  onPicked={onSlidePicked}
                  onError={onSlidePickError}
                  current={slide}
                />
                {problem}
              </Section>
            )}
            {source === 'dicomweb' && (
              <Section title="Slide from a DICOMweb server">
                <DicomwebSlidePanel profile={profileId} onPicked={onSlidePicked} />
                {problem}
              </Section>
            )}
            {source === 'examples' && (
              <Section title="Example">
                <PathologyExamplesPanel
                  state={exampleState}
                  onOpen={() => void openExample()}
                  onRun={() => inferenceRef.current?.runWholeSlide()}
                  onShowResult={() => onStep('export')}
                />
                {problem}
              </Section>
            )}
            {lockedCheck ? (
              <p
                role={lockedCheck.result === 'mismatch' ? 'alert' : 'status'}
                data-testid="locked-slide-check"
                className={`mx-3 mb-3 rounded-sm border border-line px-2.5 py-1.5 text-caption ${lockedCheck.result === 'mismatch' ? 'bg-danger text-danger' : 'text-muted'}`}
              >
                {openedSlideText(lockedCheck)}
              </p>
            ) : null}
            {slide && meta && viewer() ? (
              <Section title="Slide overview">
                <SlideOverviewPanel key={slideSeq} viewer={viewer()!} meta={meta} mpp={mpp} />
              </Section>
            ) : null}
            {slide ? (
              <Section title="Slide library">
                <PathologyLibraryCard slide={slide} meta={meta} mpp={mpp} slideHash={slideHash} result={result} />
              </Section>
            ) : null}
            {slide ? (
              <Section title="Layers">
                <PathologyOverlaysPanel overlays={overlays} hasSlide={!!slide} rasters={rasters} onRasterLook={handleRasterLook} />
              </Section>
            ) : null}
            {slide ? (
              <Section title="Review detections">
                <PathologyDetectionReview overlays={overlays} viewer={viewer} />
              </Section>
            ) : null}
            {slide ? (
              <Section title="Agreement map">
                <PathologyAgreementPanel state={agreement} />
              </Section>
            ) : null}
            {slide ? (
              <Section title="Compare">
                <CompareSection
                  compare={compare}
                  lens={
                    <div className="flex flex-wrap items-center gap-2 border-t border-line pt-2">
                      <Button size="sm" variant="secondary" aria-pressed={lens} onClick={() => setLens((l) => !l)} title="Magnifier lens (Z on the slide)">
                        {lens ? 'Hide the lens' : 'Magnifier lens'}
                      </Button>
                      {lens ? <LensFactorPicker factor={lensFactor} onFactor={setLensFactor} /> : null}
                    </div>
                  }
                />
              </Section>
            ) : null}
            {meta && stackView && viewer()?.stack ? (
              <Section title="Channels and focal planes">
                <SlideStackPanel stack={viewer()!.stack!} meta={meta} onApply={handleStackView} />
              </Section>
            ) : null}
            {display && !(meta?.channels && stackView) ? (
              <Section title="Display window">
                <DisplayWindowControls auto={display.auto} current={display.current} onApply={handleDisplayRange} />
              </Section>
            ) : null}
            {meta ? (
              <Section title="Display">
                <SlideDisplayControls
                  settings={slideView}
                  hasProfile={hasProfile}
                  planLocked={!!planProfile}
                  onChange={setSlideView}
                />
              </Section>
            ) : null}
          </div>

          <div {...tabPanelProps('path', 'run', step === 'run')}>
            <PathologyModelSection current={model} onLoaded={handleModelLoaded} />
            <Section title="Run">
              <PathologyInferencePanel
                ref={inferenceRef}
                slide={slide}
                meta={meta}
                mpp={mpp}
                model={model}
                onManualMpp={handleManualMpp}
                slideHash={slideHash}
                getVisibleRegion={() => viewer()?.getVisibleRegion() ?? null}
                getDisplayRange={() => viewer()?.display?.current() ?? null}
                getStackView={() => viewer()?.stack?.current() ?? null}
                onResult={handleResult}
              />
            </Section>
            <Section title="Runs on this slide">
              <PathologyRunsPanel slide={slide} getViewer={viewer} onResult={handleResult} />
            </Section>
            <Section title="Similar regions and probe">
              <PathologyEmbeddingPanel slide={slide} meta={meta} mpp={mpp} getViewer={viewer} onResult={handleResult} />
            </Section>
            <Section title="Built-in tools">
              <PathologyBaselinePanel
                viewer={viewer}
                slide={slide}
                meta={meta}
                mpp={mpp}
                stainNorm={slideView.stainNorm ?? null}
                onStainNorm={(n) => setSlideView(({ stainNorm: _off, ...d }) => (n ? { ...d, stainNorm: n } : d))}
              />
            </Section>
            <Section title="Serial section">
              <PathologyRegistrationPanel
                slide={slide}
                meta={meta}
                mpp={mpp}
                getViewer={viewer}
                result={result ? { output: result.output, name: `${result.model.manifest.name} ${result.model.manifest.version}` } : null}
              />
            </Section>
          </div>

          <div {...tabPanelProps('path', 'segment', step === 'segment')}>
            <Section title="Segment with SAM">
              <PathologySamPanel
                viewerRef={viewerRef}
                hasSlide={!!slide}
                mode={samMode}
                onModeChange={handleSamMode}
                roiSize={samRoiSize}
                onRoiSizeChange={setSamRoiSize}
                committed={samMask}
                onCommit={setSamMask}
              />
            </Section>
            <p className="px-3 pb-3 text-caption text-muted">
              To paint a mask by hand, use the brush and eraser in the bar over the slide.
            </p>
            {slide ? (
              <Section title="Marks">
                <PathologyMarksPanel marks={marks} mpp={markMpp} onExport={saveMarks} />
              </Section>
            ) : null}
          </div>

          <div {...tabPanelProps('path', 'export', step === 'export')}>
            <Section>
              <PathologyExportPanel
                result={result}
                slide={slide}
                meta={meta}
                mpp={mpp}
                measurement={measurement}
                samMask={samMask}
                slideHash={slideHash}
                viewer={viewer}
                brushNames={brushLabelNames}
                figureCaption={caption}
                figureKeys={figureKeys}
              />
            </Section>
          </div>
        </div>
      </LeftPanel>

      <section className="dark relative flex-1 min-h-0 min-w-0 bg-viewer text-fg" aria-label="Whole-slide viewer">
        {/* The first pane: the left half while a second pane is open (#287 PV6). */}
        <div ref={setFirstPane} className="absolute" style={compare.firstPane} data-testid="first-pane">
        <PathologyViewer ref={viewerRef} />
        <ReviewBar domain="pathology" className="right-2 top-14" />

        {samLoaded && slide ? (
          <PathologySamOverlay
            viewerRef={viewerRef}
            mode={samMode}
            onSetRoi={handleSetRoi}
            roi={samRoi}
            onMiss={handleSamMiss}
          />
        ) : null}

        {slide && meta ? (
          <>
            <PathologyMarkOverlay
              viewer={viewer}
              settings={markSettings}
              marks={marks}
              mpp={markMpp}
              size={meta}
              onStop={() => setMarkSettings((m) => ({ ...m, tool: null }))}
            />
            <PathologyMarkBar settings={markSettings} onSettings={handleMarkSettings} marks={marks} mpp={markMpp} />
          </>
        ) : null}

        {slide ? (
          <PathologyTools
            noneActive={!!markSettings.tool}
            viewer={viewer}
            dragMode={dragMode}
            onDragMode={handleDragMode}
            brushLabel={brushLabel}
            onBrushLabel={handleBrushLabel}
            brushNames={brushNames}
            onBrushName={handleBrushName}
            brushRadius={brushRadius}
            onBrushRadius={handleBrushRadius}
            orientation={orientation}
            lens={{ on: lens, toggle: () => setLens((l) => !l) }}
          />
        ) : null}

        {/* Readouts sit bottom left, clear of the tool bar (top) and the navigator (bottom right). */}
        <div className="pointer-events-none absolute bottom-2 left-2 z-20 flex max-w-[60%] flex-col items-start gap-1">
          <PathologyOverlayLegend overlays={overlays} rasters={rasters} onRasterLook={handleRasterLook} />
          <PathologyAgreementLegend state={agreement} />
          {samMissed > 0 && samPlacing && (
            <div role="status" className="rounded-sm border border-line bg-viewer px-2.5 py-1.5 text-caption text-danger">
              That click was outside the slide.
            </div>
          )}
          {heatOutput && heatLabel !== null ? <HeatmapColourBar label={heatLabel} threshold={heatThreshold} onThreshold={setHeatThreshold} /> : null}
          {measurement && (
            <div
              className="rounded-sm border border-line bg-viewer px-2.5 py-1.5 text-caption text-warning"
              role="status"
              aria-label="Distance measurement"
            >
              {formatLength(measurement)}
            </div>
          )}
          {probe && meta && (
            <div
              className="flex items-center gap-2 rounded-sm border border-line bg-viewer px-2.5 py-1.5 text-caption text-muted"
              role="status"
              aria-label="Cursor position"
            >
              <Crosshair className="h-3 w-3" />
              <span className="tabular-nums text-muted">
                {probe.px[0].toFixed(0)}, {probe.px[1].toFixed(0)} px
              </span>
              {probe.mpp ? (
                <span className="tabular-nums text-muted">
                  {(probe.px[0] * probe.mpp[0]).toFixed(1)}, {(probe.px[1] * probe.mpp[1]).toFixed(1)}{' '}
                  µm
                </span>
              ) : null}
              {scoreHere !== null ? <span className="tabular-nums text-fg">Score {scoreText(scoreHere)}</span> : null}
            </div>
          )}
          {meta && <PathologyScaleBar viewer={viewer} slideUm={mpp ? Math.min(mpp.x, mpp.y) : null} slideToken={meta} />}
          {meta && (
            <div
              className="max-w-full rounded-sm border border-line bg-viewer px-2.5 py-1.5 text-caption text-muted"
              role="status"
              aria-label="Slide metadata"
            >
              <div className="truncate font-medium" title={meta.sourceName}>
                {meta.sourceName}
              </div>
              <div className="text-muted">
                {meta.width.toLocaleString('en')} × {meta.height.toLocaleString('en')} px · {meta.levels}{' '}
                level{meta.levels === 1 ? '' : 's'} ·{' '}
                {mpp ? slideMppText(mpp, 3) : 'resolution unknown'}
                {meta.vendor ? ` · ${meta.vendor}` : ''}
              </div>
              {/* The file holds more than what is shown (#284). */}
              {slideStackNotes(meta).map((note) => (
                <div key={note} className="text-warning">
                  {note}
                </div>
              ))}
            </div>
          )}
        </div>

        {!slide && (
          <div className="pointer-events-none absolute inset-0 grid place-items-center">
            <EmptyState
              centered
              title="No slide open"
              className="pointer-events-auto"
              actions={
                <>
                  <Button
                    variant="primary"
                    onClick={() => {
                      // The file picker itself, as Radiology's "Choose files"; the panel shows Local beside it (#270).
                      setSource('local');
                      onStep('open');
                      void chooseSlide();
                    }}
                  >
                    Choose a slide
                  </Button>
                  <Button onClick={() => void openExample()} aria-busy={exampleOpening || undefined}>
                    Open the example
                  </Button>
                </>
              }
            >
              Open a slide from this computer, or try the example, a real tissue section that comes with the app.
              Slides stay on this device.
            </EmptyState>
          </div>
        )}
        </div>
        {slide ? (
          <CompareArea compare={compare} primary={viewer} mppA={mpp ? { x: mpp.x, y: mpp.y } : null} layers={compareLayers} layersVersion={[overlays.layers, result]} />
        ) : null}
        {slide && lens ? (
          <div className="pointer-events-none absolute" style={compare.firstPane}>
            <PathologyLens viewer={viewer} area={firstPane} factor={lensFactor} />
          </div>
        ) : null}
      </section>

      {replaceAsk !== null && (
        <ConfirmDialog
          title="Replace the open slide?"
          description={
            <>
              Your drawing on <bdi className="break-all font-medium text-fg">{replaceAsk}</bdi> is not saved.
            </>
          }
          confirmLabel="Replace"
          onConfirm={() => {
            setReplaceAsk(null);
            void openExample();
          }}
          onClose={cancelReplace}
        />
      )}

      {inspectorOpen && (
        <InspectorFrame>
          <CollapsibleSection title="Slide" defaultOpen>
            <SlideInfo meta={meta} mpp={mpp} example={isBundledSlide(slide)} display={slideView} />
          </CollapsibleSection>
          {model && (
            <CollapsibleSection title="Model" defaultOpen>
              <KeyValue
                rows={[
                  ['Name', model.manifest.name],
                  ['Version', model.manifest.version],
                  ['File', <span title={model.fileName}>{model.fileName}</span>],
                  ['SHA-256', <span className="font-mono" title={model.hash}>{model.hash.slice(0, 12)}</span>],
                ]}
              />
            </CollapsibleSection>
          )}
        </InspectorFrame>
      )}
    </main>
  );
}

function SlideInfo({
  meta,
  mpp,
  example,
  display,
}: {
  meta: SlideMetadata | null;
  mpp: SlideCalibration | null;
  /** The open slide is the example: say where it is from and its licence. */
  example: boolean;
  display: SlideDisplaySettings;
}) {
  if (!meta) {
    return (
      <div className="text-body-sm text-muted">
        Open a slide to see its pyramid and calibration.
      </div>
    );
  }
  return (
    <dl className="space-y-1 text-body-sm text-muted">
      <div>
        <dt className="inline text-subtle">Resolution: </dt>
        <dd className="inline">{mpp ? slideMppText(mpp, 4) : 'unknown'}</dd>
      </div>
      {meta.mppIgnored ? <div className="text-warning">{mppIgnoredText(meta.mppIgnored)}</div> : null}
      {meta.vendor ? (
        <div>
          <dt className="inline text-subtle">Format: </dt>
          <dd className="inline">{meta.vendor}</dd>
        </div>
      ) : null}
      {meta.colourProfile ? (
        <div data-testid="slide-colour-profile">
          <dt className="inline text-subtle">Colour profile: </dt>
          <dd className="inline">
            present{meta.colourProfile.description ? ` (${meta.colourProfile.description})` : ''},{' '}
            {display.colourProfile ? 'applied' : 'not applied'}
          </dd>
        </div>
      ) : null}
      {slideStackNotes(meta).length > 0 ? (
        <div>
          <dt className="inline text-subtle">Shown: </dt>
          <dd className="inline text-warning">{slideStackNotes(meta).join('. ')}. Choose under Channels and focal planes.</dd>
        </div>
      ) : null}
      <div>
        <dt className="inline text-subtle">Pyramid levels: </dt>
        <dd className="inline">{meta.levels}</dd>
      </div>
      {meta.levelDims.map(([w, h], i) => (
        <div key={i} className="font-mono text-caption text-muted">
          L{i}: {w.toLocaleString('en')} × {h.toLocaleString('en')} px (×{meta.downsamples[i]?.toFixed(1)})
        </div>
      ))}
      {example ? (
        <>
          <div>
            <dt className="inline text-subtle">Source: </dt>
            <dd className="inline">{BUNDLED_SLIDE.source}</dd>
          </div>
          <div>
            <dt className="inline text-subtle">Licence: </dt>
            <dd className="inline">
              <LicenceLink />
            </dd>
          </div>
        </>
      ) : null}
    </dl>
  );
}
