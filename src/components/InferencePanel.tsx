import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as Comlink from 'comlink';
import { Play, Loader2 } from 'lucide-react';
import { useAppStore } from '../lib/state/store';
import { selectVolume, useAppStoreLater } from '../lib/state/use-app-store-later';
import type { InferenceProgressEvent } from '../workers/inference.worker';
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
import { endReviewInference, noteReviewModel, reviewRun } from '../lib/inference/worker-runs';
import { useLabelSchemaStore } from '../lib/labels/store';
import { schemaSegments } from '../lib/labels/schema';
import { activeList, type LabelList } from '../lib/labels/lists';
import {
  applyMapping,
  describeRows,
  draftMapping,
  forgetMapping,
  leftOutText,
  loadMapping,
  mappingApplies,
  mappingStatus,
  matchedText,
  sameRows,
  saveMapping,
  suggestMapping,
  type MappingDraft,
  type MappingRow,
  type SavedMapping,
} from '../lib/labels/mapping';
import { LabelMappingSheet } from './library/LabelMappingSheet';
import { OptionsSummary } from './ui/OptionsSummary';
import { logRun } from '../lib/benchmark/runtime-log';
import { noValueWarning } from '../lib/inference/non-finite';
import { useBenchmarkStore } from '../lib/state/benchmarkStore';
import { ensureBundledModel, bundledStudy } from '../lib/fs/bundled-examples';
import { openLocalFiles } from '../lib/ohif/session';
import { RUN_MODEL_EVENT } from '../lib/ui/commands';
import { offlineExplanation } from '../lib/offline/assets';
import { holdFocus } from '../lib/ui/focus';
import { getEntry } from '../lib/registry/registry';
import { modelRunIdentity, modelRunInputs, recordedRun, ttaFor } from '../lib/inference/run-inputs';
import { Checkbox } from './ui/Input';
import { leastSure, leastSureLine, MARGIN_DESCRIPTION, marginUnavailable, sliceScoresOn, type RunMargins } from '../lib/inference/margins';
import { setSliceMarks } from '../lib/review/slice-marks';
import type { VolumeGeometry } from '../lib/ohif/geometry';
import { BoxRunPanel } from './BoxRunPanel';

