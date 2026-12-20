import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { Trash2, Loader2, Play, PenLine, FolderOpen } from 'lucide-react';
import {
  EXAMPLES,
  ExampleDownloadError,
  deleteAllExamples,
  deleteExample,
  deleteExampleFiles,
  downloadExample,
  exampleById,
  savedExampleFiles,
  type DownloadProgress,
  type Example,
} from '../lib/fs/examples';
import { SavedExampleError, loadExampleModel, openExample, openExampleOf } from '../lib/fs/example-open';
import { useAppStore } from '../lib/state/store';
import { useBenchmarkStore } from '../lib/state/benchmarkStore';
import {
  REOPEN_EVENT,
  RUN_MODEL_EVENT,
  examplePicker,
  requestReopen,
  takeExampleReopen,
} from '../lib/ui/commands';
import { failureMessage } from '../lib/ui/templates';
import { holdFocus } from '../lib/ui/focus';
import { isTauri } from '../lib/desktop/updater';
import { OfflineAssetsError } from '../lib/offline/assets';
import {
  SAVED_COPY_REMOVED,
  VIEWER_OFFLINE_NOTE_ID,
  downloadLabel,
  failureText,
  offlineLabel,
  progressPercent,
  progressText,
} from '../lib/ui/example-copy';
import { formatBytes } from '../lib/ui/format';
import { cn } from '../lib/ui/cn';
import { Button } from './ui/Button';
import { CollapsibleSection } from './ui/Collapsible';
import { InlineMessage } from './ui/Panel';
import { Progress } from './ui/Progress';
import { useRememberedOpen } from './ui/useRememberedOpen';
import { DemoPackSection } from './DemoPackSection';
import { loadDemoPlan, useDemoPack } from '../lib/offline/useDemoPack';

/** What the status bar says while an example downloads (it adds the per cent). */
const STATUS_STAGE = 'Downloading example';

type Active =
  | { id: string; phase: 'download'; progress: DownloadProgress }
  | { id: string; phase: 'open' | 'run' };

function useOnline(): boolean {
  const [online, setOnline] = useState(() => (typeof navigator === 'undefined' ? true : navigator.onLine));
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, []);
  return online;
}

/**
 * The status bar reads the store's progress. A download shows there as
 * "Downloading example 67%" unless a model run already owns the line; when
 * the download ends, what was there before (a finished run's line) comes back.
 */
function statusBar() {
  let before: ReturnType<typeof useAppStore.getState>['progress'] | null = null;
  return {
    set(fraction: number) {
      const { progress, setProgress } = useAppStore.getState();
      if (before === null) {
        if (progress.active) return;
        before = progress;
      } else if (progress.stage !== STATUS_STAGE) return; // a run started meanwhile: the line is its own
      setProgress({ active: true, stage: STATUS_STAGE, fraction });
    },
    end() {
      const { progress, setProgress } = useAppStore.getState();
      if (before !== null && progress.stage === STATUS_STAGE) setProgress(before);
      before = null;
    },
  };
}

/**
 * Review › Radiology › Open › Examples: one flat list. Each row is one
 * example with one line of text, its size and one button. The example that
 * comes with the app opens at once; the others download (bytes done, time
 * left, Cancel), then open by themselves. The row of the open example becomes
 * its next step. Saved files and where they come from are under "Manage
 * downloads".
 */
