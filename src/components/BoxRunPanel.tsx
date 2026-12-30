import { useCallback, useEffect, useRef, useState } from 'react';
import { Play, Loader2, Download } from 'lucide-react';
import { useAppStore } from '../lib/state/store';
import type { InferenceProgressEvent } from '../workers/inference.worker';
import { Button } from './ui/Button';
import { Progress } from './ui/Progress';
import { Field, Input } from './ui/Input';
import { InlineMessage } from './ui/Panel';
import { ohifBridge } from '../lib/ohif/instance';
import { ensureStudyDisplayed } from '../lib/ohif/session';
import { endReviewInference, reviewBoxRun } from '../lib/inference/worker-runs';
import { instanceLabelmap, sliceBoxRecords, type SliceBoxFinding } from '../lib/boxes/coords';
import { appendAudit } from '../lib/fs/audit';
import { saveBytes } from '../lib/fs/filesystem';
import { asBytes } from '../types';
import { useSmoothedProgress, useThrottledBusy } from '../lib/ui/useThrottledBusy';
import { count } from '../lib/ui/format';
import type { ModelRecord } from '../lib/state/store';

/** Said under the result: the boxes are the model's, drawn locked. */
const DRAWN_NOTE = 'Drawn in the viewer as locked boxes. They are the model output and cannot be moved.';

/** Said under an instance segmenter's result. */
const INSTANCES_NOTE = 'One segment per instance, in a segmentation of this series. Where two overlap, the higher score is shown. Save boxes writes their boxes.';

/**
 * Run a box detector (RF-DETR and the like) on every image of the series
 * shown. The boxes are drawn read-only in the viewer and can be saved as the
 * box JSON that Evaluate › Detection reads. The images are read in the
 * viewer, the model runs in Review's inference worker.
 */