/** The mapping a run uses: the rows the reader confirmed, and the list they are for. */
interface RunMapping {
  rows: MappingRow[];
  list: LabelList;
}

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
 *
 * A model of two or more labels under the active label list goes through the
 * label mapping first (lib/labels/mapping.ts): Run opens the "Match labels"
 * sheet until a mapping is saved for this model and list, and again when the
 * saved one is out of date. With no label list, or a one-label model, Run
 * starts at once.
 *
 * "Margin between the top two class scores" (#135, off by default): the run also
 * gives the margin per slice, and the panel says in one line where the model was
 * least sure; those slices are marked on the slice map ("least sure") for each
 * label drawn on them.
 */
interface Props {
  /** Switches the left panel to the Open step. */
  onOpenData?(): void;
}

export function InferencePanel({ onOpenData }: Props = {}) {
  // The open study, in a render after the one that shows it (#240).
  const volume = useAppStoreLater(selectVolume);
  const model = useAppStore((s) => s.model);
  const progress = useAppStore((s) => s.progress);
  const setProgress = useAppStore((s) => s.setProgress);
  const setResult = useAppStore((s) => s.setResult);
  const pushError = useAppStore((s) => s.pushError);
  const backend = useAppStore((s) => s.backend);
  const profileId = useBenchmarkStore((s) => s.currentProfileId);

  // `volume` follows a render later; a study that has just closed disables
  // Run at once. True only from the close until `volume` follows, so opening
  // a study does not render this panel in that task (#240).
  const justClosed = useAppStore((s) => volume !== null && s.volume === null);
  const ready = !!volume && !justClosed && !!model && !progress.active;
  /** Ensembles with mirror TTA: the reader's choice, for the model it was made for (another model starts from its default). */
  const [ttaChoice, setTtaChoice] = useState<{ hash: string; on: boolean } | null>(null);
  const ensemble = model?.manifest.ensemble;
  const tta = ttaFor(ttaChoice, model);
  const mirrorTta = tta ?? false;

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

  // The label mapping of this model under the active label list.
  const list = useLabelSchemaStore((s) => activeList(s.record));
  // A box detector draws boxes, not label maps: no label mapping.
  const detector = !!model && model.manifest.output.type !== 'segmentation';
  const modelLabels = model?.manifest.output.labels;
  const mappingList = modelLabels && !detector && mappingApplies(modelLabels, list) ? list : null;
  const mappingKey = model && mappingList ? `${profileId ?? ''}|${model.hash}|${mappingList.id}` : null;
  /** The saved mapping, with the model and list it was read for. */
  const [saved, setSaved] = useState<{ key: string; mapping: SavedMapping | null } | null>(null);
  const [sheet, setSheet] = useState<{ action: 'run' | 'save'; draft: MappingDraft; list: LabelList } | null>(null);
  /** What the last run's mapping left out, in one line. */
  const [leftOut, setLeftOut] = useState('');
  // The image had voxels with no value (NaN), filled as background (#218).
  const [noValue, setNoValue] = useState('');
  /** Work out the margin between the top two class scores (#135). */
  const [marginsOn, setMarginsOn] = useState(false);
  /** The last run's line about its margins. */
  const [marginLine, setMarginLine] = useState('');
  const noMargin = model && !detector ? marginUnavailable(model.manifest) : null;
  const wantMargins = marginsOn && !noMargin;
  const asking = useRef(false);

  /** Read the saved mapping for the loaded model and the active list (kept for the session when there is no profile). */
  const readSaved = useCallback(
    async (key: string, modelId: string, listId: string): Promise<SavedMapping | null> => {
      if (!profileId) return saved?.key === key ? saved.mapping : null;
      return loadMapping(profileId, modelId, listId);
    },
    [profileId, saved]
  );
  useEffect(() => {
    if (!mappingKey || !model || !mappingList || !profileId) return;
    let live = true;
    void loadMapping(profileId, model.hash, mappingList.id).then((mapping) => {
      if (live) setSaved({ key: mappingKey, mapping });
    });
    return () => {
      live = false;
    };
  }, [mappingKey, model, mappingList, profileId]);
  const draft = useMemo(
    () => (modelLabels && mappingList ? draftMapping(modelLabels, mappingList, saved?.key === mappingKey ? saved.mapping : null) : null),
    [modelLabels, mappingList, saved, mappingKey]
  );

  // Another model or profile: the session kept for the last one is released (#162).
  const modelHash = model?.hash ?? null;
  useEffect(() => noteReviewModel(modelHash ? `${profileId ?? ''}|${modelHash}` : null), [modelHash, profileId]);

  const handleRun = useCallback(async (mapping: RunMapping | null = null) => {
    if (!volume || !model) return;
    setLeftOut('');
    setNoValue('');
    setMarginLine('');
    const startedAt = new Date().toISOString();
    const t0 = performance.now();
    let readMs: number | undefined;
    setRunMeta(null);
    setProgress({ active: true, stage: 'starting', fraction: 0 });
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
      // Review's one worker: a repeat run uses the session the last run of this model kept (#162).
      const res = await reviewRun(
        {
          voxels: input.voxels,
          dims: input.dims,
          spacing: input.spacing,
          origin: input.origin,
          ...modelRunInputs(model, tta === undefined ? {} : { tta }),
          ...(wantMargins ? { margins: true } : {}),
        },
        onProgress
      );
      const tRender = performance.now();
      // Model grid → OHIF display grid (a permutation / flip: exact).
      const labels = resampleLabelsToGeometry({ labels: res.mask, dims: res.dims, affineRas: input.affineRas }, display);
      // Under a label schema the viewer shows the schema's values, names and
      // colours; the result kept for scoring stays in the model's own values.
      // Under a confirmed mapping each list label is filled by the model labels chosen for it.
      const schema = useLabelSchemaStore.getState().schema;
      const mapped = mapping ? applyMapping(labels, mapping.rows, mapping.list, model.manifest.output.labels) : null;
      const onViewer =
        mapped ??
        (schema
          ? schemaSegments(labels, model.manifest.output.labels, schema, model.manifest.output.colors)
          : { labels, segments: segmentSpecsFromManifest(model.manifest, res.labelCounts) });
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
      const ran = await recordedRun(model, tta === undefined ? {} : { tta });
      setRunMeta({ provider: res.provider, attempted: res.attempted, startedAt, timings, model: ran, ...(res.nativeError ? { nativeError: res.nativeError } : {}) });
      if (profileId) {
        void logRun(profileId, backend, {
          at: startedAt,
          model: { name: ran.name, version: ran.version, sha256: ran.sha256 },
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
        ...(res.noValueVoxels ? { noValueVoxels: res.noValueVoxels } : {}),
      });
      if (res.noValueVoxels) setNoValue(noValueWarning(res.noValueVoxels));
      if (res.margins) setMarginLine(marginsOnViewer(res.margins, input, display, onViewer, segmentationId));
      if (mapped) setLeftOut(leftOutText(mapped.leftOut));
      setProgress({
        active: false,
        stage: 'done',
        fraction: 1,
        // The provider's own id (wasm, webgpu, webnn, native): e2e/offline-examples.spec.ts matches it.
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
          model: await modelRunIdentity(model, tta === undefined ? {} : { tta }),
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
      // The worker may be out of memory after a failed run: the next run starts a fresh one.
      endReviewInference();
    }
  }, [volume, model, tta, wantMargins, setProgress, setResult, setRunMeta, pushError, backend, profileId]);

  /**
   * Run, through the label mapping when it applies: with a mapping saved for
   * this model and list the run starts at once; otherwise, or when the saved
   * one is out of date, the sheet opens first.
   */
  const requestRun = useCallback(async () => {
    if (!volume || !model || asking.current || model.manifest.output.type !== 'segmentation') return;
    if (!mappingList || !mappingKey) return handleRun();
    asking.current = true;
    try {
      const mapping = await readSaved(mappingKey, model.hash, mappingList.id);
      setSaved({ key: mappingKey, mapping });
      const now = draftMapping(model.manifest.output.labels, mappingList, mapping);
      if (!now.saved || now.stale) setSheet({ action: 'run', draft: now, list: mappingList });
      else void handleRun({ rows: now.rows, list: mappingList });
    } finally {
      asking.current = false;
    }
  }, [volume, model, mappingList, mappingKey, readSaved, handleRun]);

  /** The sheet's Run or Save: keep the mapping for this model and list, then run when Run asked. */
  const confirmMapping = useCallback(
    async (rows: MappingRow[]) => {
      if (!sheet || !model) return;
      const { action, list: forList } = sheet;
      const key = `${profileId ?? ''}|${model.hash}|${forList.id}`;
      const mapping: SavedMapping = { rows, model: { ...model.manifest.output.labels }, savedAt: new Date().toISOString() };
      setSheet(null);
      if (profileId) {
        await saveMapping(profileId, model.hash, forList.id, mapping);
        setSaved({ key, mapping: await loadMapping(profileId, model.hash, forList.id) });
      } else setSaved({ key, mapping });
      if (action === 'run') void handleRun({ rows, list: forList });
    },
    [sheet, model, profileId, handleRun]
  );

  /** Reset: forget the saved mapping, so the next run asks again with the automatic matches. */
  const resetMapping = useCallback(async () => {
    if (!model || !mappingList || !mappingKey) return;
    if (profileId) await forgetMapping(profileId, model.hash, mappingList.id);
    setSaved({ key: mappingKey, mapping: null });
  }, [model, mappingList, mappingKey, profileId]);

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
    void requestRun();
  }, [runRequested, ready, requestRun]);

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
      ) : detector ? (
        <BoxRunPanel model={model} />
      ) : (
        <Button
          ref={runButton}
          variant="primary"
          className="w-full"
          disabled={!ready}
          onClick={() => void requestRun()}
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
      {model && ensemble && (
        <p className="text-caption text-muted" data-testid="ensemble-note">
          Ensemble of {ensemble.members.length} models, averaged on each patch
          {ensemble.tta === 'mirror' && mirrorTta ? ', each also on 7 mirrored copies' : ''}.
        </p>
      )}
      {model && ensemble?.tta === 'mirror' && (
        <Checkbox
          checked={mirrorTta}
          disabled={progress.active}
          onChange={(e) => setTtaChoice({ hash: model.hash, on: e.target.checked })}
          label="Mirror test-time augmentation (slower, usually a little more accurate)"
          data-testid="ensemble-tta"
        />
      )}
      {volume && model && !detector && (
        <div>
          <Checkbox
            checked={wantMargins}
            disabled={!!noMargin || progress.active}
            onChange={(e) => setMarginsOn(e.target.checked)}
            label="Margin between the top two class scores"
            title={noMargin ? `Not available: ${noMargin}` : MARGIN_DESCRIPTION}
            data-testid="run-margins"
          />
          {noMargin && <p className="pl-6 text-caption text-muted">Not available: {noMargin}</p>}
        </div>
      )}
      {volume && model && modelLabels && mappingList && draft && (
        <MappingOptions
          draft={draft}
          list={mappingList}
          modelLabels={modelLabels}
          onChange={() => setSheet({ action: 'save', draft, list: mappingList })}
          onReset={() => void resetMapping()}
        />
      )}
      {sheet && model && (
        <LabelMappingSheet
          modelName={model.manifest.name}
          modelLabels={model.manifest.output.labels}
          list={sheet.list}
          draft={sheet.draft}
          action={sheet.action}
          onConfirm={(rows) => void confirmMapping(rows)}
          onClose={() => setSheet(null)}
        />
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
          {progress.message && (
            <div className="truncate text-caption text-subtle" title={progress.message}>
              {progress.message}
            </div>
          )}
        </div>
      )}
      {finished && (
        <InlineMessage tone="success" role="status">
          Finished {progress.message}
        </InlineMessage>
      )}
      {finished && noValue && (
        <InlineMessage tone="warning" role="note">
          {noValue}
        </InlineMessage>
      )}
      {finished && leftOut && (
        <InlineMessage role="note">{leftOut}</InlineMessage>
      )}
      {finished && marginLine && (
        <p className="text-body-sm text-muted" data-testid="run-least-sure">
          {marginLine}
        </p>
      )}
      {volume?.spacingWarning && (
        <InlineMessage tone="warning" role="note">
          {volume.spacingWarning}
        </InlineMessage>
      )}
      {volume?.orientationWarning && (
        <InlineMessage tone="warning" role="note">
          {volume.orientationWarning}
        </InlineMessage>
      )}
    </Section>
  );
}

