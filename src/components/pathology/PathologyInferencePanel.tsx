import { forwardRef, useCallback, useEffect, useImperativeHandle, useState } from 'react';
import * as Comlink from 'comlink';
import { Play, Loader2, ScanSearch } from 'lucide-react';
import type { PathologyInferenceApi, PathologyInferenceProgress } from '../../workers/pathology-inference.worker';
import type {
  DisplayRange,
  PathologyROI,
  PathologyRunOutput,
  PickedSlide,
  MppIgnored,
  SlideMetadata,
  StackView,
} from '../../types';
import { isPlausibleMpp, PLAUSIBLE_MPP } from '../../types';
import { mppIgnoredText, mppSourceText } from '../../lib/pathology/mpp-source';
import { cn } from '../../lib/ui/cn';
import { allowedDicomwebServers } from '../../lib/pathology/dicomweb/servers';
import type { PathologyModelRecord } from '../../lib/pathology/model-record';
import type { SlideCalibration } from './PathologyShell';
import { ActionButton, Button } from '../ui/Button';
import { Progress } from '../ui/Progress';
import { summarizePathologyRun, type PathologySummary } from '../../lib/ui/pathology-summary';
import { appendAudit } from '../../lib/fs/audit';
import { isBundledSlide } from '../../lib/fs/bundled-examples';
import { pathologyRunAudit } from '../../lib/pathology/neutral-name';
import { slideStackRefusal } from '../../lib/pathology/slide-stack';
import { watchWorker } from '../../lib/diagnostics/crash-log';
import { offlineExplanation } from '../../lib/offline/assets';
import { InlineMessage } from '../ui/Panel';
import { pathologyRun, pathologyRunError, runOnSlide, setPathologyRun, usePathologyRun } from './run-state';

interface Props {
  slide: PickedSlide | null;
  meta: SlideMetadata | null;
  mpp: SlideCalibration | null;
  model: PathologyModelRecord | null;
  onManualMpp(mpp: number): void;
  /** SHA-256 of the slide file, computed in the background on open. */
  slideHash: Promise<string> | null;
  /** Level-0 rectangle currently on screen. */
  getVisibleRegion(): PathologyROI | null;
  /** Display window on screen, for slides with more than 8 bits per sample. */
  getDisplayRange(): DisplayRange | null;
  /** Channels and focal plane on screen, for slides with several (A1). */
  getStackView?(): StackView | null;
  /** Only for a run on the slide open now (run-state.ts drops any other). */
  onResult(out: PathologyRunOutput, model: PathologyModelRecord): void;
}

const STAGE_LABEL: Record<string, string> = {
  'opening-slide': 'Opening slide',
  'loading-model': 'Loading model',
  inference: 'Running patches',
  done: 'Done',
};

/** What the example's "Next step" button calls (PathologyShell holds the ref). */
export interface PathologyInferenceHandle {
  runWholeSlide(): void;
}

