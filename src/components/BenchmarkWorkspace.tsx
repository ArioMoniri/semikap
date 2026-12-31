/**
 * Evaluate workspace (was Benchmark): full width, one page at a time from the left nav.
 *
 * Flow (all local, nothing uploaded):
 *  1. Add ONNX models in Library (checked before registration).
 *  2. Set a reference: a ground-truth mask, a viewer segmentation, or the
 *     current model output (to measure model-vs-model agreement).
 *  3. Run a model in Radiology, then score the result against the reference
 *     (Dice / IoU / HD95 / ASSD / volume difference), saved as a record.
 *  4. Compare models on the leaderboard with paired statistics; export.
 *
 * Every page stays mounted while hidden, so imported files and results
 * survive switching pages.
 */

import { memo, useCallback, useEffect, useId, useMemo, useState, type ReactNode } from 'react';
import * as Comlink from 'comlink';
import { Crosshair, Download, Play, Printer, Trash2, Upload, X } from 'lucide-react';
import { useAppStore, type VolumeRecord } from '../lib/state/store';
import { runModelOf } from '../lib/inference/run-inputs';
import { useBenchmarkStore, type ReferenceSnapshot } from '../lib/state/benchmarkStore';
import { ohifBridge } from '../lib/ohif/instance';
import { resampleLabelsToGeometry } from '../lib/ohif/bridge-core';
import { readVolumeFile } from '../lib/ohif/volume-readers';
import { sourceVolumeFor } from '../lib/ohif/session';
import { useRegistry } from '../lib/registry/useRegistry';
import { scoreSegmentation, type ScoreInputs } from '../lib/metrics/score';
import type { MultiLabelResult } from '../lib/metrics/segmentation';
import type { MetricsApi } from '../workers/metrics.worker';
import { captureEnv } from '../lib/benchmark/env';
import type { RuntimeTimings } from '../lib/benchmark/runtime-log';
import { summarizeSegmentation, type BenchmarkRecord } from '../lib/benchmark/types';
import { summarizeByTask } from '../lib/benchmark/task-summary';
import { recordsToCsv, recordsToJson } from '../lib/benchmark/export';
import { generateHtmlReport } from '../lib/benchmark/report';
import { appendRecord, listRecords, clearRecords } from '../lib/benchmark/store';
import { readNiftiMask } from '../lib/datasets/nifti-mask';
import { alignToPrediction } from '../lib/metrics/align';
import { diffVolume, maxDisagreementSlice, type DiffSlice } from '../lib/metrics/mask-diff';
import { readDicomReferenceInWorker } from '../lib/datasets/dicom-seg-runner';
import { readRtStruct } from '../lib/datasets/rtstruct-import';
import { legacyNoOrientationMaskProblem } from '../lib/datasets/seg-reference';
import type { VolumeGeometry } from '../lib/ohif/geometry';
import { OLD_DICOM_REFERENCE_LINE, REFERENCE_READER_VERSION, oldDicomReferenceLine } from '../lib/benchmark/reference-reader';
import { isRoutePanel, navToHash, selectRoute, type NavState, type PanelId } from '../lib/ui/workspace';
import { comparisonPath, parseComparisonPath, parseSetupPath, setupPath, type SetupStep } from '../lib/ui/evaluate-route';
import { useComparisonStore } from '../lib/state/comparisonStore';
import {
  adoptNewer,
  choiceFromDialog,
  countedRecords,
  countingText,
  defaultFiles,
  keepFiles,
  leaderboardFiles,
  newerText,
  olderText,
  resolveFileChoice,
  setAsideText,
  showsFileChoice,
  splitText,
  type CountedResults,
  type FileChoice,
} from '../lib/benchmark/result-sets';
import { readFileChoice, writeFileChoice } from '../lib/benchmark/file-choice-store';
import { ResultFilesChooser } from './evaluate/ResultFilesChooser';
import { comparisonsUsing } from '../lib/benchmark/comparison-verdict';
import type { Comparison } from '../lib/benchmark/comparisons';
import { ComparisonsList } from './evaluate/ComparisonsList';
import { ComparisonPage, type ComparisonViews } from './evaluate/ComparisonPage';
import { NewComparison } from './evaluate/NewComparison';
import { ManyModelsPage } from './evaluate/ManyModelsPage';
import { StudyImportPage } from './evaluate/StudyImportPage';
import { count } from '../lib/ui/format';
import { downloadText } from '../lib/ui/download';
import { alignToLabelSchema, labelName, segmentNameMap, type LabelNames } from '../lib/benchmark/label-names';
import { describeMatches } from '../lib/labels/schema';
import { useLabelSchemaStore } from '../lib/labels/store';
import { activeList } from '../lib/labels/lists';
import { labelListStamp } from '../lib/labels/stamp';
import { scorePrerequisites } from '../lib/ui/prerequisites';
import { alphaOptions } from '../lib/ui/options-summary';
import { RESULTS_TEMPLATE } from '../lib/ui/templates';
import { addExampleResults } from '../lib/benchmark/example-import';
import { scoringPair, scoringPrediction } from '../lib/benchmark/batch-pair';
import { MaskDiffCanvas } from './MaskDiffCanvas';
import { ActionButton, Button } from './ui/Button';
import { PrerequisiteLink, Prerequisites } from './ui/Prerequisites';
import { FilePicker } from './ui/FilePicker';
import { Progress } from './ui/Progress';
import { Checkbox, Field, Input, Select } from './ui/Input';
import { ConfirmDialog } from './ui/Dialog';
import { OptionsSummary } from './ui/OptionsSummary';
import { useRememberedOpen } from './ui/useRememberedOpen';
import { InlineMessage, PageHeader } from './ui/Panel';
import { Table, THead, Td, Th, Tr } from './ui/Table';
import { EmptyState } from './ui/EmptyState';
import { BenchmarkAnalysisPanel } from './BenchmarkAnalysisPanel';
import { BenchmarkGovernancePanel } from './BenchmarkGovernancePanel';
import { BenchmarkRuntimePanel } from './BenchmarkRuntimePanel';
import { environmentRows, listRuntimeSamples, runtimeEnvironment, summarizeRuntime } from '../lib/benchmark/runtime-log';
import { buildModelRecord } from '../lib/registry/model-record';
import { printHtml } from '../lib/ui/print';
import { caseMetaFromDicom, type StoredDicomDataset } from '../lib/datasets/dicom-manifest';
import { reportDataset } from '../lib/datasets/store';
import { useDatasets } from './library/useDatasets';
import type { CaseMeta } from '../lib/datasets/manifest';
import { parseDicomPart10 } from '../lib/ohif/dicom-json';
import { BenchmarkClassifyPanel } from './BenchmarkClassifyPanel';
import { BenchmarkDetectionPanel } from './BenchmarkDetectionPanel';
import { BenchmarkStatsPanel } from './BenchmarkStatsPanel';
import { BenchmarkRocComparePanel } from './BenchmarkRocComparePanel';
import { BenchmarkGuide } from './BenchmarkGuide';
import { BenchmarkReadersPanel } from './BenchmarkReadersPanel';
import { panelNav } from '../lib/ui/commands';
import { modelsAgainstReaders, readerBand, READER_BAND_NOTE } from '../lib/agreement/reader-band';
import { volumeCaseKey } from '../lib/agreement/case-key';
import { profileSalt } from '../lib/workspace/profiles';
import { BenchmarkBatchPanel } from './BenchmarkBatchPanel';
import { BenchmarkResultsImportPanel } from './BenchmarkResultsImportPanel';
import { DecisionSection, ModelComparePanel } from './ModelComparePanel';
import { useComparisonAnswer, usePairedComparison, type PairedComparison } from './usePairedComparison';
import { useLastShown } from './useSteady';
import { answerReport } from '../lib/benchmark/answer';
import { ANSWER_ANCHOR, ComparisonAnswer } from './ComparisonAnswer';
import { CollapsibleSection } from './ui/Collapsible';
import { ReaderStudyPanel } from './evaluate/ReaderStudyPanel';
import { TraceEvalPanel } from './TraceEvalPanel';
import { Term } from './ui/Term';
import { LeftPanel } from './shell/LeftPanel';
import { addressNames, redirectAddress } from './shell/useNav';
import { SideNav } from './shell/SideNav';
import { watchWorker } from '../lib/diagnostics/crash-log';
import { NARROW_CONTENT, NARROW_MAIN } from '../lib/ui/narrow';
import { cn } from '../lib/ui/cn';