export function ExamplesPanel({ onOpenPanel }: { onOpenPanel?(p: 'run' | 'segment'): void } = {}) {
  const volume = useAppStore((s) => s.volume);
  const model = useAppStore((s) => s.model);
  const viewerUnavailable = useAppStore((s) => s.viewerUnavailable);
  const online = useOnline();
  const [saved, setSaved] = useState<Map<string, number | null> | null>(null);
  const [active, setActive] = useState<Active | null>(null);
  const [failures, setFailures] = useState<Record<string, string>>({});
  const [announcement, setAnnouncement] = useState('');
  const [requested, setRequested] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  const nextStep = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLUListElement>(null);

  const current = openExampleOf(volume, model);

  const refresh = useCallback(async () => {
    setSaved(await savedExampleFiles());
    // "Save everything for a demo" reads the same files: a delete here makes it "not ready" again.
    void loadDemoPlan();
  }, []);
  // "Save everything for a demo" saved examples: the rows read their files again when it ends.
  const examplesVersion = useDemoPack((s) => s.examplesVersion);
  const demoRunning = useDemoPack((s) => s.running);
  useEffect(() => void refresh(), [refresh, examplesVersion]);
  useEffect(() => () => abort.current?.abort(), []);

  /** Bytes still to download for an example (0: everything is on this device). */
  const missingBytes = useCallback(
    (ex: Example) => ex.files.reduce((n, f) => n + (saved?.get(f.name) == null ? f.bytes : 0), 0),
    [saved]
  );

  const setFailure = useCallback((id: string, text: string | null) => {
    setFailures((f) => {
      const rest = { ...f };
      delete rest[id];
      return text === null ? rest : { ...rest, [id]: text };
    });
  }, []);

  // Focus for a row's button is asked for here and given below, after the list has
  // been drawn with the row as it now is. Not a frame after asking: a frame can come
  // before the list is drawn again, and then the button is still disabled (an open
  // that failed) and cannot take focus, so focus stayed on nothing.
  const [focusWanted, setFocusWanted] = useState<string | null>(null);
  const focusRow = setFocusWanted;
  useEffect(() => {
    if (focusWanted === null) return;
    // An open or a model load ends in a moment, and until then every button is disabled.
    if (active && active.phase !== 'download') return;
    setFocusWanted(null);
    listRef.current
      ?.querySelector<HTMLElement>(`[data-reopen="${examplePicker(focusWanted)}"]`)
      ?.focus({ preventScroll: true });
  }, [focusWanted, active]);

  /**
   * A saved copy that is not the file the list names: its files go, and the
   * row is "Download and open" again with one sentence saying why.
   */
  const dropSavedCopy = useCallback(
    async (ex: Example): Promise<void> => {
      await deleteExampleFiles(ex.id);
      await refresh();
      setFailure(ex.id, SAVED_COPY_REMOVED);
      focusRow(ex.id);
    },
    [refresh, setFailure, focusRow]
  );

  const open = useCallback(
    async (ex: Example): Promise<void> => {
      // A download that is running keeps its bar: this open (the example that
      // comes with the app, asked for from Home) does not wait for it.
      setActive((a) => (a?.phase === 'download' ? a : { id: ex.id, phase: 'open' }));
      setFailure(ex.id, null);
      try {
        if (await openExample(ex)) {
          setAnnouncement(`${ex.name} is open.`);
          // Opening a study puts focus in the viewer; the next step is right here.
          holdFocus(() => nextStep.current);
        }
      } catch (e) {
        if (e instanceof SavedExampleError) await dropSavedCopy(ex);
        // The viewer is not saved for offline use: the viewer says so itself, once.
        else if (!(e instanceof OfflineAssetsError) && !useAppStore.getState().viewerUnavailable) {
          setFailure(ex.id, failureMessage('open the example', e));
        }
      } finally {
        setActive((a) => (a?.phase === 'download' ? a : null));
      }
    },
    [setFailure, dropSavedCopy]
  );

  const download = useCallback(
    async (ex: Example): Promise<void> => {
      const ctl = new AbortController();
      abort.current = ctl;
      // The study open now: if another is opened while this downloads, the download does not replace it.
      const studyAtStart = useAppStore.getState().volume;
      const bar = statusBar();
      const size = missingBytes(ex);
      setFailure(ex.id, null);
      setActive({ id: ex.id, phase: 'download', progress: { loaded: 0, total: size, dataMs: 0, stalled: false } });
      setAnnouncement(`Downloading ${ex.name}, ${formatBytes(size)}.`);
      bar.set(0);
      let result: 'done' | 'cancelled' | 'failed' = 'failed';
      try {
        result = await downloadExample(ex.id, {
          signal: ctl.signal,
          onProgress: (progress) => {
            if (ctl.signal.aborted) return;
            setActive({ id: ex.id, phase: 'download', progress });
            bar.set(progress.total > 0 ? progress.loaded / progress.total : 0);
          },
        });
      } catch (e) {
        setFailure(
          ex.id,
          e instanceof ExampleDownloadError
            ? failureText(e.failure, navigator.onLine)
            : failureMessage('download the example', e)
        );
      } finally {
        bar.end();
        if (abort.current === ctl) abort.current = null;
        await refresh();
      }
      if (result === 'done') {
        setActive(null);
        if (useAppStore.getState().volume !== studyAtStart) {
          // Another study was opened meanwhile: that one stays. The row now says "Saved on this device" with Open.
          setAnnouncement(`${ex.name} is saved on this device.`);
          return;
        }
        // "Download and open": it opens by itself.
        await open(ex);
        return;
      }
      setActive(null);
      if (result === 'cancelled') setAnnouncement('Download cancelled.');
      focusRow(ex.id);
    },
    [missingBytes, setFailure, refresh, open, focusRow]
  );

  const cancel = useCallback(() => abort.current?.abort(), []);

  const runModel = useCallback(
    async (ex: Example): Promise<void> => {
      setActive({ id: ex.id, phase: 'run' });
      setFailure(ex.id, null);
      try {
        await loadExampleModel(ex);
        onOpenPanel?.('run');
        // The Run panel starts as soon as it has re-rendered with the model.
        window.dispatchEvent(new Event(RUN_MODEL_EVENT));
      } catch (e) {
        if (e instanceof SavedExampleError) await dropSavedCopy(ex);
        else setFailure(ex.id, failureMessage('load the example model', e));
      } finally {
        setActive(null);
      }
    },
    [onOpenPanel, setFailure, dropSavedCopy]
  );

  // An example asked for from Home, the empty viewer or a recent file: taken
  // when this mounts (a first visit) or when the request comes.
  useEffect(() => {
    const take = () => {
      const id = takeExampleReopen();
      if (id !== null) setRequested(exampleById(id)?.id ?? null);
    };
    take();
    window.addEventListener(REOPEN_EVENT, take);
    return () => window.removeEventListener(REOPEN_EVENT, take);
  }, []);
  useEffect(() => {
    if (requested === null) return;
    // An open or a model load ends in a moment: wait for it. A download can take minutes: do not.
    if (active && active.phase !== 'download') return;
    const ex = exampleById(requested);
    if (!ex || (ex.files.length > 0 && saved === null)) return;
    setRequested(null);
    if (current?.id === ex.id) holdFocus(() => nextStep.current, 1_000);
    else if (missingBytes(ex) === 0 && !(ex.image && viewerUnavailable)) void open(ex);
    else focusRow(ex.id); // not on this device: its button, with the size, is the next thing to press
  }, [requested, active, saved, current, missingBytes, viewerUnavailable, open, focusRow]);

  // While the demo saves, the rows wait: two downloads of one file would race.
  const busy = active !== null || demoRunning;

  return (
    <div data-testid="examples-panel">
      {/* "See all radiology examples" and the viewer's "More examples" put focus on the list. */}
      <ul
        ref={listRef}
        tabIndex={-1}
        aria-label="Examples"
        data-testid="examples-list"
        data-reopen="radiology-examples"
        className="divide-y divide-line outline-none"
      >
        {EXAMPLES.map((ex) => (
          <ExampleRow
            key={ex.id}
            example={ex}
            isOpen={current?.id === ex.id}
            missing={missingBytes(ex)}
            known={ex.files.length === 0 || saved !== null}
            active={active?.id === ex.id ? active : null}
            busy={busy}
            online={online}
            viewerUnavailable={viewerUnavailable}
            hasStudy={volume !== null}
            failure={failures[ex.id] ?? null}
            nextStep={nextStep}
            onOpen={() => void open(ex)}
            onDownload={() => void download(ex)}
            onCancel={cancel}
            onRun={() => void runModel(ex)}
            onSegment={() => onOpenPanel?.('segment')}
            onChooseStudy={() => {
              // Open › Local, with its file button focused.
              requestReopen('radiology-data');
              requestAnimationFrame(() =>
                document.querySelector<HTMLElement>('[data-reopen="radiology-data"]')?.focus({ preventScroll: true })
              );
            }}
          />
        ))}
      </ul>
      {/* Start and end of a download or an open, once each. A failure speaks for itself (role="alert"). */}
      <p role="status" aria-live="polite" className="sr-only" data-testid="examples-announcement">
        {announcement}
      </p>
      <ManageDownloads saved={saved} busy={busy} rowBusy={active !== null} onChanged={refresh} />
    </div>
  );
}