export const PathologyInferencePanel = forwardRef<PathologyInferenceHandle, Props>(function PathologyInferencePanel(
  { slide, meta, mpp, model, onManualMpp, slideHash, getVisibleRegion, getDisplayRange, getStackView, onResult },
  ref
) {
  // One run at a time, shared with the example's "Next step" (run-state.ts).
  const { active, error } = usePathologyRun();
  const [summary, setSummary] = useState<PathologySummary | null>(null);
  // A summary is of the slide it was made on.
  useEffect(() => setSummary(null), [slide]);

  // Several channels or focal planes: only a model that names the one it takes (#284).
  const refusal = meta && model ? slideStackRefusal(meta, model.manifest) : null;
  const ready = !!slide && !!model && !!meta && !!mpp && !refusal && !active;
  const reason = !slide
    ? 'Open a slide first.'
    : !model
      ? 'Load a model first.'
      : !meta || !mpp
        ? 'Set the scan resolution first.'
        : (refusal ?? undefined);

  const run = useCallback(
    async (roi: PathologyROI) => {
      if (!slide || !model || !mpp || pathologyRun().active) return;
      if (refusal) {
        setPathologyRun({ error: refusal });
        return;
      }
      // Recorded with the result: the calibration may change later.
      const calibration = { ...mpp };
      const displayRange = getDisplayRange();
      const stackView = getStackView?.() ?? null;
      setSummary(null);
      setPathologyRun({ active: true, progress: null, error: null });
      const worker = watchWorker(new Worker(new URL('../../workers/pathology-inference.worker.ts', import.meta.url), { type: 'module' }), 'pathology-inference');
      const api = Comlink.wrap<PathologyInferenceApi>(worker);
      // Progress comes on a port of its own, closed when the run ends however it ends.
      const progress = new MessageChannel();
      const startedAt = performance.now();
      let stopped = false;
      try {
        // Stopped as soon as another slide is opened (run-state.ts): the worker ends with it.
        const end = await runOnSlide(
          slide,
          (isLive) => {
            progress.port1.onmessage = (e: MessageEvent<PathologyInferenceProgress>) => {
              if (isLive()) setPathologyRun({ progress: e.data });
            };
            return api.run(
              {
                slideBytes: slide.bytes,
                slideName: slide.name,
                ...(slide.files ? { slideFiles: slide.files } : {}),
                modelBytes: model.bytes,
                manifest: model.manifest,
                roi,
                ...(calibration.source !== 'file' ? { mppOverride: { x: calibration.x, y: calibration.y } } : {}),
                ...(displayRange ? { displayRange } : {}),
                ...(slide.hint.startsWith('dicomweb:') ? { dicomwebServers: allowedDicomwebServers() } : {}),
                ...(stackView ? { stackView } : {}),
              },
              Comlink.transfer(progress.port2, [progress.port2])
            );
          },
          () => worker.terminate(),
          // Offline before the model runtime was downloaded: one plain sentence.
          async (e) => pathologyRunError(await offlineExplanation(e), e)
        );
        stopped = end.kind === 'stopped';
        if (end.kind === 'failed') setPathologyRun({ error: end.message });
        if (end.kind !== 'done') return;
        const out = end.out;
        onResult({ ...out, calibration }, model);
        const o = model.manifest.output;
        setSummary(summarizePathologyRun(out, o.type === 'heatmap' ? o.label : o.labels));
        const durationMs = performance.now() - startedAt;
        // The slide by its neutral name and hash, never its file name (#262).
        void (slideHash ? slideHash.catch(() => null) : Promise.resolve(null)).then((sha256) =>
          appendAudit(
            pathologyRunAudit({
              slide,
              sha256,
              example: isBundledSlide(slide),
              model: { name: model.manifest.name, hash: model.hash },
              kind: out.kind,
              roi,
              calibration,
              provider: out.provider,
              durationMs,
            })
          )
        );
      } catch (e) {
        // Drawing or recording the result went wrong (the run itself is answered above).
        setPathologyRun({ error: pathologyRunError(null, e) });
      } finally {
        progress.port1.onmessage = null;
        progress.port1.close();
        // A stopped run has already said it is over; a newer run may be going by now.
        if (!stopped) setPathologyRun({ active: false });
        worker.terminate();
      }
    },
    [slide, model, mpp, refusal, onResult, getDisplayRange, getStackView, slideHash]
  );

  const runFull = useCallback(() => {
    if (meta) void run({ x: 0, y: 0, width: meta.width, height: meta.height });
  }, [meta, run]);

  const runVisible = useCallback(() => {
    const roi = getVisibleRegion();
    if (roi) void run(roi);
    else setPathologyRun({ error: 'The slide is not in view. Fit the slide and try again.' });
  }, [getVisibleRegion, run]);

  useImperativeHandle(ref, () => ({ runWholeSlide: runFull }), [runFull]);

  return (
    <div className="space-y-2 text-body-sm">
      {meta ? <MppInput mpp={mpp} ignored={meta.mppIgnored ?? null} onApply={onManualMpp} /> : null}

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
        {/* The reason is the one shown under "Run on whole slide", which is why both are off (#270). */}
        <Button
          size="sm"
          variant="outline"
          onClick={runVisible}
          disabled={!ready}
          title={!ready && !active && reason ? reason : undefined}
          aria-description={!ready && !active && reason ? reason : undefined}
          className="gap-1.5"
        >
          <ScanSearch className="h-3.5 w-3.5" />
          Run on visible area
        </Button>
      </div>

      <RunProgress />

      {summary && !active ? <RunSummary summary={summary} /> : null}

      {error ? <InlineMessage tone="danger">{error}</InlineMessage> : null}
    </div>
  );
});