/** Thrown when the user cancels scoring. */
class ScoringCancelled extends Error {}

/**
 * Score off the main thread via the metrics worker (HD95/ASSD are O(surface²));
 * fall back to synchronous scoring if the worker can't be created. Aborting
 * the signal terminates the worker, so Cancel stops the work at once.
 */
async function runScoring(input: ScoreInputs, signal: AbortSignal): Promise<MultiLabelResult> {
  let worker: Worker;
  try {
    worker = watchWorker(new Worker(new URL('../workers/metrics.worker.ts', import.meta.url), { type: 'module' }), 'metrics');
  } catch {
    return scoreSegmentation(input);
  }
  const api = Comlink.wrap<MetricsApi>(worker);
  try {
    return await new Promise<MultiLabelResult>((resolve, reject) => {
      const onAbort = () => reject(new ScoringCancelled('Scoring cancelled.'));
      if (signal.aborted) return onAbort();
      signal.addEventListener('abort', onAbort, { once: true });
      api.computeSegmentation(input).then(resolve, reject);
    });
  } finally {
    worker.terminate();
  }
}

/** The stage times a benchmark record keeps from a logged run. */
function stageTimes(t: RuntimeTimings): Partial<BenchmarkRecord['runtime']> {
  const out: Partial<BenchmarkRecord['runtime']> = {};
  for (const k of ['readMs', 'preprocessMs', 'loadMs', 'postprocessMs', 'renderMs'] as const) {
    if (Number.isFinite(t[k])) out[k] = t[k];
  }
  return out;
}

function fmt(n: number, digits = 3): string {
  return Number.isFinite(n) ? n.toFixed(digits) : 'n/a';
}

/** A case mean, with "10 of 15 cases" under it when some cases have no value for this measure. */
function CaseMean({ value, n, of }: { value: string; n: number; of: number }) {
  return (
    <>
      {value}
      {n > 0 && n < of && <span className="block text-caption text-muted">{`${n} of ${count(of, 'case')}`}</span>}
    </>
  );
}

/** Per-label scores of the last run, shown under the Score button. */
function ScoreTable({ result, names }: { result: MultiLabelResult; names: readonly (LabelNames | undefined)[] }) {
  return (
    <Table aria-label="Scores per label">
      <THead>
        <tr>
          <Th>Label</Th>
          <Th numeric>
            <Term id="dice" variant="short" />
          </Th>
          <Th numeric>
            <Term id="hd95" variant="short" />
          </Th>
          <Th numeric>
            <Term id="assd" variant="short" />
          </Th>
          <Th numeric>
            <Term id="volume-error" variant="short" />
          </Th>
          <Th numeric>
            <Term id="iou" variant="short" />
          </Th>
        </tr>
      </THead>
      <tbody>
        {result.perLabel.map((m) => (
          <Tr key={m.label}>
            <Td>
              {labelName(m.label, names)}
              <span className="ml-1 text-caption text-subtle tabular-nums">({m.label})</span>
            </Td>
            <Td numeric>{fmt(m.dice)}</Td>
            <Td numeric>{fmt(m.hd95Mm, 2)}</Td>
            <Td numeric>{fmt(m.assdMm, 2)}</Td>
            <Td numeric>{Number.isFinite(m.volumeDiffMl) ? `${m.volumeDiffMl > 0 ? '+' : ''}${m.volumeDiffMl.toFixed(2)}` : 'n/a'}</Td>
            <Td numeric>{fmt(m.iou)}</Td>
          </Tr>
        ))}
        {result.perLabel.length > 1 && (
          <Tr className="font-medium">
            <Td>Mean</Td>
            <Td numeric>{fmt(result.macroDice)}</Td>
            <Td numeric />
            <Td numeric />
            <Td numeric />
            <Td numeric>{fmt(result.macroIou)}</Td>
          </Tr>
        )}
      </tbody>
    </Table>
  );
}


/**
 * Assess-AI case metadata (modality, anatomy, scanner, contrast, sex, age) of
 * the open study when it came from a local DICOM file; nothing identifying.
 */
function dicomCaseMeta(volume: VolumeRecord | null): CaseMeta | undefined {
  if (volume?.sourceFormat !== 'dicom' || !volume.source) return undefined;
  try {
    const meta = caseMetaFromDicom(parseDicomPart10(volume.source.bytes));
    return Object.keys(meta).length ? meta : undefined;
  } catch {
    return undefined;
  }
}

/** Id of the Statistical comparison block, where DeLong compares two runs' AUROCs. */
const STATS_ANCHOR = 'benchmark-statistical-comparison';
/** The Leaderboard's first result block; focus lands here after "Try with example data". */
const LEADERBOARD_RUNS_ANCHOR = 'benchmark-segmentation-runs';

/** The first element present among `ids`. */
/**
 * The element with this id on the page shown: a saved comparison and the
 * Leaderboard (mounted while hidden) can both hold one.
 */
function shownElement(id: string): HTMLElement | null {
  const all = [...document.querySelectorAll<HTMLElement>(`[id="${CSS.escape(id)}"]`)];
  return all.find((el) => el.getClientRects().length > 0) ?? all[0] ?? null;
}

function firstElement(ids: string | readonly string[]): HTMLElement | null {
  for (const id of typeof ids === 'string' ? [ids] : ids) {
    const el = shownElement(id);
    if (el) return el;
  }
  return null;
}

/** Scroll a block into view and move focus to it. */
function showBlock(anchor: string): void {
  const el = shownElement(anchor);
  if (!el) return;
  el.scrollIntoView({ block: 'start', behavior: 'smooth' });
  el.focus({ preventScroll: true });
}

/** The page list is a fixed-width column; it has no resize handle. */
const NAV_WIDTH = 240;

/** Page titles and hints come from the command registry, so the palette names them alike. */
const NAV = panelNav('evaluate');

/** A titled block on a benchmark page. */
function Block({
  title,
  description,
  actions,
  anchor,
  children,
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  /** Element id, so another block can move focus here. */
  anchor?: string;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section
      id={anchor}
      tabIndex={anchor ? -1 : undefined}
      aria-labelledby={id}
      className="rounded-sm border border-line bg-panel outline-none"
    >
      <div className="flex min-h-10 items-center justify-between gap-3 border-b border-line px-3 py-2">
        <div className="min-w-0">
          <h2 id={id} className="text-title font-semibold text-fg">
            {title}
          </h2>
          {description && <p className="text-body-sm text-muted">{description}</p>}
        </div>
        {actions && <div className="flex shrink-0 items-center gap-1">{actions}</div>}
      </div>
      <div className="space-y-3 p-3 text-body">{children}</div>
    </section>
  );
}

/** A sub-section with its own heading, inside a block. */
function SubSection({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="space-y-2 border-t border-line pt-3 first:border-t-0 first:pt-0">
      <div>
        <h3 id={id} className="text-body font-semibold text-fg">
          {title}
        </h3>
        {description && <p className="text-body-sm text-muted">{description}</p>}
      </div>
      {children}
    </section>
  );
}

const SCORES_FILE_PANEL = 'leaderboard.scores-file';

/**
 * Before any run is stored, the Leaderboard shows its empty state; the tools
 * that work straight from a scores file (decision-aware scoring, DeLong and
 * McNemar) wait behind one collapsed row, remembered per profile. Collapsing
 * it only hides them: a loaded file and its results stay.
 */
