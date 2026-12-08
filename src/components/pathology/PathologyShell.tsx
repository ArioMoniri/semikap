import { useCallback, useEffect, useRef, useState } from 'react';
import { Crosshair, X } from 'lucide-react';
import { Button } from '../ui/Button';
import { CollapsibleSection } from '../ui/Collapsible';
import { KeyValue, Section } from '../ui/Panel';
import { Segmented, Tabs, tabPanelProps } from '../ui/Tabs';
import { LeftPanel } from '../shell/LeftPanel';
import { InspectorFrame } from '../shell/Inspector';
import { REOPEN_EVENT, panelNav, type ReopenPicker } from '../../lib/ui/commands';
import type { PanelId } from '../../lib/ui/workspace';
import { useAppStore } from '../../lib/state/store';
import { PathologySlidePicker } from './PathologySlidePicker';
import { PathologyModelSection } from '../library/PathologyModelSection';
import { useLibraryStore } from '../../lib/state/libraryStore';
import { useBenchmarkStore } from '../../lib/state/benchmarkStore';
import { noteModelUsed, rememberPathologyModel } from '../../lib/registry/library-actions';
import type { PathologyModelRecord } from '../../lib/pathology/model-record';
import { PathologyExamplesPanel } from './PathologyExamplesPanel';
import { PathologyTools } from './PathologyTools';
import { PathologyInferencePanel } from './PathologyInferencePanel';
import { PathologyExportPanel, type SamMaskRecord } from './PathologyExportPanel';
import { PathologySamPanel, type SamMode } from './PathologySamPanel';
import { PathologySamOverlay } from './PathologySamOverlay';
import { PathologyViewer, type PathologyViewerHandle } from './PathologyViewer';
import {
  formatLength,
  type DistanceMeasurement,
  type DragMode,
  type ProbeReading,
} from '../../lib/pathology/osd-viewer';
import { labelBufferToRgba, resolveLabelColors } from '../../lib/pathology/overlay';
import { roiAround } from '../../lib/pathology/sam-roi';
import { sha256Streamed } from '../../lib/pathology/sha256';
import type { DisplayRange, PathologyRunOutput, PickedSlide, SlideMetadata } from '../../types';
import { EmptyState } from '../ui/EmptyState';
import { DisplayWindowControls } from './DisplayWindowControls';

export interface SlideCalibration {
  x: number;
  y: number;
  /** Where the value came from: the slide file, a sidecar, or the user. */
  source: 'file' | 'sidecar' | 'manual';
}

export interface ModelResult {
  output: PathologyRunOutput;
  model: PathologyModelRecord;
}

type Step = PanelId<'pathology'>;
type SlideSource = 'local' | 'examples';

