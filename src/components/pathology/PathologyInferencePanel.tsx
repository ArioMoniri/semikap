import { useCallback, useState } from 'react';
import * as Comlink from 'comlink';
import { Play, Loader2, ScanSearch } from 'lucide-react';
import type {
  PathologyInferenceApi,
  PathologyInferenceProgress,
} from '../../workers/pathology-inference.worker';
import type {
  DisplayRange,
  PathologyROI,
  PathologyRunOutput,
  PickedSlide,
  SlideMetadata,
} from '../../types';
import type { PathologyModelRecord } from '../../lib/pathology/model-record';
import type { SlideCalibration } from './PathologyShell';
import { Button } from '../ui/Button';
import { Progress } from '../ui/Progress';
import { appendAudit } from '../../lib/fs/audit';

interface Props {
  slide: PickedSlide | null;
  meta: SlideMetadata | null;
  mpp: SlideCalibration | null;
  model: PathologyModelRecord | null;
  onManualMpp(mpp: number): void;
  /** Level-0 rectangle currently on screen. */
  getVisibleRegion(): PathologyROI | null;
  /** Display window on screen, for slides with more than 8 bits per sample. */
  getDisplayRange(): DisplayRange | null;
  onResult(out: PathologyRunOutput, model: PathologyModelRecord): void;
}

const STAGE_LABEL: Record<string, string> = {
  'opening-slide': 'Opening slide',
  'loading-model': 'Loading model',
  inference: 'Running patches',
  done: 'Done',
};

export function PathologyInferencePanel({
  slide,
  meta,
  mpp,
  model,
  onManualMpp,
  getVisibleRegion,
  getDisplayRange,
  onResult,
}: Props) {
  const [active, setActive] = useState(false);
  const [progress, setProgress] = useState<PathologyInferenceProgress | null>(null);
  const [error, setError] = useState<string | null>(null);

  const ready = !!slide && !!model && !!meta && !!mpp && !active;

  const run = useCallback(
    async (roi: PathologyROI) => {
      if (!slide || !model || !mpp) return;
      // Recorded with the result: the calibration may change later.
      const calibration = { ...mpp };
      const displayRange = getDisplayRange();
      setError(null);
      setActive(true);
      setProgress(null);
      const worker = new Worker(
        new URL('../../workers/pathology-inference.worker.ts', import.meta.url),
        { type: 'module' }
      );
      const api = Comlink.wrap<PathologyInferenceApi>(worker);
      const startedAt = performance.now();
      try {
        const out = await api.run(
          {
            slideBytes: slide.bytes,
            slideName: slide.name,
            modelBytes: model.bytes,
            manifest: model.manifest,
            roi,
            ...(calibration.source !== 'file' ? { mppOverride: calibration.x } : {}),
            ...(displayRange ? { displayRange } : {}),
          },
          Comlink.proxy(setProgress)
        );
        onResult({ ...out, calibration }, model);
        void appendAudit({
          kind: 'inference',
          message: `Pathology inference completed (${out.kind})`,
          details: {
            slide: slide.name,
            model: model.manifest.name,
            modelHash: model.hash,
            roi,
            slideMpp: calibration.x,
            mppSource: calibration.source,
            provider: out.provider,
            durationMs: Math.round(performance.now() - startedAt),
          },
        });
      } catch (e) {
        setError((e as Error).message);
      } finally {
        setActive(false);
        worker.terminate();
      }
    },
    [slide, model, mpp, onResult, getDisplayRange]
  );

  const runFull = useCallback(() => {
    if (meta) void run({ x: 0, y: 0, width: meta.width, height: meta.height });
  }, [meta, run]);

  const runVisible = useCallback(() => {
    const roi = getVisibleRegion();
    if (roi) void run(roi);
    else setError('The slide is not in view. Fit the slide and try again.');
  }, [getVisibleRegion, run]);

  return (
    <div className="space-y-2 text-xs">
      {!slide || !model ? (
        <p className="text-slate-500 dark:text-slate-400">
          {!slide ? 'Load a slide' : 'Load a model'} to run inference.
        </p>
      ) : null}

      {meta && !mpp ? <MppInput onApply={onManualMpp} /> : null}

      <div className="grid grid-cols-2 gap-1.5">
        <Button size="sm" onClick={runFull} disabled={!ready} className="gap-1.5">
          {active ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Play className="h-3.5 w-3.5" />
          )}
          Run on whole slide
        </Button>
        <Button
          size="sm"
          variant="outline"
          onClick={runVisible}
          disabled={!ready}
          className="gap-1.5"
        >
          <ScanSearch className="h-3.5 w-3.5" />
          Run on visible area
        </Button>
      </div>

      {active ? (
        <div className="space-y-1" role="status" aria-label="Inference progress">
          <div className="text-[11px] text-slate-500">
            {progress ? STAGE_LABEL[progress.stage] : 'Starting'}
            {progress?.stage === 'inference' ? ` · ${(progress.fraction * 100).toFixed(0)}%` : ''}
          </div>
          <Progress value={Math.max(0, Math.min(100, (progress?.fraction ?? 0) * 100))} />
        </div>
      ) : null}

      {error ? (
        <div role="alert" className="rounded-md border border-red-200 bg-red-50 p-2 text-red-700">
          Inference failed: {error}
        </div>
      ) : null}
    </div>
  );
}

/** Scan resolution entry for slides without calibration (PNG, JPEG,
 *  stripped TIFFs). Applies to inference and the ruler. */
function MppInput({ onApply }: { onApply(mpp: number): void }) {
  const [draft, setDraft] = useState('0.5');
  const value = Number(draft);
  const valid = Number.isFinite(value) && value >= 0.05 && value <= 20;
  return (
    <div className="space-y-1.5 rounded-md border border-amber-200 bg-amber-50 p-2 text-amber-900 dark:border-amber-900/40 dark:bg-amber-900/20 dark:text-amber-200">
      <div>
        This slide has no scan resolution. Models and the ruler need it. Typical values: 0.25 µm/px
        (40×), 0.5 (20×), 1.0 (10×).
      </div>
      <div className="flex items-center gap-1.5">
        <label htmlFor="pathology-mpp" className="text-[11px] font-medium">
          Resolution
        </label>
        <input
          id="pathology-mpp"
          type="number"
          min={0.05}
          max={20}
          step={0.01}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          className="w-20 rounded border border-amber-300 bg-white px-1.5 py-0.5 font-mono text-[11px] tabular-nums focus:border-tamias-accent focus:outline-none dark:border-amber-900/40 dark:bg-slate-900"
        />
        <span className="text-[11px]">µm/px</span>
        <Button
          size="sm"
          variant="outline"
          disabled={!valid}
          onClick={() => onApply(value)}
          className="ml-auto h-6 text-[11px]"
        >
          Apply
        </Button>
      </div>
    </div>
  );
}
