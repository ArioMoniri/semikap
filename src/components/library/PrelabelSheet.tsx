/**
 * "Label a folder" (Library › a segmentation model's Details): run the model
 * over every NIfTI image of a folder and write one mask per image, with its
 * labels file and one `prelabel.json`, into a folder the reader chooses, or
 * into one zip where the browser cannot write to folders
 * (src/lib/prelabel/run.ts).
 *
 * Three choices, top to bottom: the folder of images, where to save, and the
 * label check. The label check is the Run step's label mapping (Review ›
 * Run): with a model of several labels under the active label list, the
 * mapping saved for this model and list is applied by label name; when none
 * is saved, or it is out of date, the run waits until the reader checks it
 * in the same "Match labels" sheet. It never runs with a stale mapping.
 *
 * Where to save: files an earlier run wrote there (listed in its record with
 * the size and SHA-256 they still have) are replaced, and the sheet names
 * them; any other file of the same name is kept, and the run takes the next
 * free name (`-2`). Names compare without case or Unicode form.
 *
 * While it runs: case n of N, time left after the first case, Stop (the case
 * under way finishes and is written). Another view of the app can be opened
 * meanwhile: the sheet steps aside and the run goes on. Closing or reloading
 * the tab asks first; the sheet going away (the model removed, the profile
 * switched) stops the run: the case under way is dropped and the record says
 * which cases are done.
 * Then the summary: done, failed (with the reason) and not started, and
 * where the files are; when the folder stopped taking files, it says so and
 * names only what was written (src/lib/prelabel/summary.ts). Nothing is uploaded and nothing is kept in
 * the profile but the mapping the reader confirms.
 *
 * Scores (#135, off by default): the margin between the top two class scores per image and
 * slice (src/lib/inference/margins.ts), written to prelabel.json; at the end each row says its
 * margin and least sure slice, and the list can be sorted least sure first. A model run on the
 * whole volume, or with one class, says "Not available" and the sort is off.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import * as Comlink from 'comlink';
import { FolderOpen, Play, Square, TriangleAlert } from 'lucide-react';
import type { InferenceApi, InferenceInputs } from '../../workers/inference.worker';
import { reusingRuns } from '../../lib/inference/worker-runs';
import type { LibraryModel } from '../../lib/registry/library';
import { loadTaskModel, type ModelLoad } from '../../lib/registry/library-actions';
import type { ModelRecord } from '../../lib/state/store';
import { useBenchmarkStore } from '../../lib/state/benchmarkStore';
import { useLabelSchemaStore } from '../../lib/labels/store';
import { activeList, type LabelList } from '../../lib/labels/lists';
import {
  describeRows,
  draftMapping,
  leftOutText,
  loadMapping,
  mappingApplies,
  modelLabelsOf,
  saveMapping,
  type MappingDraft,
  type MappingRow,
  type SavedMapping,
} from '../../lib/labels/mapping';
import { pickDirectory } from '../../lib/fs/filesystem';
import { downloadBlob } from '../../lib/ui/download';
import { count } from '../../lib/ui/format';
import { watchWorker } from '../../lib/diagnostics/crash-log';
import { dicomFiles, earlierFilesOf, planOutput, prelabelCases, skippedOutputs, PRELABEL_FILE, type FileDigest, type OutputFolderState, type OutputPlan, type PrelabelCase } from '../../lib/prelabel/cases';
import { canSortLeastSure, imagesText, leastSureFirst, marginRowText, nameList, problemText, whereText } from '../../lib/prelabel/summary';
import { MARGIN_DESCRIPTION, marginUnavailable } from '../../lib/inference/margins';
import { modelLabelProblem } from '../../lib/prelabel/label-case';
import { runPrelabel, type PrelabelProgress, type PrelabelRunResult } from '../../lib/prelabel/run';
import { folderSink, outputFolderState, ZipSink, type PrelabelSink, type WritableDirectory } from '../../lib/prelabel/sinks';
import type { CaseEntry } from '../../lib/prelabel/report';
import { Button } from '../ui/Button';
import { FilePicker } from '../ui/FilePicker';
import { CollapsibleSection } from '../ui/Collapsible';
import { InlineMessage } from '../ui/Panel';
import { Checkbox } from '../ui/Input';
import { Progress } from '../ui/Progress';
import { Sheet } from '../ui/Sheet';
import { StatusDot } from '../ui/Tag';
import { LabelMappingSheet } from './LabelMappingSheet';
import { noValueWarning } from '../../lib/inference/non-finite';

/** The images of the chosen folder: names, and how to read one when its case starts. */
interface ChosenImages {
  folder: string;
  cases: PrelabelCase[];
  /** Subfolders at the top of the folder (not read). */
  subfolders: number;
  /** Masks and labels files at the top of the folder (not read as images). */
  skipped: number;
  /** DICOM files at the top of the folder (not read). */
  dicom: number;
  read(c: PrelabelCase): Promise<Uint8Array>;
}

