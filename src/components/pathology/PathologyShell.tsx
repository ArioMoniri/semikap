import { useCallback, useEffect, useRef, useState } from 'react';
import { Crosshair, PanelLeftClose, PanelLeftOpen, X } from 'lucide-react';
import { Button } from '../ui/Button';
import { CollapsibleSection } from '../ui/Collapsible';
import { useAppStore } from '../../lib/state/store';
import { PathologySlidePicker } from './PathologySlidePicker';
import { PathologyModelPicker } from './PathologyModelPicker';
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

interface Props {
  sidebarWidth: number;
  sidebarCollapsed: boolean;
  onToggleSidebar(): void;
}

/** Pathology mode: OpenSeadragon viewer for non-DICOM slides, tile-based
 *  ONNX inference, SAM, measurement and export. */
export function PathologyShell({ sidebarWidth, sidebarCollapsed, onToggleSidebar }: Props) {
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
  const [exportOpen, setExportOpen] = useState(false);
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
      setExportOpen(true);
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
    [viewer]
  );

  const handleModelLoaded = useCallback((m: PathologyModelRecord) => {
    setModel(m);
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

  return (
    <main aria-label="Pathology" data-view="pathology" tabIndex={-1} className="flex min-h-0 flex-1 outline-none">
      <aside
        className={
          sidebarCollapsed
            ? 'hidden'
            : 'flex min-h-0 shrink-0 flex-col overflow-y-auto border-r border-line bg-panel'
        }
        style={sidebarCollapsed ? undefined : { width: sidebarWidth }}
        aria-label="Pathology controls"
      >
        {errors.length > 0 ? (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-sm border border-line p-2 text-body-sm text-danger"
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

        <CollapsibleSection title="Slide" defaultOpen>
          <PathologySlidePicker onPicked={handleSlide} onError={setError} current={slide} />
          {display ? (
            <DisplayWindowControls
              auto={display.auto}
              current={display.current}
              onApply={handleDisplayRange}
            />
          ) : null}
        </CollapsibleSection>

        <CollapsibleSection title="Examples" defaultOpen={!slide}>
          <PathologyExamplesPanel
            onSlide={handleSlide}
            onModel={handleModelLoaded}
            onError={setError}
          />
        </CollapsibleSection>

        <CollapsibleSection title="Model" defaultOpen>
          <PathologyModelPicker onLoaded={handleModelLoaded} current={model} />
        </CollapsibleSection>

        <CollapsibleSection title="Inference" defaultOpen>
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
        </CollapsibleSection>

        <CollapsibleSection title="SAM" defaultOpen={false}>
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
        </CollapsibleSection>

        <CollapsibleSection title="Tools" defaultOpen>
          <PathologyTools
            viewer={viewer}
            enabled={!!slide}
            dragMode={dragMode}
            onDragMode={handleDragMode}
            brushLabel={brushLabel}
            onBrushLabel={handleBrushLabel}
            brushRadius={brushRadius}
            onBrushRadius={handleBrushRadius}
          />
        </CollapsibleSection>

        <CollapsibleSection title="Export" open={exportOpen} onOpenChange={setExportOpen}>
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
        </CollapsibleSection>

        <CollapsibleSection title="Slide info" defaultOpen={false}>
          <SlideInfo meta={meta} mpp={mpp} />
        </CollapsibleSection>
      </aside>

      <section className="dark relative flex-1 min-h-0 min-w-0 bg-viewer text-fg" aria-label="Whole-slide viewer">
        <Button
          variant="ghost"
          size="sm"
          onClick={onToggleSidebar}
          aria-label={sidebarCollapsed ? 'Show sidebar' : 'Hide sidebar'}
          title={sidebarCollapsed ? 'Show sidebar' : 'Hide sidebar'}
          className="absolute left-2 top-2 z-30 h-7 w-7 rounded-sm border border-line bg-viewer p-0 text-muted backdrop-blur hover:bg-viewer"
        >
          {sidebarCollapsed ? (
            <PanelLeftOpen className="h-3.5 w-3.5" />
          ) : (
            <PanelLeftClose className="h-3.5 w-3.5" />
          )}
        </Button>
        <PathologyViewer ref={viewerRef} />

        {samLoaded && slide ? (
          <PathologySamOverlay
            viewerRef={viewerRef}
            mode={samMode}
            onSetRoi={handleSetRoi}
            roi={samRoi}
          />
        ) : null}

        {meta && (
          <div
            className="pointer-events-none absolute left-11 top-2 z-20 max-w-[60%] rounded-sm border border-line bg-viewer px-2.5 py-1.5 text-caption text-muted backdrop-blur"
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

        {probe && meta && (
          <div
            className="pointer-events-none absolute right-2 top-2 z-20 flex items-center gap-2 rounded-sm border border-line bg-viewer px-2.5 py-1.5 text-caption text-muted backdrop-blur"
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

        {measurement && (
          <div
            className="pointer-events-none absolute bottom-2 left-2 z-20 rounded-sm border border-line 0/15 px-2.5 py-1.5 text-caption text-warning backdrop-blur"
            role="status"
            aria-label="Distance measurement"
          >
            {formatLength(measurement)}
          </div>
        )}

        {!slide && (
          <div className="pointer-events-none absolute inset-0 grid place-items-center">
            <EmptyState title="No slide open">
              Open an OME-TIFF, TIFF, SVS, NDPI, PNG or JPEG from the Slide section, or load the synthetic
              H&amp;E example. Slides and models stay on this device.
            </EmptyState>
          </div>
        )}
      </section>
    </main>
  );
}

function SlideInfo({ meta, mpp }: { meta: SlideMetadata | null; mpp: SlideCalibration | null }) {
  if (!meta) {
    return (
      <div className="text-body-sm text-muted">
        Load a slide to see its pyramid and calibration.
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