function ScoresFileTools() {
  const profileId = useBenchmarkStore((s) => s.currentProfileId);
  const open = useRememberedOpen(SCORES_FILE_PANEL, profileId);
  const [alpha, setAlpha] = useState(0.05);
  const alphaOk = alpha > 0 && alpha < 0.5;
  return (
    <div className="rounded-sm border border-line bg-panel">
      <CollapsibleSection
        className="border-b-0"
        keepMounted
        open={open.value}
        onOpenChange={open.set}
        title="Compare two classifiers from a scores file"
        trailing="Decision curve, DeLong, McNemar"
        contentClassName="space-y-4 border-t border-line pt-3"
      >
        <OptionsSummary
          id={`${SCORES_FILE_PANEL}.alpha`}
          title="Significance"
          settings={alphaOptions({ alpha })}
          onReset={() => setAlpha(0.05)}
        >
          <label className="flex items-center gap-2 text-body-sm text-muted">
            α
            <Input
              type="number"
              min={0.001}
              max={0.49}
              step={0.01}
              value={alpha}
              aria-label="Significance level α"
              onChange={(e) => setAlpha(Number(e.target.value))}
              className="w-20 tabular-nums"
            />
          </label>
        </OptionsSummary>
        {!alphaOk && (
          <InlineMessage tone="danger">α must be greater than 0 and less than 0.5.</InlineMessage>
        )}
        <SubSection title="Decision-aware scoring">
          <DecisionSection records={[]} alpha={alpha} />
        </SubSection>
        <SubSection title="AUROC comparison" description="DeLong test on per-case scores; McNemar for paired classifiers.">
          <BenchmarkRocComparePanel />
        </SubSection>
      </CollapsibleSection>
    </div>
  );
}

/** One page of the workspace; hidden pages stay mounted. */
function Page({
  active,
  title,
  description,
  children,
}: {
  active: boolean;
  title: string;
  description?: ReactNode;
  children: ReactNode;
}) {
  const titleId = useId();
  // A page's content mounts the first time it is shown, then stays mounted
  // while hidden: unmounting it would stop a run in progress (Score cases,
  // the classification and encoder benchmarks keep theirs in component
  // state) and forget the Leaderboard's chosen test settings.
  const [shown, setShown] = useState(active);
  if (active && !shown) setShown(true);
  return (
    <div
      hidden={!active}
      role="region"
      aria-labelledby={titleId}
      className="max-w-page space-y-4 px-6 py-5"
    >
      <PageHeader title={title} description={description} titleId={titleId} />
      {shown && children}
    </div>
  );
}

/**
 * The Leaderboard page's results: the results in the files it counts (by
 * default every file, except one a newer file replaces for the same model and
 * cases; see lib/benchmark/result-sets.ts and issues #87, #95), with its own
 * test settings. When some task has results in more than one file, a line
 * says which files count and Change opens the chooser. A choice is kept per
 * profile only once the person makes one; a file added later for a chosen
 * task is offered, never used on its own.
 * While the page is hidden it keeps the records it last showed, so nothing
 * below is recomputed until it is shown again.
 */
function LeaderboardResults({
  records: stored,
  active,
  entries,
  dicomDataset,
  onClear,
}: {
  records: BenchmarkRecord[];
  /** The page is shown (hidden pages stay mounted). */
  active: boolean;
  entries: ReturnType<typeof useRegistry>;
  dicomDataset: StoredDicomDataset | null;
  onClear(): void;
}) {
  const shown = useLastShown(stored, active);
  const profileId = useBenchmarkStore((s) => s.currentProfileId);
  const sets = useMemo(() => leaderboardFiles(shown), [shown]);
  const [choice, setChoice] = useState(() => ({ profileId, stored: readFileChoice(profileId) }));
  if (choice.profileId !== profileId) setChoice({ profileId, stored: readFileChoice(profileId) });
  const resolved = useMemo(() => resolveFileChoice(sets, choice.stored), [sets, choice.stored]);
  // Stored only when the person chooses (the dialog, Use it, Keep current):
  // viewing the page stores nothing, so a later file follows the default.
  const save = (next: FileChoice | null) => {
    writeFileChoice(profileId, next);
    setChoice({ profileId, stored: next });
  };
  const [choosing, setChoosing] = useState(false);
  const chosenKey = resolved.chosen.join('|');
  // One rule for every block: the chosen files, then each model's newest
  // result per case, so the verdict, the paired tests, the case means, the
  // counts and the exports read the same records.
  const counted = useMemo(() => countedRecords(shown, chosenKey.split('|')), [shown, chosenKey]);
  const paired = usePairedComparison(counted.records);
  // Results scored against a DICOM file before the DICOM-SEG fix: one line, nothing migrated (#188).
  const oldDicom = useMemo(() => shown.some((r) => oldDicomReferenceLine(r) !== null), [shown]);
  const oldDicomLine = oldDicom ? (
    <div data-testid="leaderboard-old-dicom-reference">
      <InlineMessage tone="warning">{OLD_DICOM_REFERENCE_LINE}</InlineMessage>
    </div>
  ) : null;
  const files = showsFileChoice(sets) ? (
    <div className="space-y-1.5" data-testid="leaderboard-files">
      <p className="flex flex-wrap items-center gap-x-2 text-body-sm text-muted">
        <span>{countingText(sets, resolved.chosen)}</span>
        <Button size="xs" onClick={() => setChoosing(true)} aria-label="Change the results files counted">
          Change
        </Button>
      </p>
      {resolved.leftOut.length > 0 && (
        <p className="text-body-sm text-muted" data-testid="leaderboard-files-older">
          {olderText(sets, resolved.leftOut)}
        </p>
      )}
      {resolved.newer.length > 0 && (
        <InlineMessage role="status" className="flex flex-wrap items-center gap-x-2 gap-y-1 text-fg">
          <span>{newerText(sets, resolved.newer)}</span>
          <Button
            size="xs"
            variant="primary"
            onClick={() => choice.stored && save(adoptNewer(sets, choice.stored, resolved.newer))}
          >
            {resolved.newer.length === 1 ? 'Use it' : 'Use them'}
          </Button>
          <Button size="xs" variant="ghost" onClick={() => choice.stored && save(keepFiles(choice.stored, resolved.newer))}>
            Keep current
          </Button>
        </InlineMessage>
      )}
      {choosing && (
        <ResultFilesChooser
          sets={sets}
          chosen={resolved.chosen}
          defaults={defaultFiles(sets)}
          onClose={() => setChoosing(false)}
          onChoose={(picked) => {
            save(choiceFromDialog(sets, picked));
            setChoosing(false);
          }}
        />
      )}
    </div>
  ) : null;
  return (
    <ResultsDetails
      paired={paired}
      counted={counted}
      all={counted.all}
      active={active}
      entries={entries}
      dicomDataset={dicomDataset}
      onClear={onClear}
      files={
        files || oldDicomLine ? (
          <>
            {oldDicomLine}
            {files}
          </>
        ) : null
      }
      countedFrom={showsFileChoice(sets) ? countingText(sets, resolved.chosen) : undefined}
    />
  );
}

/**
 * The results view for a paired comparison's records: the answer first, then
 * the runs, readers, paired comparison and statistics. The Leaderboard shows
 * all the profile's records; a saved comparison's Statistics tab
 * (`#/evaluate/<id>/statistics`) shows its own, with the settings its Summary
 * reads. Memoised: a parent's re-render with the same inputs does no work.
 */