type Output = { kind: 'folder'; folder: string; dir: WritableDirectory } | { kind: 'zip' };

interface DirHandle extends WritableDirectory {
  name: string;
  values(): AsyncIterable<{ kind: string; name: string; getFile?(): Promise<File> }>;
}

const canPickFolder = () => typeof window !== 'undefined' && 'showDirectoryPicker' in window;

/** The top-level files of a folder handle, read lazily. */
async function imagesOfHandle(dir: DirHandle): Promise<ChosenImages> {
  const files = new Map<string, () => Promise<File>>();
  let subfolders = 0;
  for await (const entry of dir.values()) {
    if (entry.kind === 'file' && entry.getFile) files.set(entry.name, () => entry.getFile!());
    else if (entry.kind === 'directory') subfolders++;
  }
  return {
    folder: dir.name,
    cases: prelabelCases([...files.keys()]),
    subfolders,
    skipped: skippedOutputs([...files.keys()]),
    dicom: dicomFiles([...files.keys()]),
    read: async (c) => new Uint8Array(await (await files.get(c.imageName)!()).arrayBuffer()),
  };
}

/** Files from a folder input (`webkitdirectory`): the ones at its top level. */
function imagesOfInput(list: readonly File[]): ChosenImages | null {
  const files = new Map<string, File>();
  const subfolders = new Set<string>();
  let folder = '';
  for (const f of list) {
    const parts = (f.webkitRelativePath || f.name).split('/');
    folder ||= parts.length >= 2 ? parts[0]! : '';
    if (parts.length > 2) {
      subfolders.add(parts[1]!);
      continue;
    }
    files.set(f.name, f);
  }
  if (files.size === 0 && subfolders.size === 0) return null;
  return {
    folder: folder || 'the folder',
    cases: prelabelCases([...files.keys()]),
    subfolders: subfolders.size,
    skipped: skippedOutputs([...files.keys()]),
    dicom: dicomFiles([...files.keys()]),
    read: async (c) => new Uint8Array(await files.get(c.imageName)!.arrayBuffer()),
  };
}

/** The plan for a folder, with what it already holds: what is replaced, what is kept. */
async function folderPlan(dir: WritableDirectory, cases: readonly PrelabelCase[]): Promise<{ plan: OutputPlan; state: OutputFolderState }> {
  const state = await outputFolderState(dir);
  return { plan: planOutput(cases, state), state };
}

const plural = (n: number, one: string, many = `${one}s`) => count(n, one, many);

function summaryText(entries: readonly CaseEntry[]): string {
  const n = (s: CaseEntry['status']) => entries.filter((e) => e.status === s).length;
  return `${n('done')} done, ${n('failed')} failed, ${n('not started')} not started.`;
}

/** The mapping state for the run: not needed, ready, or waiting to be checked. */
type MappingState =
  | { kind: 'none'; text: string }
  | { kind: 'loading' }
  | { kind: 'check'; draft: MappingDraft; list: LabelList; reason: string }
  | { kind: 'ready'; draft: MappingDraft; list: LabelList };

