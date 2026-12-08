import { useCallback, useState, useSyncExternalStore } from 'react';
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
import { ActionButton, Button } from '../ui/Button';
import { Progress } from '../ui/Progress';
import { summarizePathologyRun, type PathologySummary } from '../../lib/ui/pathology-summary';
import { appendAudit } from '../../lib/fs/audit';
import { watchWorker } from '../../lib/diagnostics/crash-log';
import { offlineExplanation } from '../../lib/offline/assets';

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

/**
 * One pathology run at a time. Kept outside the component so a second click,
 * or a panel mounted again while a run is going, cannot start another worker.
 */
let runInFlight = false;
const runListeners = new Set<() => void>();
function setRunInFlight(v: boolean) {
  runInFlight = v;
  runListeners.forEach((l) => l());
}
function subscribeRun(l: () => void) {
  runListeners.add(l);
  return () => {
    runListeners.delete(l);
  };
}
const getRunInFlight = () => runInFlight;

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
  const active = useSyncExternalStore(subscribeRun, getRunInFlight);
  const [progress, setProgress] = useState<PathologyInferenceProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [summary, setSummary] = useState<PathologySummary | null>(null);

  const ready = !!slide && !!model && !!meta && !!mpp && !active;
  const reason = !slide
    ? 'Open a slide first.'
    : !model
      ? 'Load a model first.'
      : !meta || !mpp
        ? 'Set the scan resolution first.'
        : undefined;

  const run = useCallback(
    async (roi: PathologyROI) => {
      if (!slide || !model || !mpp || runInFlight) return;
      // Recorded with the result: the calibration may change later.
      const calibration = { ...mpp };
      const displayRange = getDisplayRange();
      setError(null);
      setSummary(null);
      setProgress(null);
      setRunInFlight(true);
      const worker = watchWorker(new Worker(new URL('../../workers/pathology-inference.worker.ts', import.meta.url), { type: 'module' }), 'pathology-inference');
      const api = Comlink.wrap<PathologyInferenceApi>(worker);
      const startedAt = performance.now();
      try {
        const out = await api.run(
          {
            slideBytes: slide.bytes,
            slideName: slide.name,
            ...(slide.files ? { slideFiles: slide.files } : {}),
            modelBytes: model.bytes,
            manifest: model.manifest,
            roi,
            ...(calibration.source !== 'file' ? { mppOverride: calibration.x } : {}),
            ...(displayRange ? { displayRange } : {}),
          },
          Comlink.proxy(setProgress)
        );
        onResult({ ...out, calibration }, model);
        const o = model.manifest.output;
        setSummary(summarizePathologyRun(out, o.type === 'heatmap' ? o.label : o.labels));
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
        // Offline before the model runtime was downloaded: one plain sentence.
        const offline = await offlineExplanation(e);
        setError(offline ?? `Inference failed: ${(e as Error).message}`);
      } finally {
        setRunInFlight(false);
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
    <div className="space-y-2 text-body-sm">
      {meta && !mpp ? <MppInput onApply={onManualMpp} /> : null}

      <div className="grid grid-cols-1 gap-1.5">
        <ActionButton
          variant="primary"
          onClick={runFull}
          disabled={!ready}
          reason={active ? undefined : reason}
          className="w-full gap-1.5"
          wrapperClassName="flex-col items-stretch"
        >
          {active ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Play className="h-3.5 w-3.5" />
          )}
          Run on whole slide
        </ActionButton>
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
          <div className="text-caption text-muted">
            {progress ? STAGE_LABEL[progress.stage] : 'Starting'}
            {progress?.stage === 'inference' ? ` · ${(progress.fraction * 100).toFixed(0)}%` : ''}
          </div>
          <Progress value={Math.max(0, Math.min(100, (progress?.fraction ?? 0) * 100))} />
        </div>
      ) : null}

      {summary && !active ? <RunSummary summary={summary} /> : null}

      {error ? (
        <div role="alert" className="rounded-sm border border-line p-2 text-danger">
          {error}
        </div>
      ) : null}
    </div>
  );
}

/** What the last run found, shown under the run buttons. */
function RunSummary({ summary }: { summary: PathologySummary }) {
  const shown = summary.rows.slice(0, 8);
  return (
    <section aria-label="Last run" className="space-y-1.5 rounded-sm border border-line p-2">
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="text-body-sm font-medium text-fg">Last run</h3>
        <span className="text-caption text-muted tabular-nums">{summary.duration}</span>
      </div>
      <p className="text-caption text-muted">{summary.headline}</p>
      <table className="w-full table-fixed text-body-sm">
        <caption className="sr-only">Result by class</caption>
        <tbody>
          {shown.map((r) => (
            <tr key={r.label} className="border-t border-line first:border-t-0">
              <th scope="row" className="truncate py-1 pr-2 text-left font-normal text-fg" title={r.label}>
                {r.label}
              </th>
              <td className="w-24 py-1 text-right font-mono text-caption tabular-nums text-fg">{r.value}</td>
              <td className="w-10 py-1 text-right font-mono text-caption tabular-nums text-muted">
                {summary.kind === 'heatmap' ? '' : `${Math.round(r.share * 100)}%`}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {summary.rows.length > shown.length ? (
        <p className="text-caption text-muted">
          {summary.rows.length - shown.length} more in the Result JSON export.
        </p>
      ) : null}
    </section>
  );
}

/** Scan resolution entry for slides without calibration (PNG, JPEG,
 *  stripped TIFFs). Applies to inference and the ruler. */
function MppInput({ onApply }: { onApply(mpp: number): void }) {
  const [draft, setDraft] = useState('0.5');
  const value = Number(draft);
  const valid = Number.isFinite(value) && value >= 0.05 && value <= 20;
  return (
    <div className="space-y-1.5 rounded-sm border border-line p-2 text-warning">
      <div>
        This slide has no scan resolution. Models and the ruler need it. Typical values: 0.25 µm/px
        (40×), 0.5 (20×), 1.0 (10×).
      </div>
      <div className="flex items-center gap-1.5">
        <label htmlFor="pathology-mpp" className="text-caption font-medium">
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
          className="w-20 rounded-sm border border-line-control bg-raised px-1.5 py-0.5 font-mono text-caption tabular-nums focus:border-muted"
        />
        <span className="text-caption">µm/px</span>
        <Button
          size="sm"
          variant="outline"
          disabled={!valid}
          onClick={() => onApply(value)}
          className="ml-auto h-6 text-caption"
        >
          Apply
        </Button>
      </div>
    </div>
  );
}