const ResultsDetails = memo(function ResultsDetails({
  paired,
  counted,
  all,
  active,
  entries,
  dicomDataset,
  onClear,
  files,
  countedFrom,
}: {
  /** The paired comparison of `counted.records`. */
  paired: PairedComparison;
  /** The results that count (newest per model and case), and how many were left out. */
  counted: CountedResults;
  /** Every result, repeated ones included: what the CSV and JSON export. */
  all: readonly BenchmarkRecord[];
  /** The view is shown; the answer is computed only then. */
  active: boolean;
  entries: ReturnType<typeof useRegistry>;
  dicomDataset: StoredDicomDataset | null;
  /** Clear every stored result (the Leaderboard only). */
  onClear?: () => void;
  /** Which files count, and Change (the Leaderboard only, when there is a choice). */
  files?: ReactNode;
  /** The same in words, for the report. */
  countedFrom?: string;
}) {
  const records = paired.records;
  const profileId = useBenchmarkStore((s) => s.currentProfileId);
  const readerCases = useBenchmarkStore((s) => s.readerCases);
  const backend = useAppStore((s) => s.backend);
  // The paired comparison: its answer sits at the top, its details further down.
  const answer = useComparisonAnswer(paired, active);
  // Kept until the records or the reader cases change, not redone on every show (issue #161).
  const summary = useMemo(() => summarizeSegmentation(records), [records]);
  // Reader-to-reader agreement from Score cases, and each model set against it.
  const band = useMemo(() => readerBand(readerCases), [readerCases]);
  const againstReaders = useMemo(() => (band ? modelsAgainstReaders(records, readerCases) : []), [band, records, readerCases]);

  /** The full report: models, data, metrics, case-level outputs, runtime and this environment. */
  async function fullReport(): Promise<string> {
    const now = new Date().toISOString();
    const used = new Set(records.map((r) => r.model.sha256));
    const runtime = summarizeRuntime(await listRuntimeSamples(profileId!));
    return generateHtmlReport({
      profileName: profileId!,
      generatedAt: now,
      records,
      ...(counted.setAside > 0 ? { setAside: counted.setAside, setAsideFromOtherFile: counted.fromOtherFile } : {}),
      ...(countedFrom ? { countedFrom } : {}),
      summary,
      models: entries.filter((e) => used.has(e.hash)).map((e) => buildModelRecord(e, now)),
      ...(dicomDataset ? { dataset: dicomDataset } : {}),
      runtime,
      environment: environmentRows(runtimeEnvironment(backend, navigator), backend?.provider ?? 'not resolved', __APP_VERSION__),
      caseLevel: true,
      ...(band ? { readerVariability: { band, models: againstReaders } } : {}),
      ...(answer ? { verdict: answerReport(answer) } : {}),
    });
  }
  function downloadReport() {
    void fullReport().then((html) => downloadText('tamias-benchmark-report.html', html, 'text/html'));
  }
  // One set of counts per task, so every block describes the same records the same way.
  const byTask = useMemo(() => summarizeByTask(records), [records]);
  const exportButtons = records.length > 0 && (
    <>
      <Button variant="ghost" size="xs" onClick={() => downloadText('tamias-benchmark.csv', recordsToCsv([...all]), 'text/csv')}>
        <Download /> CSV
      </Button>
      <Button
        variant="ghost"
        size="xs"
        onClick={() => downloadText('tamias-benchmark.json', recordsToJson([...all]), 'application/json')}
      >
        <Download /> JSON
      </Button>
      {/* With an answer on the page, its Export report is the one report action. */}
      {!answer && (
        <Button variant="ghost" size="xs" onClick={downloadReport}>
          <Download /> Report
        </Button>
      )}
      <Button variant="ghost" size="xs" onClick={() => void fullReport().then(printHtml)}>
        <Printer /> Print or save as PDF
      </Button>
      {onClear && (
        <Button variant="ghost" size="xs" onClick={onClear}>
          Clear results
        </Button>
      )}
    </>
  );

  return (
    <>
            {files}
            {counted.setAside > 0 && (
              <InlineMessage>
                {setAsideText(counted.setAside, counted.fromOtherFile)} The CSV and JSON include every result in the chosen files.
              </InlineMessage>
            )}
            {counted.splitFiles.length > 0 && <InlineMessage>{splitText(counted.splitFiles)}</InlineMessage>}
            <ComparisonAnswer
              answer={answer}
              action={
                <Button variant="outline" size="sm" onClick={downloadReport}>
                  <Download /> Export report
                </Button>
              }
            />
            <Block
              title="Segmentation runs"
              anchor={LEADERBOARD_RUNS_ANCHOR}
              description={
                byTask.segmentation.runs > 0
                  ? `${count(byTask.segmentation.runs, 'run')} on ${count(byTask.segmentation.cases, 'case')} from ${count(byTask.segmentation.models, 'model')}`
                  : undefined
              }
              actions={exportButtons}
            >
              {summary.length === 0 ? (
                <EmptyState compact title="No segmentation runs yet">
                  {byTask.sentence} Classification runs are compared under Paired model comparison and Statistical
                  comparison below.
                </EmptyState>
              ) : (
                <Table aria-label="Mean scores per model">
                  <THead>
                    <tr>
                      <Th>Model</Th>
                      <Th numeric>Cases</Th>
                      {(['dice', 'hd95', 'assd', 'inference-time', 'iou'] as const).map((id) => (
                        <Th key={id} numeric>
                          <Term id={id} variant="short" />
                          <span className="block font-normal text-muted">Case mean</span>
                        </Th>
                      ))}
                    </tr>
                  </THead>
                  <tbody>
                    {summary.map((m) => (
                      <Tr key={`${m.modelName}@${m.modelVersion}`}>
                        <Td className="font-medium">
                          {m.modelName} <span className="font-normal text-muted">{m.modelVersion}</span>
                        </Td>
                        <Td numeric>{m.cases}</Td>
                        <Td numeric>
                          <CaseMean value={fmt(m.meanDice)} n={m.casesWith.dice} of={m.cases} />
                        </Td>
                        <Td numeric>
                          <CaseMean value={fmt(m.meanHd95Mm, 1)} n={m.casesWith.hd95} of={m.cases} />
                        </Td>
                        <Td numeric>
                          <CaseMean value={fmt(m.meanAssdMm, 1)} n={m.casesWith.assd} of={m.cases} />
                        </Td>
                        <Td numeric>{fmt(m.meanInferMs, 0)}</Td>
                        <Td numeric>
                          <CaseMean value={fmt(m.meanIou)} n={m.casesWith.iou} of={m.cases} />
                        </Td>
                      </Tr>
                    ))}
                  </tbody>
                </Table>
              )}
            </Block>
            {band && (
              <Block
                title="Against reader variability"
                description={`Each reader pair's mean Dice: ${fmt(band.min)} to ${fmt(band.max)}, mean ${fmt(band.mean)} (${count(band.pairs, 'pair')} on ${count(band.cases, 'case')}). Each model is set against the pairs on the cases it shares with them.`}
              >
                {againstReaders.length === 0 ? (
                  <p className="text-body-sm text-muted">No segmentation runs to set against the readers yet.</p>
                ) : (
                  <ul className="space-y-1">
                    {againstReaders.map((m) => (
                      <li key={`${m.modelName}@${m.modelVersion}`}>
                        {m.sentence}
                      </li>
                    ))}
                  </ul>
                )}
                <p className="text-body-sm text-muted">{READER_BAND_NOTE}</p>
              </Block>
            )}
            <Block title="Paired model comparison">
              <ModelComparePanel paired={paired} onShowDeLong={() => showBlock(STATS_ANCHOR)} />
            </Block>
            <Block
              anchor={STATS_ANCHOR}
              title="Statistical comparison"
              description="DeLong for two runs’ AUROCs; corrected t-tests, Wilcoxon and a Bayesian comparison for two models."
            >
              <BenchmarkStatsPanel records={records} />
            </Block>
            <Block title="AUROC comparison" description="DeLong test on imported per-case scores; McNemar for paired classifiers.">
              <BenchmarkRocComparePanel />
            </Block>
    </>
  );
});

/** FrameOfReferenceUID of a display set's first instance, when OHIF has it. */
function frameOfReferenceOf(instance: Record<string, unknown> | undefined): string | undefined {
  const v = instance?.FrameOfReferenceUID;
  return typeof v === 'string' && v ? v : undefined;
}

