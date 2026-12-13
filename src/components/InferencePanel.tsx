import { useCallback, useEffect, useRef, useState } from 'react';
import * as Comlink from 'comlink';
import { Play, Loader2 } from 'lucide-react';
import { useAppStore } from '../lib/state/store';
import type { InferenceApi, InferenceProgressEvent } from '../workers/inference.worker';
import { Button } from './ui/Button';
import { Progress } from './ui/Progress';
import { EmptyState } from './ui/EmptyState';
import { InlineMessage, Section } from './ui/Panel';
import { appendAudit } from '../lib/fs/audit';
import { useSmoothedProgress, useThrottledBusy } from '../lib/ui/useThrottledBusy';
import { ohifBridge } from '../lib/ohif/instance';
import { resampleLabelsToGeometry, segmentSpecsFromManifest } from '../lib/ohif/bridge-core';
import { geometryToAffine } from '../lib/ohif/geometry';
import { ensureStudyDisplayed, sourceVolumeFor } from '../lib/ohif/session';
import { lpsAffineToRas, modelInput } from '../lib/inference/orientation';
import { watchWorker } from '../lib/diagnostics/crash-log';
import { useLabelSchemaStore } from '../lib/labels/store';
import { schemaSegments } from '../lib/labels/schema';
import { logRun } from '../lib/benchmark/runtime-log';
import { useBenchmarkStore } from '../lib/state/benchmarkStore';
import { ensureBundledModel, bundledStudy } from '../lib/fs/bundled-examples';
import { openLocalFiles } from '../lib/ohif/session';
import { RUN_MODEL_EVENT } from '../lib/ui/commands';
import { offlineExplanation } from '../lib/offline/assets';
import { holdFocus } from '../lib/ui/focus';
import { getEntry } from '../lib/registry/registry';

/** Said when a model whose check found problems fails to run. */
const MODEL_PROBLEMS_FAILED = 'This model could not be started. Library › Details lists the problems found.';

/**
 * Runs the loaded model on the series shown in OHIF and writes the label map
 * back as an OHIF segmentation, where it can be edited with OHIF's tools.
 *
 * Input voxel order follows the manifest's `orientation`: `native` feeds a
 * local NIfTI / NRRD in its own file order (DICOM / IDC: OHIF's order); an
 * axis code such as RAS reorients first. The output is mapped back onto
 * OHIF's display grid exactly (src/lib/inference/orientation.ts).
 */
interface Props {
  /** Switches the left panel to the Open step. */
  onOpenData?(): void;
}

