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
 * While it runs: case n of N, time left after the first case, Stop (the case
 * under way finishes and is written). Then the summary: done, failed (with
 * the reason) and not started. Nothing is uploaded and nothing is kept in the
 * profile but the mapping the reader confirms.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import * as Comlink from 'comlink';
import { FolderOpen, Play, Square, TriangleAlert } from 'lucide-react';
import type { InferenceApi, InferenceInputs } from '../../workers/inference.worker';
import type { LibraryModel } from '../../lib/registry/library';
import { loadTaskModel, type ModelLoad } from '../../lib/registry/library-actions';
import type { ModelRecord } from '../../lib/state/store';
import { useBenchmarkStore } from '../../lib/state/benchmarkStore';
import { useLabelSchemaStore } from '../../lib/labels/store';
import { activeList, type LabelList } from '../../lib/labels/lists';
import {
  describeRows,
  draftMapping,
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
import { outputNames, prelabelCases, type PrelabelCase } from '../../lib/prelabel/cases';
import { modelLabelProblem } from '../../lib/prelabel/label-case';
import { runPrelabel, type PrelabelProgress } from '../../lib/prelabel/run';
import { folderSink, ZipSink, type PrelabelSink, type WritableDirectory } from '../../lib/prelabel/sinks';
import type { CaseEntry } from '../../lib/prelabel/report';
import { Button } from '../ui/Button';
import { FilePicker } from '../ui/FilePicker';
import { CollapsibleSection } from '../ui/Collapsible';
import { InlineMessage } from '../ui/Panel';
import { Progress } from '../ui/Progress';
import { Sheet } from '../ui/Sheet';
import { StatusDot } from '../ui/Tag';
import { LabelMappingSheet } from './LabelMappingSheet';

/** The images of the chosen folder: names, and how to read one when its case starts. */
interface ChosenImages {
  folder: string;
  cases: PrelabelCase[];
  read(c: PrelabelCase): Promise<Uint8Array>;
}

type Output = { kind: 'folder'; folder: string; dir: WritableDirectory; replaces: number } | { kind: 'zip' };

interface DirHandle extends WritableDirectory {
  name: string;
  values(): AsyncIterable<{ kind: string; name: string; getFile?(): Promise<File> }>;
}

const canPickFolder = () => typeof window !== 'undefined' && 'showDirectoryPicker' in window;

/** The top-level files of a folder handle, read lazily. */
async function imagesOfHandle(dir: DirHandle): Promise<ChosenImages> {
  const files = new Map<string, () => Promise<File>>();
  for await (const entry of dir.values()) {
    if (entry.kind === 'file' && entry.getFile) files.set(entry.name, () => entry.getFile!());
  }
  return {
    folder: dir.name,
    cases: prelabelCases([...files.keys()]),
    read: async (c) => new Uint8Array(await (await files.get(c.imageName)!()).arrayBuffer()),
  };
}

/** Files from a folder input (`webkitdirectory`): the ones at its top level. */
function imagesOfInput(list: readonly File[]): ChosenImages | null {
  const files = new Map<string, File>();
  let folder = '';
  for (const f of list) {
    const parts = (f.webkitRelativePath || f.name).split('/');
    if (parts.length > 2) continue;
    folder ||= parts.length === 2 ? parts[0]! : '';
    files.set(f.name, f);
  }
  if (files.size === 0) return null;
  return { folder: folder || 'the folder', cases: prelabelCases([...files.keys()]), read: async (c) => new Uint8Array(await files.get(c.imageName)!.arrayBuffer()) };
}

/** How many of these names are already in the folder. */
async function existingIn(dir: WritableDirectory, names: readonly string[]): Promise<number> {
  let n = 0;
  for (const name of names) {
    try {
      await dir.getFileHandle(name);
      n++;
    } catch {
      // Not there.
    }
  }
  return n;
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
  const cancel = useRef(false);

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
      return { kind: 'none', text: list && names.length < 2 ? `${own} One label, so nothing to match to ${list.schema.name}.` : own };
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
      setOutput({ kind: 'folder', folder: dir.name, dir, replaces: 0 });
    } catch (e) {
      setError(`That folder cannot be written to: ${(e as Error).message}`);
    }
  }

  // Files of an earlier run in the output folder, for the line that says they will be replaced.
  const outDir = output?.kind === 'folder' ? output.dir : null;
  useEffect(() => {
    if (!outDir || !images) return;
    let live = true;
    void existingIn(outDir, outputNames(images.cases)).then((replaces) => {
      if (live) setOutput((o) => (o?.kind === 'folder' && o.dir === outDir && o.replaces !== replaces ? { ...o, replaces } : o));
    });
    return () => {
      live = false;
    };
  }, [outDir, images]);

  const problem = record ? modelLabelProblem(record.manifest) : null;
  const notReady =
    !profileId
      ? 'Open a profile first.'
      : load?.kind === 'missing'
        ? 'The model file is not in this browser. Add it again in Library.'
        : load?.kind === 'confirm'
          ? 'This model’s settings need to be confirmed for this profile. Choose Run in Review and confirm them.'
          : problem;
  const imageCount = images?.cases.length ?? 0;
  const canRun = !!record && !notReady && imageCount > 0 && !!output && mapping.kind !== 'check' && mapping.kind !== 'loading';

  async function run() {
    if (!record || !images || !output || !canRun) return;
    cancel.current = false;
    setStopping(false);
    setError('');
    setZip(null);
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
      try {
        return await api!.run(own ? Comlink.transfer(inputs, [v.buffer as ArrayBuffer]) : inputs, quiet);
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
    try {
      await runPrelabel({
        cases: images.cases,
        read: images.read,
        model: { hash: record.hash, bytes: record.bytes, manifest: record.manifest },
        mapping: mapping.kind === 'ready' ? { rows: mapping.draft.rows, list: mapping.list } : null,
        infer,
        sink,
        appVersion: __APP_VERSION__,
        onProgress: setProgress,
        shouldCancel: () => cancel.current,
      });
      if (sink instanceof ZipSink) {
        const blob = sink.finish();
        setZip(blob);
        downloadBlob(zipName(record.manifest.name), blob);
      }
    } catch (e) {
      setError(`The run stopped: ${(e as Error).message}`);
    } finally {
      (worker as Worker | null)?.terminate();
      await lock?.release().catch(() => {});
      setPhase('finished');
    }
  }

  const title = `Label a folder with ${m.name}`;
  if (checking && (mapping.kind === 'check' || mapping.kind === 'ready') && record) {
    return (
      <LabelMappingSheet
        modelName={record.manifest.name}
        modelLabels={record.manifest.output.labels}
        list={mapping.list}
        draft={mapping.draft}
        action="save"
        onConfirm={(rows) => void confirmMapping(rows)}
        onClose={() => setChecking(false)}
      />
    );
  }

  const entries = progress?.entries ?? [];
  const finished = entries.filter((e) => e.status !== 'not started').length;
  const failed = entries.filter((e) => e.status === 'failed');

  return (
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
          <Button onClick={() => ((cancel.current = true), setStopping(true))} disabled={stopping} data-testid="prelabel-stop">
            <Square /> {stopping ? 'Stopping after this image' : 'Stop after this image'}
          </Button>
        ) : phase === 'finished' ? (
          <>
            {zip && record && (
              <Button onClick={() => downloadBlob(zipName(record.manifest.name), zip)}>Download the zip again</Button>
            )}
            <Button variant="primary" onClick={onClose}>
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
                <Button size="xs" onClick={() => void chooseImages()} data-testid="prelabel-choose-images">
                  <FolderOpen /> {images ? 'Choose another folder' : 'Choose a folder'}
                </Button>
              ) : (
                <FilePicker
                  label="Folder of images"
                  hideLabel
                  directory
                  chosen={null}
                  buttonLabel={images ? 'Choose another folder' : 'Choose a folder'}
                  testId="prelabel-folder-input"
                  onFiles={(files) => {
                    setError('');
                    const chosen = imagesOfInput(files);
                    if (chosen) setImages(chosen);
                  }}
                />
              )}
              <span className="text-body-sm text-muted" data-testid="prelabel-images">
                {images
                  ? imageCount > 0
                    ? `${plural(imageCount, 'NIfTI image')} in ${images.folder}.`
                    : `No NIfTI images (.nii, .nii.gz) at the top of ${images.folder}.`
                  : 'NIfTI images (.nii, .nii.gz) at the top of a folder.'}
              </span>
            </div>
          </Step>
          <Step n={2} title="Where to save">
            {canPickFolder() ? (
              <div className="space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <Button size="xs" onClick={() => void chooseOutput()} data-testid="prelabel-choose-output">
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
                {output?.kind === 'folder' && output.replaces > 0 && (
                  <InlineMessage tone="warning" role="note">
                    {plural(output.replaces, 'file')} of an earlier run there will be replaced.
                  </InlineMessage>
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
          {phase === 'finished' && (
            <p className="text-body-sm text-muted" data-testid="prelabel-summary">
              {summaryText(entries)}{' '}
              {output?.kind === 'folder'
                ? `Masks, labels files and prelabel.json are in ${output.folder}.`
                : 'Masks, labels files and prelabel.json are in the zip.'}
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
            <ul className="space-y-0.5" aria-label="Images" data-testid="prelabel-cases">
              {entries.map((e, i) => (
                <li key={e.case.imageName} className="flex items-baseline justify-between gap-2 text-body-sm" data-status={e.status}>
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
                </li>
              ))}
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
  );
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