export function BenchmarkWorkspace({
  nav,
  hidden,
  onOpenPanel,
  onRoute,
  onRemember,
}: {
  nav: NavState;
  hidden: boolean;
  onOpenPanel(p: PanelId<'evaluate'>): void;
  /**
   * Open a step of New comparison or a saved comparison (`sub`); `replace`
   * rewrites the address in place instead of adding a history entry.
   */
  onRoute(panel: 'new' | 'result', sub: string, replace?: boolean): void;
  /**
   * Change Evaluate's page without showing it: no address write and no view
   * switch (a redirect or a finished run while another view is on screen).
   */
  onRemember(panel: 'new' | 'result', sub: string): void;
}) {
  const page = nav.panel.evaluate ?? 'comparisons';
  const sub = nav.sub.evaluate;
  const comparisons = useComparisonStore((s) => s.list);
  const comparisonsLoaded = useComparisonStore((s) => s.loaded);
  const removeComparisons = useComparisonStore((s) => s.remove);
  const [clearing, setClearing] = useState(false);
  const openClear = useCallback(() => setClearing(true), []);
  const profileId = useBenchmarkStore((s) => s.currentProfileId);
  const reference = useBenchmarkStore((s) => s.reference);
  const setReference = useBenchmarkStore((s) => s.setReference);
  const records = useBenchmarkStore((s) => s.records);
  const recordsRead = useBenchmarkStore((s) => s.recordsRead);
  const setRecords = useBenchmarkStore((s) => s.setRecords);
  const addRecord = useBenchmarkStore((s) => s.addRecord);

  const result = useAppStore((s) => s.result);
  const volume = useAppStore((s) => s.volume);
  const model = useAppStore((s) => s.model);
  const runMeta = useAppStore((s) => s.runMeta);
  const backend = useAppStore((s) => s.backend);
  const segmentations = useAppStore((s) => s.segmentations);
  // Viewer segmentations used as reference / prediction ('' = none picked).
  const [refSegId, setRefSegId] = useState('');
  const [predSegId, setPredSegId] = useState('');

  const entries = useRegistry();
  // The dataset reports include, from Library (lib/datasets/store.ts reportDataset):
  // a comparison's own at the version it used, else the one moved from Evaluate.
  const library = useDatasets(profileId).list;
  const dicomDataset = useMemo(() => reportDataset(library), [library]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [surface, setSurface] = useState(true);
  const [diffSlice, setDiffSlice] = useState<DiffSlice | null>(null);
  const [lastScore, setLastScore] = useState<{ result: MultiLabelResult; names: (LabelNames | undefined)[] } | null>(null);
  const [scoring, setScoring] = useState<AbortController | null>(null);
  const labelSchema = useLabelSchemaStore((st) => st.schema);
  /** The list `labelSchema` belongs to, stamped on each result (Evaluate notes results scored with another). */
  const scoringList = useLabelSchemaStore((st) => activeList(st.record));

  /** Set the reference, mapped onto the label schema when one is active, and say how its labels matched. */
  function adoptReference(r: ReferenceSnapshot, message: string) {
    if (!labelSchema) {
      setReference(r);
      setNotice(message);
      return;
    }
    const [a] = alignToLabelSchema([{ mask: r.mask, ...(r.segmentNames ? { names: r.segmentNames } : {}) }], labelSchema);
    setReference({ ...r, mask: a!.mask, segmentNames: a!.names });
    setNotice(`${message} ${describeMatches(a!.matches, labelSchema.name)}`);
  }

  useEffect(() => {
    let cancelled = false;
    if (profileId) {
      void listRecords(profileId).then((r) => {
        if (!cancelled) setRecords(r);
      });
    }
    return () => {
      cancelled = true;
    };
  }, [profileId, setRecords]);

  function captureResultReference() {
    setError(null);
    if (!result) {
      setError('No inference result to capture. Run a model first.');
      return;
    }
    adoptReference(
      {
        source: 'result',
        label: `${model?.manifest.name ?? 'model'} output`,
        mask: new Uint8Array(result.mask),
        dims: result.dims,
        spacing: result.spacing,
        ...(model ? { segmentNames: { ...model.manifest.output.labels } } : {}),
      },
      'Captured current result as the reference.'
    );
  }

  async function onImportReferenceFile(file: File | undefined) {
    setError(null);
    if (!file) return;
    setBusy('Loading reference mask…');
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const name = file.name.toLowerCase();
      const isDicom = name.endsWith('.dcm') || (bytes.length > 132 && bytes[128] === 0x44 && bytes[129] === 0x49 && bytes[130] === 0x43 && bytes[131] === 0x4d);
      if (isDicom) {
        // Try DICOM-SEG first (self-geometric); fall back to RTSTRUCT which needs
        // the loaded reference image's grid (origin/spacing/dims) to rasterize.
        let out: {
          mask: Uint8Array;
          dims: [number, number, number];
          spacing?: [number, number, number];
          segmentNames?: Record<number, string>;
          note?: string;
        };
        const open = volume && {
          seriesInstanceUID: volume.seriesInstanceUID,
          frameOfReferenceUID: frameOfReferenceOf(ohifBridge.findDisplaySetForSeries(volume.seriesInstanceUID)?.instance),
        };
        // A DICOM-SEG is placed by its own geometry onto the grid of the open series (issue #174).
        const ds = volume ? ohifBridge.findDisplaySetForSeries(volume.seriesInstanceUID) ?? ohifBridge.tryActiveDisplaySet() : null;
        let target: VolumeGeometry | undefined;
        let noGrid: unknown = null;
        try {
          target = ds ? await ohifBridge.geometryOf(ds) : undefined;
        } catch (e) {
          noGrid = e;
        }
        // Checked, parsed and read in a worker: a large SEG would hold the page for seconds (#188).
        const read = await readDicomReferenceInWorker(bytes, target, open || undefined);
        if (read.kind === 'problem') {
          setError(read.message);
          return;
        }
        if (read.kind === 'seg') {
          if (noGrid) throw noGrid;
          out = read.seg;
        } else {
          if (!volume) throw new Error('RTSTRUCT needs the reference image loaded first (for its grid).');
          const rt = readRtStruct(bytes, {
            origin: volume.meta.origin,
            spacing: volume.meta.spacing,
            dims: volume.meta.dims,
          });
          out = { mask: rt.mask, dims: rt.dims, spacing: volume.meta.spacing };
        }
        adoptReference(
          {
            source: 'volume',
            label: file.name,
            mask: out.mask,
            dims: out.dims,
            spacing: out.spacing ?? (volume?.meta.spacing ?? [1, 1, 1]),
            ...(out.segmentNames && Object.keys(out.segmentNames).length ? { segmentNames: out.segmentNames } : {}),
          },
          `Loaded DICOM reference "${file.name}" (${out.dims.join('×')}).${out.note ? ` ${out.note}` : ''}`
        );
        return;
      }
      if (volume) {
        // Bring the file onto the grid of the series shown in the viewer
        // (OHIF slice order), so it lines up voxel-for-voxel with masks read
        // from the viewer.
        const src = await readVolumeFile(file.name, bytes);
        // A mask an earlier version saved from a file with no orientation is not scored mirrored (#176).
        const legacy = legacyNoOrientationMaskProblem(src, sourceVolumeFor(volume.seriesInstanceUID));
        if (legacy) {
          setError(legacy);
          return;
        }
        const labels = new Uint16Array(src.voxels.length);
        for (let i = 0; i < labels.length; i++) labels[i] = Math.max(0, Math.round(src.voxels[i] as number));
        const ds = ohifBridge.tryActiveDisplaySet();
        if (!ds) throw new Error('No series is displayed in the viewer.');
        const grid = await ohifBridge.geometryOf(ds);
        const res = resampleLabelsToGeometry({ labels, dims: src.dims, affineRas: src.affineRas }, grid);
        const mask = new Uint8Array(res.length);
        for (let i = 0; i < res.length; i++) mask[i] = Math.min(255, res[i]!);
        adoptReference(
          { source: 'volume', label: file.name, mask, dims: grid.dims, spacing: grid.spacing },
          `Loaded reference mask "${file.name}" on the viewer grid (${grid.dims.join('×')}).`
        );
        return;
      }
      const nm = await readNiftiMask(bytes, file.name);
      adoptReference(
        { source: 'volume', label: file.name, mask: nm.mask, dims: nm.dims, spacing: nm.spacing },
        `Loaded reference mask "${file.name}" (${nm.dims.join('×')}).`
      );
    } catch (e) {
      setError(`Could not read reference mask: ${(e as Error).message}`);
    } finally {
      setBusy(null);
    }
  }

  /** Read an OHIF segmentation as a uint8 mask on its series grid. */
  async function readViewerMask(segmentationId: string) {
    const seg = await ohifBridge.readSegmentation(segmentationId);
    const mask = new Uint8Array(seg.labels.length);
    for (let i = 0; i < mask.length; i++) mask[i] = Math.min(255, seg.labels[i]!);
    const label = segmentations.find((x) => x.segmentationId === segmentationId)?.label ?? segmentationId;
    return { mask, dims: seg.dims, spacing: seg.spacing, label, names: segmentNameMap(seg.segments) };
  }

  async function captureViewerReference() {
    setError(null);
    const id = refSegId || segmentations[0]?.segmentationId;
    if (!id) {
      setError('No segmentation in the viewer. Load or draw a ground-truth segmentation first.');
      return;
    }
    try {
      const m = await readViewerMask(id);
      adoptReference(
        { source: 'volume', label: m.label, mask: m.mask, dims: m.dims, spacing: m.spacing, segmentNames: m.names },
        `Captured viewer segmentation "${m.label}" as the reference.`
      );
    } catch (e) {
      setError(`Could not read the segmentation: ${(e as Error).message}`);
    }
  }

  async function onScore() {
    setError(null);
    setNotice(null);
    if (!result && !predSegId) {
      setError('No current inference result to score. Run a model in the viewer first.');
      return;
    }
    if (!reference) {
      setError('Capture a reference first (ground-truth volume or a prior model output).');
      return;
    }
    setBusy(surface ? 'Scoring. Surface distances can take half a minute on large volumes.' : 'Scoring…');
    const abort = new AbortController();
    setScoring(abort);
    try {
      // Prediction: the latest model output, or a segmentation from the viewer
      // (for example the model output after manual correction).
      const raw = predSegId
        ? { ...(await readViewerMask(predSegId)), elapsedMs: 0 }
        : {
            mask: result!.mask,
            dims: result!.dims,
            spacing: result!.spacing,
            elapsedMs: result!.elapsedMs,
            names: model?.manifest.output.labels as LabelNames | undefined,
          };
      // The model's result under the label mapping saved for it in Review is the list's labels (#170);
      // with none saved, its own labels, matched to the list by name as the batch matches them.
      const prepared = !predSegId && model ? await scoringPrediction(profileId!, model, scoringList, raw.mask) : null;
      const mapped = prepared?.record ? { record: prepared.record } : null;
      // Under a label schema both sides are mapped onto its values first (the batch scores the same way).
      const pair = scoringPair(
        { mask: prepared?.mask ?? raw.mask, ...((prepared?.names ?? raw.names) ? { names: prepared?.names ?? raw.names } : {}) },
        { mask: reference.mask, ...(reference.segmentNames ? { names: reference.segmentNames } : {}) },
        labelSchema
      );
      const pred = { ...raw, mask: pair.pred.mask, names: pair.pred.names };
      const ref = pair.ref;
      const labels = pair.labels;
      const t0 = performance.now();
      const metrics = await runScoring({
        refMask: ref.mask,
        refGrid: { dims: reference.dims, spacing: reference.spacing },
        predMask: pred.mask,
        predGrid: { dims: pred.dims, spacing: pred.spacing },
        labels,
        options: { surface },
      }, abort.signal);
      const metricMs = performance.now() - t0;
      const caseMeta = dicomCaseMeta(volume);
      // Pseudonymous key, to match this case with the readers' range.
      const caseKey = await volumeCaseKey(profileSalt(profileId!), volume);

      const record: BenchmarkRecord = {
        schema: 'tamias.benchmark.v1',
        id: crypto.randomUUID(),
        profileId: profileId!,
        datasetName: reference.label,
        task: 'segmentation',
        // The run's identity: an ensemble run without its mirror TTA is another model than one with it.
        model: runModelOf(model, runMeta?.model) ?? { name: 'current-model', version: 'unknown', sha256: '' },
        case: {
          caseId: volume?.name ?? 'current-case',
          imageName: volume?.name ?? 'current-case',
          referenceName: reference.label,
          // Which reader read the reference: records without it may predate the DICOM-SEG fix (#174, #188).
          referenceReader: REFERENCE_READER_VERSION,
          ...(caseKey ? { caseKey } : {}),
          ...(reference.consensus ? { referenceFingerprint: reference.consensus.fingerprint } : {}),
          ...(caseMeta ? { meta: caseMeta } : {}),
        },
        runtime: {
          provider: runMeta?.provider ?? 'wasm',
          inferMs: pred.elapsedMs,
          metricMs,
          totalMs: pred.elapsedMs + metricMs,
          // Stage times of the run being scored (not of a viewer segmentation).
          ...(!predSegId && runMeta?.timings ? stageTimes(runMeta.timings) : {}),
        },
        segmentation: metrics.perLabel,
        ...labelListStamp(scoringList),
        ...(mapped ? { labelMapping: mapped.record } : {}),
        env: captureEnv(backend, __APP_VERSION__),
        createdAt: new Date().toISOString(),
        appVersion: __APP_VERSION__,
      };
      await appendRecord(profileId!, record);
      addRecord(record);
      setLastScore({ result: metrics, names: [pred.names, ref.names] });
      setNotice(
        `Scored ${count(labels.length, 'label')}: mean Dice ${fmt(metrics.macroDice)}. Saved to the leaderboard.` +
          (mapped ? ` Scored as ${mapped.record.list} labels, with the saved label mapping.` : '') +
          (prepared?.note ? ` ${prepared.note}` : '')
      );
    } catch (e) {
      if (e instanceof ScoringCancelled) setNotice('Scoring cancelled. Nothing was saved.');
      else setError(`Scoring failed: ${(e as Error).message}`);
    } finally {
      setBusy(null);
      setScoring(null);
    }
  }

  function onShowDiff() {
    setError(null);
    if (!result || !reference) {
      setError('Need both a current result and a captured reference to show the difference.');
      return;
    }
    try {
      // Bring the reference onto the result's grid, then build a categorical
      // agreement map (green = both, blue = only result, pink = only reference).
      const aligned = alignToPrediction(
        reference.mask,
        { dims: reference.dims, spacing: reference.spacing },
        result.mask,
        { dims: result.dims, spacing: result.spacing },
      );
      const d = diffVolume(result.mask, aligned.ref);
      const dims: [number, number, number] = [aligned.dims[0], aligned.dims[1], aligned.dims[2]];
      setDiffSlice(maxDisagreementSlice(d.diff, dims));
      setNotice(
        `Difference: IoU ${fmt(d.agreeFraction)}; ${d.aOnly.toLocaleString('en')} voxels only in the result, ${d.bOnly.toLocaleString('en')} only in the reference.`
      );
    } catch (e) {
      setError(`Could not compute difference: ${(e as Error).message}`);
    }
  }

  /** "Try with example data": the bundled segmentation results, through the normal import path. */
  async function loadExampleResults() {
    await addExampleResults(profileId);
  }

  /**
   * Empty state for pages that compare scored runs (Leaderboard, Analysis).
   * After the example loads, focus moves to the block with id `focusId` (the
   * first one present, when several are given).
   */
  const noRuns = (title: string, sentence: string, focusId?: string | readonly string[]) => (
    <EmptyState
      title={title}
      actions={
        <Button variant="primary" onClick={() => onOpenPanel('import')}>
          <Upload /> Import results
        </Button>
      }
      example={{ onLoad: loadExampleResults, ...(focusId ? { focusTarget: () => firstElement(focusId) } : {}) }}
      template={{ file: RESULTS_TEMPLATE }}
    >
      {sentence}
    </EmptyState>
  );

  async function onClearRecords(alsoDelete: readonly string[]) {
    await clearRecords(profileId!);
    setRecords([]);
    if (alsoDelete.length) await removeComparisons(alsoDelete);
  }
  const clearDialog = clearing && (
    <ClearResultsDialog
      records={records.length}
      using={comparisonsUsing(comparisons, records)}
      onClose={() => setClearing(false)}
      onClear={(alsoDelete) => {
        setClearing(false);
        void onClearRecords(alsoDelete);
      }}
    />
  );

  /**
   * A step of New comparison; `replace` for a redirect (no new history entry).
   * A redirect is from the step on screen: when the address has moved on
   * meanwhile (a link opened right after a profile switch, its hashchange not
   * handled yet), the address wins and the redirect is dropped (false). The
   * setup checks the step again once the address is shown.
   */
  /**
   * Whether Evaluate is on screen now. A callback made with an older render
   * (a finished read or run) can still see it shown after the address moved
   * to another view, so the address decides as well.
   */
  function shownNow(): boolean {
    return !hidden && addressNames('evaluate', nav);
  }

  function openStep(step: SetupStep, replace = false): boolean {
    const path = setupPath(step);
    // Hidden (another view on screen, e.g. after a profile switch or a
    // reload): only Evaluate's remembered step changes, so it is valid when
    // Evaluate is shown, and the address and the view stay put.
    if (replace && !shownNow()) {
      onRemember('new', path);
      return true;
    }
    if (replace && !redirectAddress(navToHash(selectRoute(nav, 'evaluate', 'new', path)), nav)) return false;
    onRoute('new', path, replace);
    return true;
  }
  const setup = page === 'new' ? parseSetupPath(sub) : null;
  const comparison = page === 'result' ? parseComparisonPath(sub) : null;
  // A saved comparison's Statistics, Subgroups and Report tabs: today's
  // Leaderboard details, Analysis and Governance, for its own results.
  const comparisonViews: ComparisonViews = {
    statistics: (paired, counted, all, c) => (
      <ResultsDetails
        paired={paired}
        counted={counted}
        all={all}
        active={!hidden}
        entries={entries}
        dicomDataset={c.datasetRef ? reportDataset(library, c.datasetRef) : dicomDataset}
      />
    ),
    subgroups: (bound) => <BenchmarkAnalysisPanel records={bound} profileId={profileId} subgroups={false} />,
    report: (bound, c) => (
      <BenchmarkGovernancePanel
        profileId={profileId}
        entries={entries}
        loadedModel={model}
        reference={reference}
        records={bound}
        comparison={{ name: c.name, models: c.models }}
        dataset={c.datasetRef ? reportDataset(library, c.datasetRef) : dicomDataset}
      />
    ),
  };

  return (
    <main hidden={hidden} data-view="evaluate" tabIndex={-1} className={cn('flex min-h-0 min-w-0 flex-1 outline-none', NARROW_MAIN)} aria-label="Evaluate">
      {/* New comparison has its own step list where the page list would be. */}
      {!setup && (
        // Narrower from 1024 to 1279 px, so the comparison tables beside it fit (#270).
        <LeftPanel
          width={NAV_WIDTH}
          collapsed={nav.collapsed.evaluate}
          label="Evaluate navigation"
          stackWhenNarrow
          className="lg:max-xl:!w-[200px]"
        >
          <SideNav
            title="Evaluate"
            items={NAV}
            value={isRoutePanel('evaluate', page) ? 'comparisons' : page}
            onChange={onOpenPanel}
          />
        </LeftPanel>
      )}
      {setup && (
        <NewComparison
          key={profileId ?? ''}
          profileId={profileId}
          step={setup.step}
          query={setup.query}
          onStep={openStep}
          onClose={() => onOpenPanel('comparisons')}
          readerMasks={
            <BenchmarkReadersPanel
              onUseAsReference={(r, message) => {
                adoptReference(r, message);
                onOpenPanel('score');
              }}
            />
          }
          hidden={hidden}
          onDone={(id) => (shownNow() ? onRoute('result', id) : onRemember('result', id))}
        />
      )}
      <div hidden={!!setup} className={cn('min-h-0 min-w-0 flex-1 overflow-y-auto bg-canvas', NARROW_CONTENT)}>
        {page === 'comparisons' && (
          <ComparisonsList
            list={comparisons}
            loaded={comparisonsLoaded}
            records={records}
            recordsRead={recordsRead}
            onNew={() => openStep('type')}
            onExample={() => onRoute('new', setupPath('review', { example: 'segmentation' }))}
            onOpenLeaderboard={() => onOpenPanel('leaderboard')}
            onSaveResults={(kind) =>
              onRoute('new', setupPath('cases', kind === 'segmentation' ? { kind, source: 'import' } : { kind }))
            }
          />
        )}
        {comparison && (
          <ComparisonPage
            key={comparison.id}
            id={comparison.id}
            tab={comparison.tab}
            active={!hidden}
            records={records}
            onBack={() => onOpenPanel('comparisons')}
            onTab={(tab) => onRoute('result', comparisonPath(comparison.id, tab))}
            views={comparisonViews}
          />
        )}
        <Page
          active={page === 'score'}
          title="Score cases"
          description="Score a model's output against a reference on the series open in Radiology, or run two models over many cases."
        >
          <BenchmarkGuide />
          <div className="grid gap-4 lg:grid-cols-2">
            <Block title="Reference" description="Ground truth, or another model's output to measure agreement.">
              <div className="flex flex-wrap items-center gap-2">
                {segmentations.length > 1 && (
                  <Select
                    value={refSegId}
                    onChange={(e) => setRefSegId(e.target.value)}
                    aria-label="Viewer segmentation to use as reference"
                    className="w-auto"
                  >
                    <option value="">Segmentation in the viewer (first)</option>
                    {segmentations.map((x) => (
                      <option key={x.segmentationId} value={x.segmentationId}>
                        {x.label}
                      </option>
                    ))}
                  </Select>
                )}
                {segmentations.length > 0 && (
                  <Button onClick={() => void captureViewerReference()}>
                    <Crosshair /> Use viewer segmentation
                  </Button>
                )}
                {result && (
                  <Button onClick={captureResultReference}>
                    <Crosshair /> Use current result
                  </Button>
                )}
              </div>
              <FilePicker
                label={segmentations.length > 0 || result ? 'Or load a ground-truth mask' : 'Ground-truth mask'}
                inputLabel="Ground-truth mask file"
                help="NIfTI (.nii, .nii.gz), DICOM-SEG or RTSTRUCT (.dcm)."
                accept=".nii,.nii.gz,.gz,.dcm"
                onFiles={(f) => void onImportReferenceFile(f[0])}
              />
              {reference ? (
                <div className="flex items-center justify-between gap-2 rounded-sm border border-line bg-raised px-2 py-1">
                  <span className="min-w-0 truncate">
                    <span className="text-fg">{reference.label}</span>
                    <span className="ml-2 text-body-sm text-muted tabular-nums">
                      {reference.dims.join(' × ')} · {reference.source === 'result' ? 'model output' : reference.consensus ? 'consensus' : 'mask'}
                    </span>
                  </span>
                  <Button variant="ghost" size="icon-sm" onClick={() => setReference(null)} aria-label="Clear the reference">
                    <Trash2 />
                  </Button>
                </div>
              ) : (
                <p className="text-body-sm text-muted">
                  No reference set. Load a ground-truth mask or use another model's output as the reference.
                </p>
              )}
            </Block>
            <Block title="Score the current result" description="Dice, IoU, HD95, ASSD and volume difference per label.">
              <Prerequisites
                title="Before you can score"
                items={scorePrerequisites({ hasPrediction: !!result || !!predSegId, hasReference: !!reference }).map((i) =>
                  i.id === 'prediction' && segmentations.length === 0
                    ? { ...i, action: <PrerequisiteLink href="#/review/radiology/run">Open a study</PrerequisiteLink> }
                    : i
                )}
              >
                {(result || predSegId) && reference && (
                  <Checkbox
                    checked={surface}
                    onChange={(e) => setSurface(e.target.checked)}
                    label="Compute surface distances (HD95, ASSD). Slower on large volumes."
                  />
                )}
                {segmentations.length > 0 && (
                  <Field label="Prediction">
                    <Select value={predSegId} onChange={(e) => setPredSegId(e.target.value)} aria-label="Prediction to score">
                      <option value="">Latest model result</option>
                      {segmentations.map((x) => (
                        <option key={x.segmentationId} value={x.segmentationId}>
                          Viewer: {x.label}
                        </option>
                      ))}
                    </Select>
                  </Field>
                )}
                <div className="flex flex-wrap items-start gap-2">
                  <ActionButton
                    variant="primary"
                    onClick={() => void onScore()}
                    disabled={!!busy || (!result && !predSegId) || !reference}
                    reason={
                      busy
                        ? null
                        : !result && !predSegId
                          ? 'Run a model or choose a viewer segmentation first.'
                          : !reference
                            ? 'Set a reference first.'
                            : null
                    }
                  >
                    <Play /> Score against reference
                  </ActionButton>
                  {result && reference && (
                    <Button onClick={onShowDiff} disabled={!!busy}>
                      <Crosshair /> Show difference
                    </Button>
                  )}
                </div>
              </Prerequisites>
              {busy && (
                <div className="space-y-1.5" role="status" aria-live="polite">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-body-sm text-muted">{busy}</span>
                    {scoring && (
                      <Button size="xs" variant="ghost" onClick={() => scoring.abort()}>
                        <X /> Cancel
                      </Button>
                    )}
                  </div>
                  <Progress aria-label="Scoring progress" />
                </div>
              )}
              {notice && <InlineMessage tone="success" role="status">{notice}</InlineMessage>}
              {error && <InlineMessage tone="danger">{error}</InlineMessage>}
              {lastScore && !busy && <ScoreTable result={lastScore.result} names={lastScore.names} />}
              {diffSlice && (
                <div className="rounded-sm border border-line p-2">
                  <MaskDiffCanvas slice={diffSlice} labelA="result" labelB="reference" />
                </div>
              )}
            </Block>
          </div>
          <Block title="Batch" description="Two models over many cases. Step through cases to see where they disagree.">
            <BenchmarkBatchPanel profileId={profileId!} entries={entries} />
          </Block>
        </Page>

        <Page
          active={page === 'import'}
          title="Import results"
          description="Bring in scores computed elsewhere: one row per case and model. No model runs, and nothing leaves this device."
        >
          <Block title="Results file">
            <BenchmarkResultsImportPanel />
          </Block>
        </Page>

        <Page
          active={page === 'study'}
          title="Product evaluation"
          description="Load the study files, check they cover the same exams, and lock an analysis plan before any result. Read on this device."
        >
          <StudyImportPage />
        </Page>

        <Page
          active={page === 'leaderboard'}
          title="Leaderboard"
          description="Models scored on the same cases, with paired tests, effect sizes and confidence intervals."
        >
          {records.length === 0 ? (
            <>
              {noRuns(
                'Your results will appear here',
                'Score cases or import results for two or more models; the ranking and paired tests appear here.',
                [ANSWER_ANCHOR, LEADERBOARD_RUNS_ANCHOR]
              )}
              <ScoresFileTools />
            </>
          ) : (
            <LeaderboardResults
              records={records}
              active={!hidden && page === 'leaderboard'}
              entries={entries}
              dicomDataset={dicomDataset}
              onClear={openClear}
            />
          )}
        </Page>

        <Page
          active={page === 'many-models'}
          title="Many models"
          description="Models scored on the same cases, ranked and tested per dataset, then compared across datasets."
        >
          <ManyModelsPage />
        </Page>

        <Page active={page === 'tasks'} title="Classification and detection">
          <div className="grid gap-4 xl:grid-cols-2">
            <Block title="Classification">
              <BenchmarkClassifyPanel />
            </Block>
            <Block title="Detection">
              <BenchmarkDetectionPanel />
            </Block>
          </div>
        </Page>

        <Page
          active={page === 'analysis'}
          title="Analysis and governance"
          description="Completeness, subgroups, concordance, case review and runtime; model cards, frozen comparisons and reference sets."
        >
          <p className="text-body text-muted">
            Datasets are in Library.{' '}
            <a href="#/library/datasets" className="text-accent underline-offset-2 hover:underline">
              Open datasets
            </a>
          </p>
          <Block title="Analysis">
            {records.length === 0 ? (
              noRuns(
                'Completeness and subgroups will appear here',
                'Score cases or import results; completeness, subgroups, concordance and case review follow.'
              )
            ) : (
              <BenchmarkAnalysisPanel records={records} profileId={profileId} />
            )}
          </Block>
          <Block
            title="Runtime and environments"
            description="Every model run on this profile, by browser, operating system, execution provider and GPU, with failures."
          >
            <BenchmarkRuntimePanel profileId={profileId} />
          </Block>
          <Block title="Governance">
            <BenchmarkGovernancePanel
              profileId={profileId}
              entries={entries}
              loadedModel={model}
              reference={reference}
              records={records}
              dataset={dicomDataset}
            />
          </Block>
        </Page>

        <Page
          active={page === 'reader-study'}
          title="Reader study"
          description="Readers read the same slides unaided and, after a washout, with the AI's read; agreement, accuracy and time."
        >
          <Block title="Reader study">
            <ReaderStudyPanel />
          </Block>
        </Page>

        <Page
          active={page === 'traces'}
          title="Agent traces"
          description="Score each step of a diagnostic agent's trace and find the cheapest fix for each failure."
        >
          <Block title="Traces">
            <TraceEvalPanel key={`traces-${profileId ?? ''}`} />
          </Block>
        </Page>
      </div>
      {clearDialog}
    </main>
  );
}