export function InferencePanel({ onOpenData }: Props = {}) {
  const volume = useAppStore((s) => s.volume);
  const model = useAppStore((s) => s.model);
  const progress = useAppStore((s) => s.progress);
  const setProgress = useAppStore((s) => s.setProgress);
  const setResult = useAppStore((s) => s.setResult);
  const pushError = useAppStore((s) => s.pushError);
  const backend = useAppStore((s) => s.backend);
  const profileId = useBenchmarkStore((s) => s.currentProfileId);

  const ready = !!volume && !!model && !progress.active;

  /**
   * Smooth out the progress bar so fast inferences (cached
   * WebGPU encode, small model) don't flash the bar on screen for
   * <100 ms. The hook only renders the bar after `active` has stayed
   * true for 150 ms, and once shown keeps it on screen for 400 ms
   * after `active` flips back to false. The result: sub-150 ms
   * inferences feel instant (no spinner at all), and the longer
   * runs end with the bar visibly filling to 100% before yielding
   * to the success badge.
   *
   * The `ready` flag above still uses `progress.active` directly so
   * the Run button stays disabled for the actual duration of work,
   * not the throttled visible window.
   */
  const showBar = useThrottledBusy(progress.active);
  /**
   * Smooth the progress fraction so multi-stage inferences
   * (preprocess → infer → postprocess) appear as a single monotonic
   * 0→100 fill instead of N separate fills. Also sticky-determinate
   * so an intermediate stage without a Content-Length doesn't yank
   * the bar style back to indeterminate (causing the
   * `<Progress>` ↔ `<animate-pulse>` flash). See
   * `useSmoothedProgress` JSDoc for the underlying issue.
   */
  const smoothed = useSmoothedProgress(progress.active, progress.fraction);

  const setRunMeta = useAppStore((s) => s.setRunMeta);

  const handleRun = useCallback(async () => {
    if (!volume || !model) return;
    const startedAt = new Date().toISOString();
    const t0 = performance.now();
    let readMs: number | undefined;
    setRunMeta(null);
    setProgress({ active: true, stage: 'starting', fraction: 0 });
    const worker = watchWorker(new Worker(new URL('../workers/inference.worker.ts', import.meta.url), { type: 'module' }), 'inference');
    const api = Comlink.wrap<InferenceApi>(worker);
    try {
      const onProgress = Comlink.proxy((e: InferenceProgressEvent) => {
        const p: { active: boolean; stage: string; fraction: number; message?: string } = {
          active: e.stage !== 'done',
          stage: e.stage,
          fraction: e.fraction,
        };
        if (e.message !== undefined) p.message = e.message;
        setProgress(p);
      });
      setProgress({ active: true, stage: 'reading image', fraction: -1 });
      // Re-resolves the series if OHIF reloaded, or reopens the study.
      const shown = await ensureStudyDisplayed();
      const display = await ohifBridge.displaySetGeometry(shown.displaySetInstanceUID);
      const local = sourceVolumeFor(shown.seriesInstanceUID);
      const source = local ?? (await ohifBridge.getVolume(shown.displaySetInstanceUID));
      const input = modelInput(
        { voxels: source.voxels, dims: source.dims, affineRas: local ? local.affineRas : lpsAffineToRas(geometryToAffine(display)) },
        model.manifest.orientation ?? 'native'
      );
      readMs = performance.now() - t0;
      const res = await api.run(
        {
          voxels: input.voxels,
          dims: input.dims,
          spacing: input.spacing,
          origin: input.origin,
          modelBytes: model.bytes,
          manifest: model.manifest,
        },
        onProgress
      );
      const tRender = performance.now();
      // Model grid → OHIF display grid (a permutation / flip: exact).
      const labels = resampleLabelsToGeometry({ labels: res.mask, dims: res.dims, affineRas: input.affineRas }, display);
      // Under a label schema the viewer shows the schema's values, names and
      // colours; the result kept for scoring stays in the model's own values.
      const schema = useLabelSchemaStore.getState().schema;
      const onViewer = schema
        ? schemaSegments(labels, model.manifest.output.labels, schema, model.manifest.output.colors)
        : { labels, segments: segmentSpecsFromManifest(model.manifest, res.labelCounts) };
      const segmentationId = await ohifBridge.writeLabelmap({
        labels: onViewer.labels,
        dims: display.dims,
        name: `${model.manifest.name} output`,
        algorithm: { name: model.manifest.name, version: model.manifest.version },
        segments: onViewer.segments,
        displaySetInstanceUID: shown.displaySetInstanceUID,
      });
      const tDone = performance.now();
      const timings = { readMs, ...res.timings, renderMs: tDone - tRender, totalMs: tDone - t0 };
      setRunMeta({ provider: res.provider, attempted: res.attempted, startedAt, timings });
      if (profileId) {
        void logRun(profileId, backend, {
          at: startedAt,
          model: { name: model.manifest.name, version: model.manifest.version, sha256: model.hash },
          ok: true,
          provider: res.provider,
          attempted: res.attempted,
          timings,
          voxels: input.dims[0] * input.dims[1] * input.dims[2],
        });
      }
      setResult({
        mask: Uint8Array.from(labels, (v) => Math.min(v, 255)),
        dims: display.dims,
        spacing: display.spacing,
        origin: shown.meta.origin,
        labelCounts: res.labelCounts,
        elapsedMs: res.elapsedMs,
        segmentationId,
      });
      setProgress({
        active: false,
        stage: 'done',
        fraction: 1,
        message: `on ${res.provider} in ${(res.elapsedMs / 1000).toFixed(1)} s · input ${input.axes}${
          model.manifest.orientation === 'native' || !model.manifest.orientation ? ' (native)' : ''
        }`,
      });
    } catch (e) {
      const err = e as Error;
      const msg = err.message;
      const stack = err.stack;
      const opts = stack !== undefined ? { stack } : undefined;
      // Offline before the model runtime (or viewer) was downloaded: one plain sentence.
      const offline = await offlineExplanation(e);
      // A model added although its check found problems ("Add anyway"): say so plainly; the provider's error stays under Details.
      const entry = profileId ? getEntry(profileId, model.hash) : null;
      const flagged = !!entry && (!entry.validation.ok || entry.validation.errorCount > 0);
      if (offline) pushError(offline);
      else if (flagged) pushError(MODEL_PROBLEMS_FAILED, { stack: `Inference failed: ${msg}${stack ? `\n${stack}` : ''}` });
      else pushError(`Inference failed: ${msg}`, opts);
      if (profileId) {
        void logRun(profileId, backend, {
          at: startedAt,
          model: { name: model.manifest.name, version: model.manifest.version, sha256: model.hash },
          ok: false,
          error: msg,
          provider: model.manifest.preferredEP ?? 'auto',
          timings: { ...(readMs !== undefined ? { readMs } : {}), totalMs: performance.now() - t0 },
        });
      }
      setProgress({ active: false, stage: 'error', fraction: 0 });
      void appendAudit({
        kind: 'app-error',
        message: `Inference failed: ${msg}`,
        details: { model: model.manifest.name, modelHash: model.hash, stack },
      });
    } finally {
      worker.terminate();
    }
  }, [volume, model, setProgress, setResult, setRunMeta, pushError, backend, profileId]);

  // "Run the example model" (Examples panel): run once the model it loaded
  // has reached this panel. Ignored unless a study and a model are there.
  const [runRequested, setRunRequested] = useState(false);
  useEffect(() => {
    const onRun = () => {
      const s = useAppStore.getState();
      if (s.volume && s.model && !s.progress.active) setRunRequested(true);
    };
    window.addEventListener(RUN_MODEL_EVENT, onRun);
    return () => window.removeEventListener(RUN_MODEL_EVENT, onRun);
  }, []);
  useEffect(() => {
    if (!runRequested || !ready) return;
    setRunRequested(false);
    void handleRun();
  }, [runRequested, ready, handleRun]);

  // "Try with example data": the example study that comes with the app when
  // no study is open, and its model when no model is loaded.
  const runButton = useRef<HTMLButtonElement>(null);
  const loadExample = useCallback(async () => {
    if (!useAppStore.getState().volume) {
      const warnings = await openLocalFiles([await bundledStudy()]);
      for (const w of warnings) pushError(w, { kind: 'study' });
      if (!useAppStore.getState().volume) throw new Error('the example scan did not open.');
    }
    if (!useAppStore.getState().model) await ensureBundledModel(() => useAppStore.getState().model, useAppStore.getState().setModel);
    // Opening a study puts focus in the viewer; the next step is Run.
    holdFocus(() => runButton.current);
  }, [pushError]);

  // Render the smoothed fraction (monotonic, sticky-determinate), not the
  // raw per-stage value, so the bar only fills upward across the run.
  const pct = smoothed.fraction >= 0 ? Math.round(smoothed.fraction * 100) : 0;
  const finished = !showBar && progress.stage === 'done' && !!progress.message;

  return (
    <Section title="Run">
      {!volume || !model ? (
        <EmptyState
          compact
          title={!volume ? 'No series open' : 'No model loaded'}
          actions={
            !volume && onOpenData ? (
              <Button size="sm" onClick={onOpenData}>
                Open a series
              </Button>
            ) : undefined
          }
          example={{
            label: volume ? 'Use the example model' : undefined,
            onLoad: loadExample,
            focusTarget: () => runButton.current,
          }}
        >
          {!volume
            ? 'Open a series in the Open step, then choose a model above.'
            : 'Choose a model above, or add one to Library.'}
        </EmptyState>
      ) : (
        <Button
          ref={runButton}
          variant="primary"
          className="w-full"
          disabled={!ready}
          onClick={() => void handleRun()}
        >
          {progress.active ? (
            <>
              <Loader2 className="animate-spin" /> Running
            </>
          ) : (
            <>
              <Play /> Run model on this series
            </>
          )}
        </Button>
      )}
      {/*
        The bar mounts from `showBar` (throttled), not `progress.active`:
        runs that finish inside the show delay never flash a bar.
      */}
      {showBar && (
        <div className="space-y-1" role="status" aria-live="polite">
          <div className="flex justify-between text-caption text-muted">
            <span className="first-letter:uppercase">{progress.stage}</span>
            {smoothed.hasDeterminate && <span className="tabular-nums">{pct}%</span>}
          </div>
          <Progress value={smoothed.hasDeterminate ? pct : undefined} />
          {progress.message && <div className="truncate text-caption text-subtle">{progress.message}</div>}
        </div>
      )}
      {finished && (
        <InlineMessage tone="success" role="status">
          Finished {progress.message}
        </InlineMessage>
      )}
      {volume?.spacingWarning && (
        <InlineMessage tone="warning" role="note">
          {volume.spacingWarning}
        </InlineMessage>
      )}
    </Section>
  );
}