const STEP_TABS = panelNav('pathology').map(({ id, label }) => ({ id, label }));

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
  const [measurement, setMeasurement] = useState<DistanceMeasurement | null>(null);
  const [probe, setProbe] = useState<ProbeReading | null>(null);
  const [result, setResult] = useState<ModelResult | null>(null);
  const [samMode, setSamMode] = useState<SamMode>('off');
  const [samRoiSize, setSamRoiSize] = useState(2048);
  const [samMask, setSamMask] = useState<SamMaskRecord | null>(null);
  // A SAM click outside the slide: shown for a moment with the other readouts.
  const [samMissed, setSamMissed] = useState(0);
  const [source, setSource] = useState<SlideSource>('local');
  const [error, setError] = useState<string | null>(null);
  const [slideHash, setSlideHash] = useState<Promise<string> | null>(null);
  /** Display window of a slide with more than 8 bits per sample. */
  const [display, setDisplay] = useState<{ auto: DisplayRange; current: DisplayRange } | null>(
    null
  );
  const hashAbort = useRef<AbortController | null>(null);
  useEffect(() => () => hashAbort.current?.abort(), []);

  const storeErrors = useAppStore((s) => s.errors);
  const clearStoreErrors = useAppStore((s) => s.clearErrors);
  const samRoi = useAppStore((s) => s.samPathology.roi);
  const samLoaded = useAppStore((s) => s.samPathology.modelLoaded);

  const viewerRef = useRef<PathologyViewerHandle | null>(null);
  const viewer = useCallback(() => viewerRef.current?.viewer() ?? null, []);

  // A recent slide opened again from Home or the palette is chosen from Local.
  useEffect(() => {
    const onReopen = (e: Event) => {
      if ((e as CustomEvent<ReopenPicker>).detail === 'pathology-slide') setSource('local');
    };
    window.addEventListener(REOPEN_EVENT, onReopen);
    return () => window.removeEventListener(REOPEN_EVENT, onReopen);
  }, []);

  const handleSlide = useCallback(
    async (s: PickedSlide) => {
      setError(null);
      const handle = viewerRef.current;
      if (!handle) return;
      let v;
      try {
        v = await handle.loadSlide(s);
      } catch (e) {
        setError(`Could not open ${s.name}. ${(e as Error).message}`);
        return;
      }
      setSlide(s);
      setMeta({ ...v.meta });
      setDisplay(v.display ? { auto: v.display.auto, current: v.display.current() } : null);
      // Slide checksum for export provenance, hashed in the background.
      hashAbort.current?.abort();
      const ctrl = new AbortController();
      hashAbort.current = ctrl;
      const hash = sha256Streamed(s.bytes, { signal: ctrl.signal });
      hash.catch(() => undefined);
      setSlideHash(hash);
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
      // Carry the active tool over to the new slide.
      v.setDragMode(dragMode);
      v.setBrushLabel(brushLabel);
      v.setBrushRadius(brushRadius);
      setMeasurement(null);
      setProbe(null);
      setResult(null);
      setSamMask(null);
      setSamMode('off');
      useAppStore
        .getState()
        .setSamPathology({ roi: null, embedding: null, preview: null, prompts: [] });
      useAppStore.getState().addRecentFile({
        id: `${Date.now()}-slide-${s.name.slice(-12)}`,
        kind: 'image',
        name: s.name,
        path: s.hint || s.name,
        bytes: s.bytes.byteLength,
        loadedAt: new Date().toISOString(),
        workspace: 'pathology',
      });
    },
    [dragMode, brushLabel, brushRadius]
  );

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
    },
    [dragMode, viewer]
  );

  const handleResult = useCallback(
    (output: PathologyRunOutput, record: PathologyModelRecord) => {
      setResult({ output, model: record });
      readyStep('export');
      const colors = resolveLabelColors(record.manifest.output);
      viewer()?.setOverlay('model', {
        rgba: labelBufferToRgba(
          output.buffer,
          colors,
          output.kind === 'heatmap' ? 'heatmap' : 'labels',
          200,
          output.transparentLabel
        ),
        width: output.resultWidth,
        height: output.resultHeight,
        level0: output.roi,
        opacity: 0.55,
      });
    },
    [viewer, readyStep]
  );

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

  const errors = [...(error ? [error] : []), ...storeErrors.map((e) => e.message)];

  const openExample = () => {
    setSource('examples');
    onStep('open');
  };

  return (
    <main aria-label="Pathology" data-view="pathology" tabIndex={-1} className="flex min-h-0 min-w-0 flex-1 outline-none">
      <LeftPanel width={width} onWidth={onWidth} collapsed={collapsed} keepMounted label="Pathology panel">
        <Tabs items={STEP_TABS} value={step} onChange={onStep} label="Pathology steps" idBase="path" />
        <div className="min-h-0 flex-1 overflow-y-auto">
          {errors.length > 0 ? (
            <div
              role="alert"
              className="m-3 flex items-start gap-2 rounded-sm border border-line p-2 text-body-sm text-danger"
            >
              <ul className="min-w-0 flex-1 space-y-1 whitespace-pre-wrap break-words">
                {errors.map((m, i) => (
                  <li key={i}>{m}</li>
                ))}
              </ul>
              <button
                type="button"
                aria-label="Dismiss errors"
                onClick={() => {
                  setError(null);
                  clearStoreErrors();
                }}
                className="rounded p-0.5 hover:bg-hover"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          ) : null}

          <div {...tabPanelProps('path', 'open', step === 'open')}>
            <div className="px-3 pt-3">
              <Segmented<SlideSource>
                label="Slide source"
                className="w-full [&>button]:flex-1"
                items={[
                  { id: 'local', label: 'Local' },
                  { id: 'examples', label: 'Examples' },
                ]}
                value={source}
                onChange={setSource}
              />
            </div>
            {source === 'local' && (
              <Section title="Slide">
                <PathologySlidePicker onPicked={handleSlide} onError={setError} current={slide} />
              </Section>
            )}
            {source === 'examples' && (
              <Section title="Example">
                <PathologyExamplesPanel onSlide={handleSlide} onModel={handleModelLoaded} onError={setError} />
              </Section>
            )}
            {display ? (
              <Section title="Display window">
                <DisplayWindowControls auto={display.auto} current={display.current} onApply={handleDisplayRange} />
              </Section>
            ) : null}
          </div>

          <div {...tabPanelProps('path', 'run', step === 'run')}>
            <PathologyModelSection current={model} onLoaded={handleModelLoaded} />
            <Section title="Run">
              <PathologyInferencePanel
                slide={slide}
                meta={meta}
                mpp={mpp}
                model={model}
                onManualMpp={handleManualMpp}
                getVisibleRegion={() => viewer()?.getVisibleRegion() ?? null}
                getDisplayRange={() => viewer()?.display?.current() ?? null}
                onResult={handleResult}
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
              />
            </Section>
          </div>
        </div>
      </LeftPanel>

      <section className="dark relative flex-1 min-h-0 min-w-0 bg-viewer text-fg" aria-label="Whole-slide viewer">
        <PathologyViewer ref={viewerRef} />

        {samLoaded && slide ? (
          <PathologySamOverlay
            viewerRef={viewerRef}
            mode={samMode}
            onSetRoi={handleSetRoi}
            roi={samRoi}
            onMiss={handleSamMiss}
          />
        ) : null}

        {slide ? (
          <PathologyTools
            viewer={viewer}
            dragMode={dragMode}
            onDragMode={handleDragMode}
            brushLabel={brushLabel}
            onBrushLabel={handleBrushLabel}
            brushRadius={brushRadius}
            onBrushRadius={handleBrushRadius}
          />
        ) : null}

        {/* Readouts sit bottom left, clear of the tool bar (top) and the navigator (bottom right). */}
        <div className="pointer-events-none absolute bottom-2 left-2 z-20 flex max-w-[60%] flex-col items-start gap-1">
          {samMissed > 0 && samPlacing && (
            <div role="status" className="rounded-sm border border-line bg-danger px-2.5 py-1.5 text-caption text-danger backdrop-blur">
              That click was outside the slide.
            </div>
          )}
          {measurement && (
            <div
              className="rounded-sm border border-line bg-viewer px-2.5 py-1.5 text-caption text-warning backdrop-blur"
              role="status"
              aria-label="Distance measurement"
            >
              {formatLength(measurement)}
            </div>
          )}
          {probe && meta && (
            <div
              className="flex items-center gap-2 rounded-sm border border-line bg-viewer px-2.5 py-1.5 text-caption text-muted backdrop-blur"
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
            </div>
          )}
          {meta && (
            <div
              className="max-w-full rounded-sm border border-line bg-viewer px-2.5 py-1.5 text-caption text-muted backdrop-blur"
              role="status"
              aria-label="Slide metadata"
            >
              <div className="truncate font-medium" title={meta.sourceName}>
                {meta.sourceName}
              </div>
              <div className="text-muted">
                {meta.width.toLocaleString('en')} × {meta.height.toLocaleString('en')} px · {meta.levels}{' '}
                level{meta.levels === 1 ? '' : 's'} ·{' '}
                {mpp ? `${mpp.x.toFixed(3)} µm/px` : 'resolution unknown'}
                {meta.vendor ? ` · ${meta.vendor}` : ''}
              </div>
            </div>
          )}
        </div>

        {!slide && (
          <div className="pointer-events-none absolute inset-0 grid place-items-center">
            <EmptyState
              title="No slide open"
              className="pointer-events-auto"
              actions={
                <>
                  <Button
                    variant="primary"
                    onClick={() => {
                      setSource('local');
                      onStep('open');
                    }}
                  >
                    Choose a slide
                  </Button>
                  <Button onClick={openExample}>Open an example</Button>
                </>
              }
            >
              Open a slide from this computer, or try the synthetic H&amp;E example. Slides and models stay on this
              device.
            </EmptyState>
          </div>
        )}
      </section>

      {inspectorOpen && (
        <InspectorFrame>
          <CollapsibleSection title="Slide" defaultOpen>
            <SlideInfo meta={meta} mpp={mpp} />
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

function SlideInfo({ meta, mpp }: { meta: SlideMetadata | null; mpp: SlideCalibration | null }) {
  if (!meta) {
    return (
      <div className="text-body-sm text-muted">
        Open a slide to see its pyramid and calibration.
      </div>
    );
  }
  const source = mpp
    ? { file: 'from the slide file', sidecar: 'from the sidecar file', manual: 'entered manually' }[
        mpp.source
      ]
    : null;
  return (
    <dl className="space-y-1 text-body-sm text-muted">
      <div>
        <dt className="inline text-subtle">Resolution: </dt>
        <dd className="inline">{mpp ? `${mpp.x.toFixed(4)} µm/px (${source})` : 'unknown'}</dd>
      </div>
      {meta.vendor ? (
        <div>
          <dt className="inline text-subtle">Format: </dt>
          <dd className="inline">{meta.vendor}</dd>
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
    </dl>
  );
}