function RowText({ ex, titleId }: { ex: Example; titleId: string }) {
  return (
    <div className="space-y-0.5">
      <div id={titleId} className="text-body font-medium text-fg">
        {ex.name}
      </div>
      <p className="text-body-sm text-muted">{ex.summary}</p>
    </div>
  );
}

function ExampleRow({
  example: ex,
  isOpen,
  missing,
  known,
  active,
  busy,
  online,
  viewerUnavailable,
  hasStudy,
  failure,
  nextStep,
  onOpen,
  onDownload,
  onCancel,
  onRun,
  onSegment,
  onChooseStudy,
}: {
  example: Example;
  isOpen: boolean;
  /** Bytes still to download. */
  missing: number;
  /** False until browser storage has been read: the row does not guess. */
  known: boolean;
  active: Active | null;
  /** A row is downloading or opening. */
  busy: boolean;
  online: boolean;
  viewerUnavailable: boolean;
  hasStudy: boolean;
  failure: string | null;
  nextStep: RefObject<HTMLButtonElement>;
  onOpen(): void;
  onDownload(): void;
  onCancel(): void;
  onRun(): void;
  onSegment(): void;
  onChooseStudy(): void;
}) {
  const titleId = `example-${ex.id}`;
  const reopen = examplePicker(ex.id);
  const savedHere = known && missing === 0;
  const downloading = active?.phase === 'download' ? active.progress : null;
  // Only a model: "open" loads it and nothing is drawn, so the viewer does not matter.
  const modelOnly = ex.image === null;
  const blockedByViewer = !modelOnly && viewerUnavailable;

  let state: 'open' | 'downloading' | 'saved' | 'download';
  let body;
  if (isOpen) {
    state = 'open';
    const action = !ex.model
      ? { label: 'Outline a structure', icon: <PenLine />, run: onSegment }
      : modelOnly && !hasStudy
        ? { label: 'Choose a CT of your own', icon: <FolderOpen />, run: onChooseStudy }
        : { label: modelOnly ? 'Run the model' : 'Run the example model', icon: <Play />, run: onRun };
    body = (
      <div className="space-y-1.5" role="group" aria-labelledby={`${titleId}-next`}>
        <div className="flex items-baseline justify-between gap-2 text-caption text-muted">
          <span id={`${titleId}-next`} className="font-medium">
            Next step
          </span>
          <span data-testid="example-size">{ex.files.length === 0 ? 'Comes with the app' : 'Saved on this device'}</span>
        </div>
        <Button
          ref={nextStep}
          variant="primary"
          onClick={action.run}
          disabled={busy}
          aria-busy={active?.phase === 'run' || undefined}
          aria-describedby={`${titleId}-help`}
          data-reopen={reopen}
          data-testid="example-next-step"
        >
          {active?.phase === 'run' ? <Loader2 className="animate-spin" /> : action.icon}
          {action.label}
        </Button>
        <p id={`${titleId}-help`} className="text-caption text-subtle">
          {modelOnly && !hasStudy ? 'The model is loaded. It runs on the study you open.' : ex.nextHelper}
        </p>
        {failure && <InlineMessage tone="danger">{failure}</InlineMessage>}
      </div>
    );
  } else if (downloading) {
    state = 'downloading';
    const pct = progressPercent(downloading);
    const text = progressText(downloading);
    body = (
      <>
        <Progress
          value={pct}
          aria-label={`Downloading ${ex.name}`}
          aria-valuetext={`${pct} %, ${text}`}
          data-testid="example-progress"
        />
        <div className="flex items-center justify-between gap-2">
          <span className="min-w-0 text-caption text-muted tabular-nums" data-testid="example-progress-text">
            {text}
          </span>
          <Button
            size="sm"
            className="shrink-0"
            onClick={onCancel}
            data-reopen={reopen}
            id={`${titleId}-cancel`}
            aria-labelledby={`${titleId}-cancel ${titleId}`}
          >
            Cancel
          </Button>
        </div>
      </>
    );
  } else {
    state = savedHere ? 'saved' : 'download';
    const opening = active?.phase === 'open';
    const disabled = busy || !known || (savedHere ? blockedByViewer : !online);
    const label = savedHere
      ? modelOnly
        ? 'Load'
        : 'Open'
      : failure && failure !== SAVED_COPY_REMOVED
        ? 'Try again'
        : modelOnly
          ? 'Download and load'
          : 'Download and open';
    const size = !known
      ? ''
      : ex.files.length === 0
        ? 'Comes with the app'
        : savedHere
          ? 'Saved on this device'
          : online
            ? downloadLabel(missing)
            : offlineLabel(missing);
    body = (
      <>
        {failure && <InlineMessage tone="danger">{failure}</InlineMessage>}
        <div className="flex items-center justify-between gap-2">
          <span id={`${titleId}-size`} className="min-w-0 text-caption text-muted tabular-nums" data-testid="example-size">
            {size}
          </span>
          <Button
            size="sm"
            // Never the primary button: with nothing open that is the viewer's "Choose files",
            // and once an example is open it is that row's next step.
            variant="secondary"
            className="shrink-0"
            onClick={savedHere ? onOpen : onDownload}
            disabled={disabled}
            aria-busy={opening || undefined}
            // Six rows, one button each: the name says which ("Download and open Abdominal CT").
            id={`${titleId}-do`}
            aria-labelledby={`${titleId}-do ${titleId}`}
            aria-describedby={cn(`${titleId}-size`, savedHere && blockedByViewer && VIEWER_OFFLINE_NOTE_ID)}
            data-reopen={reopen}
          >
            {opening && <Loader2 className="animate-spin" />}
            {label}
          </Button>
        </div>
      </>
    );
  }

  // A row that grew (its bar, or its next step) is brought into view whole:
  // in a short window the list scrolls, and Cancel or the helper must not sit below the edge.
  const rowRef = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (state === 'open' || state === 'downloading') rowRef.current?.scrollIntoView({ block: 'nearest' });
  }, [state]);

  return (
    <li
      ref={rowRef}
      data-testid="example-row"
      data-example={ex.id}
      data-state={state}
      className="space-y-2 px-3 py-3"
      aria-labelledby={titleId}
    >
      <RowText ex={ex} titleId={titleId} />
      {body}
    </li>
  );
}