export function PrelabelSheet({ model: m, onClose }: { model: LibraryModel; onClose(): void }) {
  const profileId = useBenchmarkStore((s) => s.currentProfileId);
  const list = useLabelSchemaStore((s) => activeList(s.record));
  const [load, setLoad] = useState<ModelLoad<ModelRecord> | null>(null);
  const [images, setImages] = useState<ChosenImages | null>(null);
  const [output, setOutput] = useState<Output | null>(canPickFolder() ? null : { kind: 'zip' });
  const [saved, setSaved] = useState<SavedMapping | null | undefined>(undefined);
  const [checking, setChecking] = useState(false);
  const [progress, setProgress] = useState<PrelabelProgress | null>(null);
  const [phase, setPhase] = useState<'setup' | 'running' | 'finished'>('setup');
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState('');
  const [zip, setZip] = useState<Blob | null>(null);
  const [result, setResult] = useState<PrelabelRunResult | null>(null);
  const [plan, setPlan] = useState<OutputPlan | null>(null);
  /** Work out the margin between the top two class scores per case and slice (#135). */
  const [margins, setMargins] = useState(false);
  /** Whether the last run worked out margins (the choice can change after the run). */
  const [ranWithMargins, setRanWithMargins] = useState(false);
  const [leastSureOrder, setLeastSureOrder] = useState(false);
  const cancel = useRef(false);
  const abort = useRef<AbortController | null>(null);
  const stopButton = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);

  // Library stays mounted when another view is shown: the sheet is not shown over that view,
  // and the run goes on; back in Library it is there again.
  const anchor = useRef<HTMLSpanElement>(null);
  const [away, setAway] = useState(false);
  useEffect(() => {
    const main = anchor.current?.closest('main');
    if (!main) return;
    const check = () => setAway(main.hidden);
    check();
    const watch = new MutationObserver(check);
    watch.observe(main, { attributes: true, attributeFilter: ['hidden'] });
    return () => watch.disconnect();
  }, []);
  // The sheet going away (the model removed, the profile switched) stops the run: the case under way is dropped, the record written.
  useEffect(() => () => abort.current?.abort(), []);
  // While it runs, closing or reloading the tab asks first.
  useEffect(() => {
    if (phase !== 'running') return;
    const ask = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', ask);
    return () => window.removeEventListener('beforeunload', ask);
  }, [phase]);
  // Focus follows the footer: Stop while it runs, Close at the end.
  useEffect(() => {
    if (phase === 'running') stopButton.current?.focus();
    if (phase === 'finished') closeButton.current?.focus();
  }, [phase]);

  useEffect(() => {
    if (!profileId) return;
    let live = true;
    void loadTaskModel(profileId, m.key).then(
      (r) => live && setLoad(r),
      (e: Error) => live && setError(`The model could not be loaded: ${e.message}`)
    );
    return () => {
      live = false;
    };
  }, [profileId, m.key]);

  const record = load?.kind === 'loaded' ? load.model : null;
  const labels = useMemo(() => record?.manifest.output.labels ?? {}, [record]);
  const mappingList = mappingApplies(labels, list) ? list : null;

  useEffect(() => {
    if (!profileId || !mappingList || !record) return;
    let live = true;
    void loadMapping(profileId, record.hash, mappingList.id).then((s) => live && setSaved(s));
    return () => {
      live = false;
    };
  }, [profileId, mappingList, record]);

  const mapping = useMemo((): MappingState => {
    const names = modelLabelsOf(labels).map((l) => l.name);
    if (!mappingList) {
      const own = names.length ? `The model’s own labels: ${names.join(', ')}.` : 'The model’s own labels.';
      return { kind: 'none', text: list && names.length === 1 ? `${own} Matched to ${list.schema.name} by name, as Review shows it.` : own };
    }
    if (saved === undefined) return { kind: 'loading' };
    const draft = draftMapping(labels, mappingList, saved);
    if (!draft.saved) return { kind: 'check', draft, list: mappingList, reason: `Not checked yet for ${mappingList.schema.name}.` };
    if (draft.stale) return { kind: 'check', draft, list: mappingList, reason: 'Out of date: the label list or the model changed since it was saved.' };
    return { kind: 'ready', draft, list: mappingList };
  }, [labels, mappingList, list, saved]);

  const confirmMapping = useCallback(
    async (rows: MappingRow[]) => {
      if (!record || mapping.kind === 'none' || mapping.kind === 'loading') return;
      setChecking(false);
      const next: SavedMapping = { rows, model: { ...record.manifest.output.labels }, savedAt: new Date().toISOString() };
      if (profileId) {
        await saveMapping(profileId, record.hash, mapping.list.id, next);
        setSaved(await loadMapping(profileId, record.hash, mapping.list.id));
      } else setSaved(next);
    },
    [record, mapping, profileId]
  );

  async function chooseImages() {
    setError('');
    try {
      const dir = await (window as unknown as { showDirectoryPicker(o: { mode: 'read' }): Promise<DirHandle> }).showDirectoryPicker({ mode: 'read' });
      setImages(await imagesOfHandle(dir));
    } catch (e) {
      if ((e as DOMException).name !== 'AbortError') setError(`The folder could not be read: ${(e as Error).message}`);
    }
  }

  async function chooseOutput() {
    setError('');
    try {
      const dir = (await pickDirectory()) as unknown as (DirHandle & FileSystemDirectoryHandle) | null;
      if (!dir) return;
      setOutput({ kind: 'folder', folder: dir.name, dir });
    } catch (e) {
      setError(`That folder cannot be written to: ${(e as Error).message}`);
    }
  }

  // What the output folder holds: the files of an earlier run this one replaces, and files it keeps.
  const outDir = output?.kind === 'folder' ? output.dir : null;
  useEffect(() => {
    setPlan(null);
    if (!outDir || !images) return;
    let live = true;
    void folderPlan(outDir, images.cases).then(
      (p) => live && setPlan(p.plan),
      (e: Error) => live && setError(`That folder could not be read: ${e.message}`)
    );
    return () => {
      live = false;
    };
  }, [outDir, images]);

  const problem = record ? modelLabelProblem(record.manifest) : null;
  const noMargin = record ? marginUnavailable(record.manifest) : null;
  const wantMargins = margins && !noMargin;
  const notReady =
    !profileId
      ? 'Open a profile first.'
      : load?.kind === 'missing'
        ? 'The model file is not in this browser. Add it again in Library.'
        : load?.kind === 'confirm'
          ? 'This model’s settings need to be confirmed for this profile. Choose Run in Review and confirm them.'
          : problem;
  const imageCount = images?.cases.length ?? 0;
  const canRun =
    !!record && !notReady && imageCount > 0 && !!output && (output.kind === 'zip' || !!plan) && mapping.kind !== 'check' && mapping.kind !== 'loading';

  async function run() {
    if (!record || !images || !output || !canRun) return;
    cancel.current = false;
    setStopping(false);
    setError('');
    setZip(null);
    setResult(null);
    setRanWithMargins(wantMargins);
    setLeastSureOrder(false);
    // Read the folder again just before writing: a file that came since is kept too.
    let cases = images.cases;
    let recordName = PRELABEL_FILE;
    let earlierFiles: FileDigest[] = [];
    if (output.kind === 'folder') {
      try {
        const { plan: now, state } = await folderPlan(output.dir, images.cases);
        setPlan(now);
        cases = now.cases;
        recordName = now.recordName;
        earlierFiles = earlierFilesOf(state, now);
      } catch (e) {
        setError(`That folder could not be read: ${(e as Error).message}`);
        return;
      }
    }
    const controller = new AbortController();
    abort.current = controller;
    const stopped = new Promise<never>((_, reject) =>
      controller.signal.addEventListener('abort', () => reject(new DOMException('Stopped', 'AbortError')), { once: true })
    );
    stopped.catch(() => {});
    setPhase('running');
    let worker: Worker | null = null;
    let api: Comlink.Remote<InferenceApi> | null = null;
    const quiet = Comlink.proxy(() => {});
    const infer = async (inputs: InferenceInputs) => {
      if (!worker) {
        worker = watchWorker(new Worker(new URL('../../workers/inference.worker.ts', import.meta.url), { type: 'module' }), 'inference');
        api = Comlink.wrap<InferenceApi>(worker);
      }
      const v = inputs.voxels;
      // The voxels are not needed here once the worker has them: hand them over rather than copy.
      const own = v.byteOffset === 0 && v.byteLength === v.buffer.byteLength;
      // The model keeps its session from case to case (#162); the result must be this case's.
      const runs = reusingRuns(api!, 1, { transferVoxels: own });
      try {
        // Leaving the sheet does not wait for the model: the worker is stopped and the case dropped.
        return await Promise.race([runs.run(inputs, quiet), stopped]);
      } catch (e) {
        // A worker that failed may be out of memory: the next case gets a fresh one.
        worker?.terminate();
        worker = null;
        throw e;
      }
    };
    const sink: PrelabelSink = output.kind === 'folder' ? folderSink(output.dir) : new ZipSink();
    // A long run keeps the screen on where the browser allows it.
    const lock = await (navigator as Navigator & { wakeLock?: { request(t: 'screen'): Promise<{ release(): Promise<void> }> } }).wakeLock
      ?.request('screen')
      .catch(() => null);
    const left = () => controller.signal.aborted;
    try {
      const res = await runPrelabel({
        cases,
        read: images.read,
        model: { hash: record.hash, bytes: record.bytes, manifest: record.manifest, ...(record.members ? { members: record.members } : {}) },
        labelList: list,
        mapping: mappingList ? { list: mappingList, saved: saved ?? null } : null,
        infer,
        ...(wantMargins ? { margins: true } : {}),
        sink,
        recordName,
        earlierFiles,
        signal: controller.signal,
        appVersion: __APP_VERSION__,
        onProgress: (p) => !left() && setProgress(p),
        shouldCancel: () => cancel.current,
      });
      if (left()) return;
      setResult(res);
      if (sink instanceof ZipSink && !res.outputProblem) {
        const blob = sink.finish();
        setZip(blob);
        downloadBlob(zipName(record.manifest.name), blob);
      }
    } catch (e) {
      if (!left()) setError(`The run did not start: ${(e as Error).message}`);
    } finally {
      (worker as Worker | null)?.terminate();
      await lock?.release().catch(() => {});
      if (abort.current === controller) abort.current = null;
      if (!left()) setPhase('finished');
    }
  }

  const title = `Label a folder with ${m.name}`;
  const anchorEl = <span ref={anchor} hidden />;
  const anchorOnly = <>{anchorEl}</>;
  if (checking && (mapping.kind === 'check' || mapping.kind === 'ready') && record) {
    return away ? anchorOnly : (
      <>
        {anchorEl}
      <LabelMappingSheet
        modelName={record.manifest.name}
        modelLabels={record.manifest.output.labels}
        list={mapping.list}
        draft={mapping.draft}
        action="save"
        onConfirm={(rows) => void confirmMapping(rows)}
        onClose={() => setChecking(false)}
      />
      </>
    );
  }

  const entries = progress?.entries ?? [];
  const sortable = phase === 'finished' && ranWithMargins && canSortLeastSure(entries);
  const shown = sortable && leastSureOrder ? leastSureFirst(entries) : entries;
  const finished = entries.filter((e) => e.status !== 'not started').length;
  const failed = entries.filter((e) => e.status === 'failed');

  if (away) return anchorOnly;
  return (
    <>
      {anchorEl}
    <Sheet
      title={title}
      description="One mask per image, on the image’s own grid. Everything runs on this device."
      onClose={() => {
        if (phase === 'running') return;
        onClose();
      }}
      keepOnOutsideClick
      footer={
        phase === 'running' ? (
          <Button ref={stopButton} onClick={() => ((cancel.current = true), setStopping(true))} aria-disabled={stopping || undefined} data-testid="prelabel-stop">
            <Square /> {stopping ? 'Stopping after this image' : 'Stop after this image'}
          </Button>
        ) : phase === 'finished' ? (
          <>
            {zip && record && (
              <Button onClick={() => downloadBlob(zipName(record.manifest.name), zip)}>Download the zip again</Button>
            )}
            <Button ref={closeButton} variant="primary" onClick={onClose}>
              Close
            </Button>
          </>
        ) : (
          <>
            <Button onClick={onClose}>Cancel</Button>
            <Button variant="primary" onClick={() => void run()} disabled={!canRun} data-testid="prelabel-run">
              <Play /> {imageCount > 0 ? `Label ${plural(imageCount, 'image')}` : 'Label the images'}
            </Button>
          </>
        )
      }
    >
      {notReady && phase === 'setup' && (
        <InlineMessage tone="warning" role="note">
          {notReady}
        </InlineMessage>
      )}
      {phase === 'setup' ? (
        <ol className="space-y-4" aria-label="Choices">
          <Step n={1} title="Images">
            <div className="flex flex-wrap items-center gap-2">
              {canPickFolder() ? (
                <Button
                  size="xs"
                  onClick={() => void chooseImages()}
                  aria-label={images ? 'Choose another folder of images' : 'Choose a folder of images'}
                  data-testid="prelabel-choose-images"
                >
                  <FolderOpen /> {images ? 'Choose another folder' : 'Choose a folder'}
                </Button>
              ) : (
                <FilePicker
                  label="Folder of images"
                  hideLabel
                  directory
                  chosen={null}
                  buttonLabel={images ? 'Choose another folder of images' : 'Choose a folder of images'}
                  testId="prelabel-folder-input"
                  onFiles={(files) => {
                    setError('');
                    const chosen = imagesOfInput(files);
                    if (chosen) setImages(chosen);
                  }}
                />
              )}
              <span className="text-body-sm text-muted" data-testid="prelabel-images">
                {imagesText(images && { folder: images.folder, images: images.cases.length, skipped: images.skipped, subfolders: images.subfolders, dicom: images.dicom })}
              </span>
            </div>
          </Step>
          <Step n={2} title="Where to save">
            {canPickFolder() ? (
              <div className="space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    size="xs"
                    onClick={() => void chooseOutput()}
                    aria-label={output?.kind === 'folder' ? 'Choose another folder to save into' : 'Choose a folder to save into'}
                    data-testid="prelabel-choose-output"
                  >
                    <FolderOpen /> {output?.kind === 'folder' ? 'Choose another folder' : 'Choose a folder'}
                  </Button>
                  <span className="text-body-sm text-muted" data-testid="prelabel-output">
                    {output?.kind === 'folder'
                      ? `Into ${output.folder}.`
                      : output?.kind === 'zip'
                        ? 'One zip file, downloaded at the end.'
                        : 'It can be the folder of the images.'}
                  </span>
                </div>
                {output?.kind === 'folder' && plan && plan.replaces.length > 0 && (
                  <div data-testid="prelabel-replaces">
                    <InlineMessage tone="warning" role="note">
                      Replaces {plural(plan.replaces.length, 'file')} an earlier run of Label a folder wrote there: {nameList(plan.replaces)}.
                    </InlineMessage>
                  </div>
                )}
                {output?.kind === 'folder' && plan && plan.kept.length > 0 && (
                  <div data-testid="prelabel-kept">
                    <InlineMessage tone="neutral" role="note">
                      {keptText(plan, images?.cases ?? [])}
                    </InlineMessage>
                  </div>
                )}
                {output?.kind !== 'zip' && (
                  <button type="button" className="text-body-sm text-accent underline-offset-2 hover:underline" onClick={() => setOutput({ kind: 'zip' })}>
                    Save one zip file instead
                  </button>
                )}
              </div>
            ) : (
              <p className="text-body-sm text-muted" data-testid="prelabel-output">
                This browser cannot write to a folder, so the masks come as one zip file, downloaded at the end.
              </p>
            )}
          </Step>
          <Step n={3} title="Labels">
            {mapping.kind === 'none' && <p className="text-body-sm text-muted" data-testid="prelabel-mapping">{mapping.text}</p>}
            {mapping.kind === 'loading' && <p className="text-body-sm text-muted">Reading the saved mapping…</p>}
            {mapping.kind === 'ready' && (
              <div className="flex items-start justify-between gap-2">
                <p className="min-w-0 text-body-sm text-muted" data-testid="prelabel-mapping">
                  Saved mapping to {mapping.list.schema.name}: {describeRows(mapping.draft.rows)}. The same as Review › Run uses.
                </p>
                <Button size="xs" onClick={() => setChecking(true)}>
                  Change
                </Button>
              </div>
            )}
            {mapping.kind === 'check' && (
              <div className="flex items-start justify-between gap-2">
                <p className="flex min-w-0 items-start gap-1.5 text-body-sm text-fg" data-testid="prelabel-mapping">
                  <TriangleAlert aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0 stroke-[1.5] text-warning" />
                  <span>{mapping.reason} Check which model labels fill which of its labels before the run.</span>
                </p>
                <Button size="xs" variant="primary" onClick={() => setChecking(true)} data-testid="prelabel-check-mapping">
                  Check labels
                </Button>
              </div>
            )}
          </Step>
          <Step n={4} title="Scores">
            <Checkbox
              checked={wantMargins}
              disabled={!!noMargin}
              onChange={(e) => setMargins(e.target.checked)}
              label="Margin between the top two class scores, per image and slice"
              data-testid="prelabel-margins"
            />
            <p className="mt-1 text-body-sm text-muted" data-testid="prelabel-margins-note">
              {noMargin ? `Not available: ${noMargin}` : `${MARGIN_DESCRIPTION} Written to prelabel.json; the list can then be sorted least sure first.`}
            </p>
          </Step>
        </ol>
      ) : (
        <div className="space-y-3">
          <div className="space-y-1" role="status" aria-live="polite" data-testid="prelabel-progress">
            <div className="flex justify-between gap-2 text-caption text-muted">
              <span>
                {phase === 'running'
                  ? progress?.current !== null && progress?.current !== undefined
                    ? `Image ${progress.current + 1} of ${entries.length}`
                    : `${finished} of ${entries.length} finished`
                  : `${finished} of ${entries.length} finished`}
              </span>
              {phase === 'running' && progress?.timeLeft && <span data-testid="prelabel-time-left">{progress.timeLeft}</span>}
            </div>
            <Progress value={entries.length ? Math.round((finished / entries.length) * 100) : 0} aria-label="Images finished" />
          </div>
          {phase === 'finished' && result && (
            <p className="text-body-sm text-muted" data-testid="prelabel-summary">
              {summaryText(entries)} {whereText(result, output?.kind === 'folder' ? output.folder : null)}
            </p>
          )}
          {phase === 'finished' && result && problemText(result, output?.kind === 'folder' ? output.folder : null) && (
            <div data-testid="prelabel-output-problem">
              <InlineMessage tone={result.outputProblem ? 'danger' : 'warning'} role="alert">
                {problemText(result, output?.kind === 'folder' ? output.folder : null)}
              </InlineMessage>
            </div>
          )}
          {phase === 'finished' && leftOutOf(entries) && (
            <p className="text-body-sm text-muted" data-testid="prelabel-left-out">
              {leftOutOf(entries)}
            </p>
          )}
          {failed.length > 0 && (
            <ul className="space-y-1" aria-label="Failed images" data-testid="prelabel-failed">
              {failed.map((e) => (
                <li key={e.case.imageName} className="text-body-sm">
                  <StatusDot status="danger">
                    <span className="font-medium text-fg">{e.case.imageName}</span>
                  </StatusDot>
                  <div className="pl-3 text-muted">{e.reason}</div>
                </li>
              ))}
            </ul>
          )}
          <CollapsibleSection key={phase} title={`Images (${entries.length})`} className="border-t" defaultOpen={phase === 'finished'}>
            {phase === 'finished' && (ranWithMargins || noMargin) && (
              <div className="mb-1.5">
                <Checkbox
                  checked={sortable && leastSureOrder}
                  disabled={!sortable}
                  onChange={(e) => setLeastSureOrder(e.target.checked)}
                  label={sortable ? 'Least sure first' : noMargin ? 'Least sure first (not available for this model)' : 'Least sure first (no image has a margin to sort by)'}
                  data-testid="prelabel-least-sure-first"
                />
              </div>
            )}
            <ul className="space-y-0.5" aria-label="Images" data-testid="prelabel-cases">
              {shown.map((e) => {
                const i = entries.indexOf(e);
                return (
                <li key={e.case.imageName} className="flex flex-wrap items-baseline justify-between gap-x-2 text-body-sm" data-status={e.status}>
                  <span className="min-w-0 truncate text-fg">{e.case.imageName}</span>
                  <StatusDot status={e.status === 'done' ? 'success' : e.status === 'failed' ? 'danger' : progress?.current === i ? 'running' : 'neutral'}>
                    <span className="shrink-0 text-muted">
                      {e.status === 'done'
                        ? `done${e.stats?.length ? `, ${plural(e.stats.reduce((s, x) => s + x.voxels, 0), 'voxel')} labelled` : ''}`
                        : e.status === 'failed'
                          ? 'failed'
                          : progress?.current === i
                            ? 'running'
                            : 'not started'}
                    </span>
                  </StatusDot>
                  {e.status === 'done' && e.noValueVoxels ? <span className="basis-full text-caption text-warning">{noValueWarning(e.noValueVoxels)}</span> : null}
                  {marginRowText(e) ? (
                    <span className="basis-full text-caption text-muted" data-testid="prelabel-case-margin">
                      {marginRowText(e)}
                    </span>
                  ) : null}
                </li>
                );
              })}
            </ul>
          </CollapsibleSection>
        </div>
      )}
      {error && (
        <InlineMessage tone="danger" role="alert">
          {error}
        </InlineMessage>
      )}
    </Sheet>
    </>
  );
}