export function BoxRunPanel({ model }: { model: ModelRecord }) {
  const progress = useAppStore((s) => s.progress);
  const setProgress = useAppStore((s) => s.setProgress);
  const pushError = useAppStore((s) => s.pushError);
  const volume = useAppStore((s) => s.volume);
  const [found, setFound] = useState<{ findings: SliceBoxFinding[]; images: number; drawn: number; seconds: number; provider: string; instances: boolean } | null>(null);
  const instancesModel = model.manifest.output.type === 'instance-segmentation';
  const [caseId, setCaseId] = useState('case-1');
  const showBar = useThrottledBusy(progress.active);
  const smoothed = useSmoothedProgress(progress.active, progress.fraction);
  const live = useRef(true);
  useEffect(
    () => () => {
      live.current = false;
    },
    []
  );
  // Another model or study: the boxes shown are not this model's.
  useEffect(() => setFound(null), [model.hash, volume]);

  const run = useCallback(async () => {
    setFound(null);
    setProgress({ active: true, stage: 'reading images', fraction: -1 });
    try {
      const shown = await ensureStudyDisplayed();
      const stack = await ohifBridge.getImageStack(shown.displaySetInstanceUID);
      const onProgress = (e: InferenceProgressEvent) =>
        setProgress({ active: e.stage !== 'done', stage: e.stage, fraction: e.fraction, ...(e.message !== undefined ? { message: e.message } : {}) });
      const res = await reviewBoxRun(
        {
          voxels: stack.voxels,
          dims: stack.dims,
          modelBytes: model.bytes,
          manifest: model.manifest,
          model: { name: model.manifest.name, version: model.manifest.version, sha256: model.hash },
          sopInstanceUids: stack.sopInstanceUids,
        },
        onProgress
      );
      let findings = res.findings;
      let drawn: number;
      if (res.instances) {
        // Instances: one segment each in a segmentation of the series, so Compare, Dice and Export read them.
        const inst = res.instances;
        findings = inst.map((f) => ({ ...f, shape: f.shape.bbox }));
        drawn = inst.length;
        if (inst.length) {
          const out = model.manifest.output;
          const colors = out.type === 'instance-segmentation' ? out.colors : undefined;
          await ohifBridge.writeLabelmap({
            labels: instanceLabelmap(inst, stack.dims),
            dims: stack.dims,
            name: `${model.manifest.name} instances`,
            algorithm: { name: model.manifest.name, version: model.manifest.version },
            segments: inst.map((f, n) => ({ index: n + 1, label: `${f.label} ${n + 1}`, ...(colors?.[f.labelIndex] ? { color: colors[f.labelIndex] } : {}) })),
            displaySetInstanceUID: shown.displaySetInstanceUID,
          });
        }
      } else {
        drawn = await ohifBridge.drawBoxes(
          findings.map((f) => ({ slice: f.slice, ...f.shape, label: `${f.label} ${f.score.toFixed(2)}` })),
          shown.displaySetInstanceUID
        );
      }
      if (!live.current) return;
      setFound({ findings, images: stack.dims[2], drawn, seconds: res.elapsedMs / 1000, provider: res.provider, instances: !!res.instances });
      setProgress({ active: false, stage: 'done', fraction: 1 });
    } catch (e) {
      const msg = (e as Error).message;
      pushError(`Inference failed: ${msg}`);
      setProgress({ active: false, stage: 'error', fraction: 0 });
      void appendAudit({ kind: 'app-error', message: `Inference failed: ${msg}`, details: { model: model.manifest.name, modelHash: model.hash } });
      endReviewInference();
    }
  }, [model, setProgress, pushError]);

  const save = useCallback(async () => {
    if (!found) return;
    const rows = sliceBoxRecords(caseId.trim() || 'case-1', found.findings);
    // The file name names the model only: no study, series or patient text.
    const name = `${model.manifest.name.replace(/[^A-Za-z0-9._-]+/g, '-')}-boxes.json`;
    await saveBytes(asBytes(new TextEncoder().encode(JSON.stringify(rows, null, 1))), name, 'Boxes JSON', '.json');
  }, [found, caseId, model]);

  const pct = smoothed.fraction >= 0 ? Math.round(smoothed.fraction * 100) : 0;
  const withBoxes = found ? new Set(found.findings.map((f) => f.slice)).size : 0;
  return (
    <div className="space-y-2" data-testid="box-run">
      <Button variant="primary" className="w-full" disabled={!volume || progress.active} onClick={() => void run()}>
        {progress.active ? (
          <>
            <Loader2 className="animate-spin" /> Running
          </>
        ) : (
          <>
            <Play /> {instancesModel ? 'Find instances on this series' : 'Find boxes on this series'}
          </>
        )}
      </Button>
      <p className="text-caption text-muted">
        Runs on each of the series' images. {instancesModel ? 'Instances' : 'Boxes'} scoring above{' '}
        {model.manifest.output.type === 'segmentation' ? 0 : model.manifest.output.scoreThreshold} are kept.
      </p>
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
      {found && (
        <>
          <div data-testid="box-result">
          <InlineMessage tone="success" role="status">
            {found.findings.length === 0
              ? `No ${found.instances ? 'instances' : 'boxes'} on ${count(found.images, 'image')}.`
              : `${found.instances ? count(found.findings.length, 'instance') : count(found.findings.length, 'box', 'boxes')} on ${count(withBoxes, 'image')} of ${found.images}`}{' '}
            · on {found.provider} in {found.seconds.toFixed(1)} s
          </InlineMessage>
          </div>
          {found.drawn > 0 && <p className="text-caption text-muted">{found.instances ? INSTANCES_NOTE : DRAWN_NOTE}</p>}
          <div className="flex items-end gap-2">
            <Field label="Case ID in the file" help="Your study's case key, not a patient ID." className="min-w-0 flex-1">
              <Input value={caseId} onChange={(e) => setCaseId(e.target.value)} data-testid="box-case-id" />
            </Field>
            <Button size="sm" onClick={() => void save()} disabled={found.findings.length === 0} data-testid="box-export">
              <Download /> Save boxes
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