/**
 * Everything about the files themselves, out of the first view: what is
 * saved on this device (with delete), and where each example comes from and
 * under which licence.
 */
function ManageDownloads({
  saved,
  busy,
  rowBusy,
  onChanged,
}: {
  saved: Map<string, number | null> | null;
  busy: boolean;
  /** A row is downloading or opening (not the demo). */
  rowBusy: boolean;
  onChanged(): Promise<void>;
}) {
  const profileId = useBenchmarkStore((s) => s.currentProfileId);
  const expanded = useRememberedOpen('radiology-examples-downloads', profileId);
  const [clearing, setClearing] = useState(false);
  const files = EXAMPLES.flatMap((e) => e.files).filter((f, i, all) => all.findIndex((x) => x.name === f.name) === i);
  const kept = files.filter((f) => saved?.get(f.name) != null);
  const total = kept.reduce((n, f) => n + (saved?.get(f.name) ?? 0), 0);

  return (
    <CollapsibleSection
      title="Manage downloads"
      trailing={kept.length > 0 ? formatBytes(total) : undefined}
      open={expanded.value}
      onOpenChange={expanded.set}
      className="border-t"
      contentClassName="space-y-3"
    >
      <DemoPackSection disabled={rowBusy} />
      <div className="space-y-2">
        <h4 className="text-caption font-medium tracking-[0.02em] text-muted">Saved on this device</h4>
        {kept.length === 0 ? (
          <p className="text-body-sm text-muted">No example has been downloaded.</p>
        ) : (
          <ul className="space-y-px">
            {kept.map((f) => (
              <li key={f.name} className="flex items-center gap-2 py-0.5 text-body-sm">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-fg" title={f.name}>
                    {f.name}
                  </span>
                  <span className="block truncate text-caption text-subtle" title={f.description}>
                    {f.description}
                  </span>
                </span>
                <span className="shrink-0 text-caption text-muted tabular-nums">{formatBytes(saved!.get(f.name)!)}</span>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Delete ${f.name}`}
                  disabled={busy}
                  onClick={() => void deleteExample(f.name).then(onChanged)}
                >
                  <Trash2 />
                </Button>
              </li>
            ))}
          </ul>
        )}
        {kept.length > 0 && (
          <Button
            size="sm"
            variant="ghost"
            disabled={busy || clearing}
            onClick={() => {
              setClearing(true);
              void deleteAllExamples()
                .then(onChanged)
                .finally(() => setClearing(false));
            }}
          >
            Remove all downloaded examples
          </Button>
        )}
      </div>
      <div className="space-y-1.5">
        <h4 className="text-caption font-medium tracking-[0.02em] text-muted">Sources and licences</h4>
        <ul className="space-y-1.5" data-testid="example-credits">
          {EXAMPLES.map((e) => (
            <li key={e.id} className="break-words text-caption text-subtle">
              <span className="text-muted">{e.name}.</span> {e.credit}
            </li>
          ))}
        </ul>
        <p className="text-caption text-subtle">
          Downloads come from raw.githubusercontent.com. Nothing is sent, and nothing is downloaded before you ask.
        </p>
        {!isTauri() && (
          <p className="text-caption text-subtle">
            The example that comes with the app works offline after the viewer and model runtime have loaded once.
          </p>
        )}
      </div>
    </CollapsibleSection>
  );
}