/** The stage and bar of the run in flight; nothing between runs. */
export function RunProgress() {
  const { active, progress } = usePathologyRun();
  if (!active) return null;
  return (
    <div className="space-y-1" role="status" aria-label="Inference progress">
      <div className="text-caption text-muted">
        {progress ? STAGE_LABEL[progress.stage] : 'Starting'}
        {progress?.stage === 'inference' ? ` · ${(progress.fraction * 100).toFixed(0)}%` : ''}
      </div>
      <Progress value={Math.max(0, Math.min(100, (progress?.fraction ?? 0) * 100))} />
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
      {summary.note ? <p className="text-caption text-subtle">{summary.note}</p> : null}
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

/** Scan resolution: the value in use and where it came from, and an entry
 *  that overrides it whatever its source (#262). Without a value, or with a
 *  file value that was not used, it says so. Applies to inference, the
 *  ruler and areas. */
function MppInput({
  mpp,
  ignored,
  onApply,
}: {
  mpp: SlideCalibration | null;
  ignored: MppIgnored | null;
  onApply(mpp: number): void;
}) {
  const shown = mpp ? String(Number(mpp.x.toFixed(4))) : '0.5';
  const [draft, setDraft] = useState(shown);
  // A new slide, or a value applied: the entry starts from the value in use.
  useEffect(() => setDraft(shown), [shown]);
  const value = Number(draft);
  const valid = Number.isFinite(value) && isPlausibleMpp(value);
  const square = !mpp || Math.abs(mpp.x - mpp.y) <= 1e-9 * Math.max(mpp.x, mpp.y);
  const changed = !mpp || !square || Math.abs(value - mpp.x) > 1e-9;
  return (
    <div
      data-testid="pathology-mpp"
      className={cn('space-y-1.5 rounded-sm border border-line p-2', mpp ? 'text-muted' : 'text-warning')}
    >
      {mpp ? (
        <div>
          Scan resolution{' '}
          <span className="font-mono tabular-nums text-fg">
            {square ? mpp.x.toFixed(4) : `${mpp.x.toFixed(4)} × ${mpp.y.toFixed(4)}`} µm/px
          </span>
          , {mppSourceText(mpp.source)}.
          {ignored && mpp.source !== 'file' ? <> {mppIgnoredText(ignored)}</> : null}
          {square ? null : <> The pixels are not square. A value applied here is used across and down.</>}
        </div>
      ) : (
        <div>
          {ignored ? `${mppIgnoredText(ignored)} ` : 'This slide has no scan resolution. '}
          Models and the ruler need it. Typical values: 0.25 µm/px (40×), 0.5 (20×), 1.0 (10×).
        </div>
      )}
      <div className="flex items-center gap-1.5">
        <label htmlFor="pathology-mpp" className="text-caption font-medium">
          Resolution
        </label>
        <input
          id="pathology-mpp"
          type="number"
          min={PLAUSIBLE_MPP.min}
          max={PLAUSIBLE_MPP.max}
          step={0.01}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          className="w-20 rounded-sm border border-line-control bg-raised px-1.5 py-0.5 font-mono text-caption tabular-nums focus:border-muted"
        />
        <span className="text-caption">µm/px</span>
        <Button
          size="sm"
          variant="outline"
          disabled={!valid || !changed}
          onClick={() => onApply(value)}
          className="ml-auto h-6 text-caption"
        >
          Apply
        </Button>
      </div>
    </div>
  );
}