/** The files kept in the output folder, and the names this run writes instead. */
function keptText(plan: OutputPlan, cases: readonly PrelabelCase[]): string {
  const before = new Map(cases.map((c) => [c.imageName, c.maskName]));
  const instead = plan.cases.filter((c) => before.get(c.imageName) !== c.maskName).map((c) => c.maskName);
  if (plan.recordName !== PRELABEL_FILE) instead.push(plan.recordName);
  return `Kept: ${nameList(plan.kept)}, not written by this tool or changed since. This run writes ${nameList(instead)} instead.`;
}

/** "Left out, as mapped: …" over the done cases, as Review says it after a run. */
function leftOutOf(entries: readonly CaseEntry[]): string {
  const sum = new Map<number, { value: number; name: string; voxels: number }>();
  for (const e of entries) {
    if (e.status !== 'done') continue;
    for (const l of e.leftOut ?? []) {
      const s = sum.get(l.value) ?? { value: l.value, name: l.name, voxels: 0 };
      s.voxels += l.voxels;
      sum.set(l.value, s);
    }
  }
  return leftOutText([...sum.values()]);
}

function zipName(model: string): string {
  const safe = model.replace(/[^A-Za-z0-9.-]+/g, '_').replace(/^[_.]+|[_.]+$/g, '') || 'model';
  return `prelabel_${safe}.zip`;
}

function Step({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <li className="space-y-1.5">
      <h3 className="flex items-center gap-2 text-body font-medium text-fg">
        <span aria-hidden="true" className="inline-flex h-5 w-5 items-center justify-center rounded-full border border-line text-caption text-muted">
          {n}
        </span>
        {title}
      </h3>
      <div className="pl-7">{children}</div>
    </li>
  );
}