/**
 * The Run options row for the label mapping (Level 2): "Mapping saved", and,
 * opened, what it does with a button that opens the sheet. "Defaults" while
 * the mapping is the automatic one; Reset forgets a saved mapping that differs.
 * The row is titled "Mapping" rather than "Options": the Run panel is narrow,
 * and "Options · Mapping: saved" is cut short beside "Changed" and Reset.
 */
function MappingOptions({
  draft,
  list,
  modelLabels,
  onChange,
  onReset,
}: {
  draft: MappingDraft;
  list: LabelList;
  modelLabels: Readonly<Record<number, string>>;
  onChange(): void;
  onReset(): void;
}) {
  const status = mappingStatus(draft);
  const automatic = !draft.saved || (!draft.stale && sameRows(draft.rows, suggestMapping(modelLabels, list).rows));
  const what =
    status === 'saved'
      ? `${list.schema.name}: ${describeRows(draft.rows)}.`
      : status === 'out of date'
        ? 'Out of date: the label list or the model changed since this was saved.'
        : `${matchedText(draft)} to ${list.schema.name}. You check it when you run.`;
  return (
    <OptionsSummary
      id="review.run.mapping"
      title="Mapping"
      // The row has room for one short word beside the tag and Reset, so an
      // out-of-date mapping is named by the tag itself.
      settings={[{ label: 'Mapping', value: automatic ? 'automatic' : status, defaultValue: 'automatic', text: status === 'out of date' ? '' : status }]}
      stateLabel={status === 'out of date' ? 'Out of date' : undefined}
      onReset={onReset}
    >
      <div className="flex items-start justify-between gap-2" data-testid="mapping-options">
        <p className="min-w-0 text-body-sm text-muted">{what}</p>
        <Button size="xs" onClick={onChange}>
          {status === 'saved' ? 'Change' : 'Check now'}
        </Button>
      </div>
    </OptionsSummary>
  );
}

/**
 * The run's margins on the viewer (#135): one line, and the least sure slices marked on the
 * slice map for every label drawn on them (bridge numbering along the series' images).
 */
function marginsOnViewer(
  r: RunMargins,
  input: { dims: [number, number, number]; affineRas: number[][] },
  display: VolumeGeometry,
  shown: { labels: ArrayLike<number>; segments: ReadonlyArray<{ index: number }> },
  segmentationId: string
): string {
  if (!r.available) return `Margin not available: ${r.reason}`;
  const scores = sliceScoresOn(r.slices, input, display);
  if (!scores) return 'Margin per slice not available: the model’s slices are not the viewer’s.';
  const least = leastSure(scores);
  if (!least) return 'Nothing labelled, so no margin.';
  const per = display.dims[0] * display.dims[1];
  for (const seg of shown.segments) {
    const slices = least.slices.filter((k) => {
      for (let i = k * per; i < (k + 1) * per; i++) if (shown.labels[i] === seg.index) return true;
      return false;
    });
    setSliceMarks({ segmentationId, segmentIndex: seg.index, axis: 2, slices, note: 'least sure' });
  }
  return leastSureLine(least, (index) => ohifBridge.readerSliceNumber({ axis: 2, index })?.position ?? index + 1);
}
