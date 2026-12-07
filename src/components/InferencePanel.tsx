import { useCallback } from 'react';
import * as Comlink from 'comlink';
import { Play, Loader2 } from 'lucide-react';
import { useAppStore } from '../lib/state/store';
import type { InferenceApi, InferenceProgressEvent } from '../workers/inference.worker';
import { Card, CardContent, CardHeader, CardTitle } from './ui/Card';
import { Button } from './ui/Button';
import { Progress } from './ui/Progress';
import { Badge } from './ui/Badge';
import { appendAudit } from '../lib/fs/audit';
import { useSmoothedProgress, useThrottledBusy } from '../lib/ui/useThrottledBusy';
import { ohifBridge } from '../lib/ohif/instance';
import { resampleLabelsToGeometry, segmentSpecsFromManifest } from '../lib/ohif/bridge-core';
import { geometryToAffine } from '../lib/ohif/geometry';
import { ensureStudyDisplayed, sourceVolumeFor } from '../lib/ohif/session';
import { lpsAffineToRas, modelInput } from '../lib/inference/orientation';

/**
 * Runs the loaded model on the series shown in OHIF and writes the label map
 * back as an OHIF segmentation, where it can be edited with OHIF's tools.
 *
 * Input voxel order follows the manifest's `orientation`: `native` feeds a
 * local NIfTI / NRRD in its own file order (DICOM / IDC: OHIF's order); an
 * axis code such as RAS reorients first. The output is mapped back onto
 * OHIF's display grid exactly (src/lib/inference/orientation.ts).
 */
export function InferencePanel() {
  const volume = useAppStore((s) => s.volume);
  const model = useAppStore((s) => s.model);
  const progress = useAppStore((s) => s.progress);
  const setProgress = useAppStore((s) => s.setProgress);
  const setResult = useAppStore((s) => s.setResult);
  const pushError = useAppStore((s) => s.pushError);

  const ready = !!volume && !!model && !progress.active;

  /**
   * v0.8.1 — smooth out the progress bar so fast inferences (cached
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
   * v0.8.3 — smooth the progress fraction so multi-stage inferences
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
    setRunMeta(null);
    setProgress({ active: true, stage: 'starting', fraction: 0 });
    const worker = new Worker(
      new URL('../workers/inference.worker.ts', import.meta.url),
      { type: 'module' }
    );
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
      setRunMeta({ provider: res.provider, attempted: res.attempted, startedAt });
      // Model grid → OHIF display grid (a permutation / flip: exact).
      const labels = resampleLabelsToGeometry({ labels: res.mask, dims: res.dims, affineRas: input.affineRas }, display);
      const segmentationId = await ohifBridge.writeLabelmap({
        labels,
        dims: display.dims,
        name: `${model.manifest.name} output`,
        segments: segmentSpecsFromManifest(model.manifest, res.labelCounts),
        displaySetInstanceUID: shown.displaySetInstanceUID,
      });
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
        message: `via ${res.provider} (${(res.elapsedMs / 1000).toFixed(1)}s), input ${input.axes}${
          model.manifest.orientation === 'native' || !model.manifest.orientation ? ' (native)' : ''
        }`,
      });
    } catch (e) {
      const err = e as Error;
      const msg = err.message;
      const stack = err.stack;
      const opts = stack !== undefined ? { stack } : undefined;
      pushError(`Inference failed: ${msg}`, opts);
      setProgress({ active: false, stage: 'error', fraction: 0 });
      void appendAudit({
        kind: 'app-error',
        message: `Inference failed: ${msg}`,
        details: { model: model.manifest.name, modelHash: model.hash, stack },
      });
    } finally {
      worker.terminate();
    }
  }, [volume, model, setProgress, setResult, setRunMeta, pushError]);

  // v0.8.3 — render the SMOOTHED fraction (monotonic, sticky-determinate),
  // not the raw per-stage value, so the bar can only fill upward across
  // the run.
  const pct = smoothed.fraction >= 0 ? Math.round(smoothed.fraction * 100) : 0;

  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between space-y-0">
        <CardTitle>Run inference</CardTitle>
        <Button variant="ink" size="sm" disabled={!ready} onClick={handleRun} className="gap-1.5">
          {progress.active ? (
            <>
              <Loader2 className="h-3.5 w-3.5 animate-spin" /> Running
            </>
          ) : (
            <>
              <Play className="h-3.5 w-3.5" /> Run
            </>
          )}
        </Button>
      </CardHeader>
      <CardContent className="space-y-2">
        {/*
          v0.8.1 — render the progress bar based on `showBar` (throttled),
          not `progress.active` (raw). When the inference completes within
          the show-delay window, the bar never mounts and the user sees
          a clean transition straight to the success badge — no flash.
          When the bar IS shown, it renders at the latest fraction (which
          is 1.0 once active flips false with stage='done') so the user
          watches the bar fill to 100% before the hide-delay fires.
        */}
        {showBar ? (
          <>
            <div className="text-xs text-slate-500">
              {progress.stage}
              {progress.message ? ` · ${progress.message}` : ''}
            </div>
            {smoothed.hasDeterminate ? (
              <Progress value={pct} />
            ) : (
              <div className="h-2 w-full animate-pulse rounded-full bg-slate-200" />
            )}
          </>
        ) : progress.message ? (
          <Badge variant="ok">{progress.stage} · {progress.message}</Badge>
        ) : (
          <div className="text-xs text-slate-500">
            Load an image and a model to enable.
          </div>
        )}
        {volume?.spacingWarning && (
          <p role="note" className="rounded border border-amber-300 bg-amber-50 px-2 py-1 text-xs text-amber-900">
            {volume.spacingWarning}
          </p>
        )}
      </CardContent>
    </Card>
  );
}