/**
 * Clear the Leaderboard's results, after a yes: says how many saved
 * comparisons use them (they would show "results were cleared") and offers
 * to delete those too.
 */
function ClearResultsDialog({
  records,
  using,
  onClose,
  onClear,
}: {
  records: number;
  using: readonly Comparison[];
  onClose(): void;
  onClear(alsoDelete: string[]): void;
}) {
  const [alsoDelete, setAlsoDelete] = useState(false);
  return (
    <ConfirmDialog
      title="Clear all results?"
      description={`${count(records, 'result')} in this profile are removed from this device. Export them first to keep a copy.`}
      confirmLabel="Clear results"
      onClose={onClose}
      onConfirm={() => onClear(alsoDelete ? using.map((c) => c.id) : [])}
    >
      {using.length > 0 && (
        <div className="space-y-2">
          <p className="text-body text-fg">
            {using.length === 1 ? '1 saved comparison uses' : `${using.length} saved comparisons use`} these results. Without
            them {using.length === 1 ? 'it shows' : 'they show'} no scores.
          </p>
          <Checkbox
            label={using.length === 1 ? 'Delete that comparison too' : `Delete those ${using.length} comparisons too`}
            checked={alsoDelete}
            onChange={(e) => setAlsoDelete(e.target.checked)}
          />
        </div>
      )}
    </ConfirmDialog>
  );
}
