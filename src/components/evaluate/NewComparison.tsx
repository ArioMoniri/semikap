/**
 * New comparison (UX spec §3.3, docs/design/mockups/compare-setup.png): four
 * steps on the left (what, cases, models, review), a live preview on the
 * right and Back / Next pinned at the foot. The step is in the address
 * (`#/evaluate/new/<step>`) and the choices are kept per profile, so a
 * reload or Back in the browser lands on the same step with the same
 * choices. The tools that bring cases in are the existing panels (results
 * import, classification, traces, encoder benchmark), shown as the
 * preview of step 2.
 */

import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { Check, CheckCircle2, AlertTriangle, XCircle, X } from 'lucide-react';
import {
  boundRecords,
  casesTable,
  chooseDataset,
  chooseLibraryDataset,
  chooseReads,
  chosenReads,
  datasetCoverage,
  datasetResultSets,
  datasetCounted,
  chooseSource,
  chooseType,
  clearDraft,
  comparisonFromDraft,
  datasetsFor,
  draftName,
  EMPTY_DRAFT,
  isAvailable,
  modelOptions,
  readDraft,
  nextWait,
  readsArrivingWait,
  reachableStep,
  reviewNotes,
  setupPreview,
  SOURCE_OPTIONS,
  stepIssues,
  suggestedName,
  toggleModel,
  TYPE_OPTIONS,
  typeOption,
  usesRecords,
  writeDraft,
  applyQuery,
  type ModelCheck,
  type SetupDraft,
} from '../../lib/benchmark/comparison-setup';
import { comparisonProblem, MAX_NAME, type CaseSource } from '../../lib/benchmark/comparisons';
import { addExampleDataset, shortVersion } from '../../lib/datasets/store';
import { deleteReads, readsLabel, type ReadsTable } from '../../lib/benchmark/reads';
import { ReadsImport } from './ReadsImport';
import { EXAMPLE_RESULT_SET, addExampleDatasetResults, addExampleResults } from '../../lib/benchmark/example-import';
import { IMAGE_EXAMPLE, IMAGE_EXAMPLE_NOTE, prepareImageExample } from '../../lib/benchmark/image-example';
import { pairImagesAndMasks } from '../../lib/benchmark/batch';
import type { BatchProgress } from '../../lib/benchmark/batch-runner';
import { mappingNote, runModelPair, saveRecords } from '../../lib/benchmark/batch-pair';
import { getEntry } from '../../lib/registry/registry';
import { useLabelSchemaStore } from '../../lib/labels/store';
import { activeList } from '../../lib/labels/lists';
import { SETUP_STEPS, SETUP_STEP_NEXT, SETUP_STEP_TITLES, stepNumber, type SetupStep } from '../../lib/ui/evaluate-route';
import { useAppStore } from '../../lib/state/store';
import { useComparisonStore } from '../../lib/state/comparisonStore';
import { useBenchmarkStore } from '../../lib/state/benchmarkStore';
import { count } from '../../lib/ui/format';
import { cn } from '../../lib/ui/cn';
import { Button } from '../ui/Button';
import { openAddModel } from '../../lib/state/libraryStore';
import { loadTaskModel } from '../../lib/registry/library-actions';
import { Checkbox, Field, Input, Select } from '../ui/Input';
import { FilePicker } from '../ui/FilePicker';
import { InlineMessage } from '../ui/Panel';
import { ConfirmDialog } from '../ui/Dialog';
import { Progress } from '../ui/Progress';
import { Table, THead, Th, Td, Tr } from '../ui/Table';
import { CollapsibleSection } from '../ui/Collapsible';
import { BenchmarkResultsImportPanel } from '../BenchmarkResultsImportPanel';
import { BenchmarkClassifyPanel } from '../BenchmarkClassifyPanel';
import { TraceEvalPanel } from '../TraceEvalPanel';
import { FoundationBenchmarkPanel } from '../FoundationBenchmarkPanel';
import { useSetupContext } from './useSetupContext';

import { IS_MAC } from '../shell/useNav';
import { NARROW_CONTENT } from '../../lib/ui/narrow';

/** What each step asks, under its title while it is the current one. */
function stepHelp(step: SetupStep, d: SetupDraft): string {
  switch (step) {
    case 'type':
      return 'Choose one. The next steps follow from it.';
    case 'cases':
      if (d.type === 'segmentation') return 'Run both models here, import scores computed elsewhere, or use a dataset from Library.';
      if (d.type === 'classification') return 'Import a file with a score and a label per case, once per model.';
      if (d.type === 'agent-workups') return 'Import the trace files your agent wrote, one per model or all in one.';
      if (d.type === 'readers') return 'Import a table of reads: a row per case, a column per reader and one for the AI.';
      return 'Run the encoder benchmark on your images, then choose its results.';
    case 'models':
      if (d.type === 'readers') return 'The AI comes from the table. Readers are shown as Reader 1, 2… here and in exports.';
      return d.source === 'images'
        ? 'Each model runs on every case. Choose two from Library.'
        : 'Choose two or more. The verdict uses the cases they share.';
    case 'review':
      return 'Check the name and the summary, then run. Results stay on this device.';
  }
}

function CheckLine({ check }: { check: ModelCheck }) {
  const Icon = check.tone === 'ok' ? CheckCircle2 : check.tone === 'warning' ? AlertTriangle : XCircle;
  return (
    <span
      className={cn(
        'flex items-start gap-1 text-body-sm',
        check.tone === 'ok' ? 'text-success' : check.tone === 'warning' ? 'text-warning' : 'text-danger'
      )}
    >
      <Icon aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0 stroke-[1.5]" />
      {check.text}
    </span>
  );
}

/** A preview card: long names wrap to two lines (the full text in a tooltip) rather than cut at 1024 px. */
function Kpi({ label, value, note }: { label: string; value: string | number; note?: string | null }) {
  return (
    <div className="min-w-0 px-3 py-2">
      <div className="text-body-sm text-muted">{label}</div>
      <div
        className={cn(
          'line-clamp-2 break-words font-semibold tabular-nums text-fg',
          typeof value === 'number' || value === '—' ? 'text-heading' : 'text-title'
        )}
        title={String(value)}
      >
        {value}
      </div>
      {note && (
        <div className="line-clamp-2 break-words text-body-sm text-muted" title={note}>
          {note}
        </div>
      )}
    </div>
  );
}

/** One step in the list: done (summary and Edit), current (its controls) or later (muted). */
function StepItem({
  step,
  state,
  summary,
  help,
  headingRef,
  onEdit,
  children,
}: {
  step: SetupStep;
  state: 'done' | 'current' | 'later';
  summary?: ReactNode;
  help?: string;
  headingRef?: React.Ref<HTMLHeadingElement>;
  onEdit?: () => void;
  children?: ReactNode;
}) {
  const n = stepNumber(step);
  return (
    <li
      className={cn('border-b border-line py-3 last:border-b-0', state === 'later' && 'text-subtle')}
      aria-current={state === 'current' ? 'step' : undefined}
    >
      <div className="flex items-start gap-3">
        <span
          aria-hidden="true"
          className={cn(
            'mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-caption font-semibold',
            state === 'done' && 'bg-success/15 text-success',
            state === 'current' && 'bg-accent-fill text-accent-contrast',
            state === 'later' && 'border border-line text-subtle'
          )}
        >
          {state === 'done' ? <Check className="h-3 w-3 stroke-[2.5]" /> : n}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-2">
            <h2
              ref={headingRef}
              tabIndex={state === 'current' ? -1 : undefined}
              className={cn('text-body font-semibold outline-none', state === 'later' ? 'text-subtle' : 'text-fg')}
            >
              <span className="sr-only">
                Step {n}
                {state === 'done' ? ', done' : ''}:{' '}
              </span>
              {SETUP_STEP_TITLES[step]}
            </h2>
            {state === 'done' && onEdit && (
              <Button variant="ghost" size="xs" onClick={onEdit} aria-label={`Edit ${SETUP_STEP_TITLES[step]}`}>
                Edit
              </Button>
            )}
          </div>
          {state === 'done' && summary && <p className="text-body-sm text-muted">{summary}</p>}
          {state === 'current' && help && <p className="text-body-sm text-muted">{help}</p>}
        </div>
      </div>
      {state === 'current' && children && <div className="mt-3 space-y-3">{children}</div>}
    </li>
  );
}

/** A choice card: a native radio with a title and one line. */
function ChoiceCard({
  name,
  checked,
  title,
  description,
  onChoose,
}: {
  name: string;
  checked: boolean;
  title: string;
  description: string;
  onChoose(): void;
}) {
  return (
    <label
      className={cn(
        'flex cursor-pointer items-start gap-2 rounded-sm border bg-raised px-2.5 py-2 hover:border-muted',
        'has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-focus',
        checked ? 'border-accent' : 'border-line-control'
      )}
    >
      <input type="radio" name={name} checked={checked} onChange={onChoose} className="mt-1 accent-accent-fill focus-visible:outline-none" />
      <span className="min-w-0">
        <span className="block text-body font-medium text-fg">{title}</span>
        <span className="block text-body-sm text-muted">{description}</span>
      </span>
    </label>
  );
}

export function NewComparison({
  profileId,
  step,
  query,
  onStep,
  onClose,
  onDone,
  hidden = false,
  readerMasks,
}: {
  profileId: string | null;
  step: SetupStep;
  /** Starting choices from the address (`?example=segmentation`, `?source=import`). */
  query: Record<string, string>;
  /**
   * Show a step; `replace` rewrites the address in place (a redirect, not a
   * move). False when a redirect was dropped because the address moved on.
   */
  onStep(step: SetupStep, replace?: boolean): boolean | void;
  /** Close; the draft is kept. */
  onClose(): void;
  /** The comparison was saved: open it. */
  onDone(id: string): void;
  /** Evaluate is not the view on screen: a choice that needs a yes waits until it is. */
  hidden?: boolean;
  /** Readers vs AI: the reader-mask tools (agreement, consensus), shown under the table import. */
  readerMasks?: ReactNode;
}) {
  const titleId = useId();
  const nameId = useId();
  const waitId = useId();
  const backend = useAppStore((s) => s.backend);
  const create = useComparisonStore((s) => s.create);
  const saved = useComparisonStore((s) => s.list);
  /** What deleting a table of reads does to the comparisons made from it. */
  const readsUsedBy = (id: string) => {
    const n = saved.filter((c) => c.results.store === 'reads' && c.results.readsId === id).length;
    return n === 0
      ? 'No saved comparison uses them. The file you imported them from is not changed.'
      : `${count(n, 'saved comparison')} made from them will say their reads are no longer kept.`;
  };
  const [draft, setDraft] = useState<SetupDraft>(() => readDraft(profileId));
  const [images, setImages] = useState<File[]>([]);
  const [masks, setMasks] = useState<File[]>([]);
  /** The files are the example's (the chest CT and its made reference), not the person's own. */
  const [exampleFiles, setExampleFiles] = useState(false);
  /** When the example's files and models were set, until Library lists the models and Review opens. */
  const [exampleWaiting, setExampleWaiting] = useState<number | null>(null);
  const pairs = useMemo(() => pairImagesAndMasks(images.map((f) => f.name), masks.map((f) => f.name)), [images, masks]);
  const files = useMemo(
    () => ({ images: images.length, masks: masks.length, paired: pairs.filter((c) => c.referenceName).length }),
    [images, masks, pairs]
  );
  const { ctx, ready } = useSetupContext(profileId, files);
  // The example: Review opens when both models are listed and ready to run (at most a few seconds).
  useEffect(() => {
    if (exampleWaiting === null) return;
    const done = () => {
      setExampleWaiting(null);
      setBusy(null);
      onStep('review', true);
      applied.current = null;
    };
    if (stepIssues('models', draft, ctx).length === 0) return done();
    const t = window.setTimeout(done, Math.max(0, exampleWaiting + 10_000 - Date.now()));
    return () => window.clearTimeout(t);
  }, [exampleWaiting, draft, ctx, onStep]);
  const [showIssues, setShowIssues] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  /** Readers vs AI: a table is open in step 2 whose AI column is not chosen yet (ReadsImport). */
  const [readsPending, setReadsPending] = useState<string | null>(null);
  /** Readers vs AI: the table of reads just added, until the setup's list of reads holds it. */
  const [addedReads, setAddedReads] = useState<string | null>(null);
  /** Readers vs AI: the table of reads waiting for the person to confirm its deletion. */
  const [deletingReads, setDeletingReads] = useState<ReadsTable | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<BatchProgress | null>(null);
  const cancelRef = useRef(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  // Run on images: the active label list, and what each model's saved label mapping does under it (#170).
  const labelList = useLabelSchemaStore((s) => activeList(s.record));
  const [mappingNotes, setMappingNotes] = useState<Array<{ tone: 'note' | 'warning'; text: string }>>([]);
  const runsOnImages = draft.type === 'segmentation' && draft.source === 'images';
  const modelsKey = draft.models.join('|');
  useEffect(() => {
    if (!profileId || !runsOnImages || step !== 'review') return setMappingNotes([]);
    let live = true;
    const models = modelsKey.split('|').flatMap((hash) => {
      const manifest = getEntry(profileId, hash)?.manifest;
      return manifest ? [{ hash, manifest }] : [];
    });
    void Promise.all(models.map((m) => mappingNote(profileId, m, labelList))).then((notes) => {
      if (live) setMappingNotes(notes.filter((n) => n !== null));
    });
    return () => {
      live = false;
    };
  }, [profileId, runsOnImages, step, modelsKey, labelList]);

  // The draft is kept per profile on every change.
  useEffect(() => writeDraft(profileId, draft), [profileId, draft]);

  // Starting choices from the address: applied once, then the address is tidied.
  const queryKey = JSON.stringify(query);
  const pendingQuery = Object.keys(query).length > 0;
  const applied = useRef<string | null>(null);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  /** A starting choice that would replace a setup in progress waits for a yes. */
  const [replacing, setReplacing] = useState<{ apply(): void } | null>(null);
  useEffect(() => {
    // Once the address is tidied, the same starting choice can come again (Home's example link twice).
    // Each tidy below (applied, declined, failed) also forgets it at once: the tidy and the same link
    // opened again can reach a render together, and then no render ever shows the address without it;
    // the setup waited for ever with "Run is available once your results are read" (#300 CI).
    if (!pendingQuery) applied.current = null;
    if (!ready || !pendingQuery || applied.current === queryKey) return;
    const example = query.example === 'segmentation';
    const imageExample = query.example === IMAGE_EXAMPLE;
    const current = draftRef.current;
    // The 24-case example is already the setup: opening it again replaces nothing, so it does not ask (#270).
    const sameExample =
      example && current.type === 'segmentation' && current.source === 'import' && current.dataset === EXAMPLE_RESULT_SET;
    const needsYes = current.type !== null && !sameExample && (example || imageExample || applyQuery(current, query) !== current);
    // Never ask over another view: the question waits until Evaluate is shown.
    if (needsYes && hidden) return;
    applied.current = queryKey;
    const apply = () => {
      if (imageExample) {
        // The example from real images (#155): the chest CT and two test models, ready to run.
        if (!profileId) {
          setError('No workspace profile is open. Choose one in the profile menu, then try again.');
          return;
        }
        setBusy('Preparing the example: the chest CT and two test models…');
        void prepareImageExample(profileId)
          .then((ex) => {
            setImages([ex.image]);
            setMasks([ex.reference]);
            setExampleFiles(true);
            setDraft({ ...EMPTY_DRAFT, type: 'segmentation', source: 'images', models: ex.models, images: 1, masks: 1 });
            // Review opens once Library lists the two models (the effect below); busy until then.
            setExampleWaiting(Date.now());
          })
          .catch((e: Error) => {
            setError(`The example could not be added: ${e.message}`);
            setBusy(null);
            onStep(step, true);
            applied.current = null;
          });
        return;
      }
      if (example) {
        setBusy('Adding the example results…');
        void addExampleResults(profileId)
          .then((ex) => {
            setDraft({ ...EMPTY_DRAFT, type: 'segmentation', source: 'import', dataset: ex.dataset, models: ex.models });
            onStep('review', true);
            applied.current = null;
          })
          .catch((e: Error) => {
            setError(`The example could not be added: ${e.message}`);
            onStep(step, true);
            applied.current = null;
          })
          .finally(() => setBusy(null));
        return;
      }
      setDraft((d) => applyQuery(d, query));
      onStep(step, true);
      applied.current = null;
    };
    if (needsYes) setReplacing({ apply });
    else apply();
  }, [ready, pendingQuery, queryKey, query, profileId, step, onStep, hidden]);

  // An address never shows a step whose earlier choices are missing. When the
  // address moved on before the redirect (a link opened right after a profile
  // switch), that address is shown and checked again once it arrives.
  const [recheck, setRecheck] = useState(0);
  useEffect(() => {
    if (!ready || pendingQuery || busy || running) return;
    const to = reachableStep(step, draft, ctx);
    if (to === step || onStep(to, true) !== false) return;
    const again = () => setRecheck((n) => n + 1);
    window.addEventListener('hashchange', again, { once: true });
    return () => window.removeEventListener('hashchange', again);
  }, [ready, pendingQuery, busy, running, step, draft, ctx, onStep, recheck]);

  // A new import (or run) is chosen as it arrives; the newest one before any is
  // chosen, or when the chosen one is gone (a draft from before imports were
  // told apart held a file name).
  const datasets = useMemo(() => datasetsFor(draft.type, ctx.records), [draft.type, ctx.records]);
  const chosenSet = datasets.find((s) => s.key === draft.dataset) ?? null;
  const known = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (!ready || !usesRecords(draft.type) || !draft.source || draft.source === 'dataset') return;
    const keys = datasets.map((s) => s.key);
    const before = known.current;
    known.current = new Set(keys);
    const fresh = before ? keys.find((k) => !before.has(k)) : undefined;
    if (fresh) setDraft((d) => chooseDataset(d, fresh));
    else if ((!draft.dataset || !keys.includes(draft.dataset)) && keys[0]) setDraft((d) => chooseDataset(d, keys[0]!));
  }, [ready, datasets, draft.type, draft.source, draft.dataset]);

  // "Cases from a dataset": the most recently changed Library dataset until one is chosen, or when the chosen one is gone.
  const libraries = ctx.datasets ?? [];
  const library = libraries.find((x) => x.id === draft.libraryDataset) ?? null;
  const newestLibrary = useMemo(
    () => [...(ctx.datasets ?? [])].sort((a, b) => (b.changedAt ?? '').localeCompare(a.changedAt ?? ''))[0]?.id ?? null,
    [ctx.datasets]
  );
  // With a dataset in Library, step 2 starts from it; the older sources are a click away.
  useEffect(() => {
    if (!ready || step !== 'cases' || draft.type !== 'segmentation' || draft.source || libraries.length === 0) return;
    setDraft((d) => chooseSource(d, 'dataset'));
  }, [ready, step, draft.type, draft.source, libraries.length]);
  useEffect(() => {
    if (!ready || draft.source !== 'dataset' || library || !newestLibrary) return;
    setDraft((d) => chooseLibraryDataset(d, newestLibrary));
  }, [ready, draft.source, library, newestLibrary]);
  const coverage = datasetCoverage(draft, ctx);
  // The results files a dataset comparison counts: the Leaderboard's default files on its cases, or the one chosen.
  const resultSetsForLibrary = useMemo(() => datasetResultSets(draft, ctx), [draft, ctx]);
  const defaultCounted = useMemo(() => datasetCounted({ ...draft, dataset: null }, ctx), [draft, ctx]);
  const chosenFile = draft.dataset && resultSetsForLibrary.some((x) => x.key === draft.dataset) ? draft.dataset : '';
  const defaultLabel =
    defaultCounted.length === 1
      ? (() => {
          const f = resultSetsForLibrary.find((x) => x.key === defaultCounted[0]);
          return f ? `${f.label} · ${count(f.cases, 'case')}` : '';
        })()
      : listNames(defaultCounted.map((k) => resultSetsForLibrary.find((x) => x.key === k)?.label.split(' · ')[0] ?? k));
  const [adding, setAdding] = useState(false);
  async function addExample(what: 'dataset' | 'results') {
    setAdding(true);
    setError(null);
    try {
      if (what === 'dataset') await addExampleDataset(profileId!);
      else await addExampleDatasetResults(profileId);
    } catch (e) {
      setError(`The example could not be added: ${(e as Error).message}`);
    } finally {
      setAdding(false);
    }
  }

  // Readers vs AI: the newest table of reads until one is chosen, or when the chosen one is gone.
  const readsList = ctx.reads ?? [];
  useEffect(() => {
    if (!addedReads) return;
    if (ctx.reads?.some((t) => t.id === addedReads)) return setAddedReads(null);
    // A read of the list that fails gives an empty list: Next must not wait for ever.
    const t = window.setTimeout(() => setAddedReads(null), 15_000);
    return () => window.clearTimeout(t);
  }, [addedReads, ctx.reads]);
  const reads = chosenReads(draft, ctx);
  const newestReads = readsList[readsList.length - 1]?.id ?? null;
  useEffect(() => {
    if (!ready || draft.type !== 'readers' || reads || !newestReads) return;
    setDraft((d) => chooseReads(d, newestReads));
  }, [ready, draft.type, reads, newestReads]);

  // A new step: its issues are hidden until Next is pressed, and focus goes to its title.
  const first = useRef(true);
  useEffect(() => {
    setShowIssues(false);
    setError(null);
    if (first.current) {
      first.current = false;
      return;
    }
    headingRef.current?.focus();
  }, [step]);

  const index = SETUP_STEPS.indexOf(step);
  // The stored results are read and any starting choices applied: the step's controls can show,
  // and Next or Run can be pressed. Until then the button is disabled and says why (#106).
  // Settled: the step's controls can show. Next also waits for a table of reads whose AI column is not chosen.
  const settled = !nextWait(step, { ready, pendingQuery, busy });
  const arriving = draft.type === 'readers' ? readsArrivingWait(addedReads, ctx.reads) : null;
  const wait = nextWait(step, { ready, pendingQuery, busy: busy ?? (step === 'cases' ? readsPending ?? arriving : null) });
  const issues = stepIssues(step, draft, ctx);
  const options = useMemo(() => modelOptions(draft, ctx), [draft, ctx]);
  const preview = setupPreview(draft, ctx);
  const name = draftName(draft, ctx);

  const go = useCallback((s: SetupStep) => onStep(s), [onStep]);

  async function run() {
    if (!profileId) {
      setError('No workspace profile is open. Choose one in the profile menu, then try again.');
      return;
    }
    if (!draft.type) {
      setError('Choose what you are comparing first.');
      return;
    }
    // A run saves into the profile it started in; a switch meanwhile stops it.
    const startedIn = profileId;
    const switched = () => useBenchmarkStore.getState().currentProfileId !== startedIn;
    // This setup closes with the switch (it is per profile), so report it in the app's errors too.
    const stopSwitched = () => {
      const text = 'The profile changed during the run, so nothing was saved. Open the first profile again and run the comparison there.';
      setError(text);
      useAppStore.getState().pushError(text);
    };
    setError(null);
    setRunning(true);
    cancelRef.current = false;
    try {
      let records = boundRecords(draft, ctx.records, ctx);
      if (draft.type === 'segmentation' && draft.source === 'images') {
        const [a, b] = draft.models;
        const out = await runModelPair({
          profileId,
          backend,
          images,
          masks,
          cases: pairs,
          modelA: { hash: a! },
          modelB: { hash: b! },
          surface: draft.surface,
          onProgress: setProgress,
          shouldCancel: () => cancelRef.current,
          loadModel: (hash) => loadTaskModel(profileId, hash),
          labelList,
        });
        if (cancelRef.current) {
          setError('Stopped. Nothing was saved.');
          return;
        }
        if (switched()) {
          stopSwitched();
          return;
        }
        await saveRecords(startedIn, out.records);
        records = out.records;
      }
      // The example's own files (#155): its result pages say the reference was made by the app.
      const example = exampleFiles && draft.type === 'segmentation' && draft.source === 'images';
      const input = { ...comparisonFromDraft(draft, ctx, records), ...(example ? { example: IMAGE_EXAMPLE } : {}) };
      const problem = comparisonProblem(input);
      if (problem) throw new Error(problem);
      if (switched()) {
        stopSwitched();
        return;
      }
      const saved = await create(input, startedIn);
      clearDraft(startedIn);
      onDone(saved.id);
    } catch (e) {
      setError(`The comparison was not saved: ${(e as Error).message}`);
    } finally {
      setRunning(false);
      setProgress(null);
    }
  }

  function next() {
    // A press before the setup has settled would be judged against a draft about to change.
    if (running || wait) return;
    if (issues.length > 0) {
      setShowIssues(true);
      return;
    }
    if (step === 'review') void run();
    else go(SETUP_STEPS[index + 1]!);
  }

  function back() {
    if (running) return;
    if (index === 0) onClose();
    else go(SETUP_STEPS[index - 1]!);
  }

  const update = (fn: (d: SetupDraft) => SetupDraft) => {
    setShowIssues(false);
    setDraft(fn);
  };

  // ---------------------------------------------------------------- step controls

  const typeControls = (
    <>
      <InlineMessage role="note">
        <span className="block">New here? Try the example: two test models on the chest CT that comes with the app, with both models chosen.</span>
        <a className="mt-1.5 inline-flex min-h-6 items-center rounded-sm font-medium text-accent underline-offset-2 hover:underline" href={`#/evaluate/new/review?example=${IMAGE_EXAMPLE}`}>
          Try the example comparison
        </a>
      </InlineMessage>
      <fieldset className="space-y-1.5">
        <legend className="sr-only">{SETUP_STEP_TITLES.type}</legend>
        {TYPE_OPTIONS.filter((o) => isAvailable(o.id)).map((o) => (
          <ChoiceCard
            key={o.id}
            name="comparison-type"
            checked={draft.type === o.id}
            title={o.title}
            description={o.description}
            onChoose={() => update((d) => chooseType(d, o.id))}
          />
        ))}
      </fieldset>
      <div className="space-y-1 text-body-sm text-muted">
        <h3 className="text-body-sm font-medium text-muted">Not available yet</h3>
        {TYPE_OPTIONS.filter((o) => !isAvailable(o.id)).map((o) => (
          <p key={o.id}>
            <span className="text-fg">{o.title}.</span> {o.unavailable}{' '}
            {o.tool && (
              <a href={o.tool.href} className="text-accent underline-offset-2 hover:underline">
                {o.tool.label}
              </a>
            )}
          </p>
        ))}
      </div>
    </>
  );

  const sources = draft.type ? typeOption(draft.type).sources : [];
  // A Library dataset is the first way in once there is one (spec §5); the others fold away.
  const datasetFirst = sources.includes('dataset') && libraries.length > 0;
  const sourceCard = (s: CaseSource) => (
    <ChoiceCard
      key={s}
      name="case-source"
      checked={draft.source === s}
      title={SOURCE_OPTIONS[s].title}
      description={SOURCE_OPTIONS[s].description}
      onChoose={() => update((d) => chooseSource(d, s))}
    />
  );
  const casesControls = (
    <>
      {sources.length > 1 && (
        <fieldset className="space-y-1.5">
          <legend className="sr-only">Where the cases come from</legend>
          {datasetFirst ? (
            <>
              {sourceCard('dataset')}
              <CollapsibleSection
                title="Other ways to choose cases"
                defaultOpen={draft.source !== null && draft.source !== 'dataset'}
                className="border-b-0"
                contentClassName="space-y-1.5 pt-1.5"
              >
                {sources.filter((s) => s !== 'dataset').map(sourceCard)}
              </CollapsibleSection>
            </>
          ) : (
            sources.map(sourceCard)
          )}
        </fieldset>
      )}
      {draft.type === 'segmentation' && draft.source === 'images' && (
        <div className="space-y-3">
          <FilePicker
            label="Images"
            help="NIfTI (.nii, .nii.gz). Choose several."
            multiple
            accept=".nii,.nii.gz,.gz"
            chosen={images.length ? count(images.length, 'image') : null}
            onFiles={(f) => {
              setImages(f);
              setExampleFiles(false);
              update((d) => ({ ...d, images: f.length }));
            }}
          />
          <FilePicker
            label="Reference masks"
            help="Matched to the images by file name."
            multiple
            accept=".nii,.nii.gz,.gz"
            chosen={masks.length ? count(masks.length, 'mask') : null}
            onFiles={(f) => {
              setMasks(f);
              setExampleFiles(false);
              update((d) => ({ ...d, masks: f.length }));
            }}
          />
        </div>
      )}
      {draft.source === 'dataset' &&
        (libraries.length === 0 ? (
          <InlineMessage>
            <span className="block">No datasets in Library yet.</span>
            <span className="mt-1.5 flex flex-wrap items-center gap-3">
              <Button size="xs" variant="primary" disabled={adding || !profileId} onClick={() => void addExample('dataset')}>
                {adding ? 'Adding…' : 'Add the example set'}
              </Button>
              <a href="#/library/datasets" className="text-accent underline-offset-2 hover:underline">
                Open datasets
              </a>
            </span>
          </InlineMessage>
        ) : (
          <>
            <Field label="Dataset" help="The comparison keeps the version it uses, so later changes to the dataset do not alter it.">
              <Select value={draft.libraryDataset ?? ''} onChange={(e) => update((d) => chooseLibraryDataset(d, e.target.value))}>
                {libraries.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name} · version {shortVersion(x.version)} · {count(x.cases.length, 'case')}
                  </option>
                ))}
              </Select>
            </Field>
            {resultSetsForLibrary.length > 1 && (
              <Field label="Results to count" help="As on the Leaderboard: each file counts unless a newer one has the same model on the same cases.">
                <Select value={chosenFile} onChange={(e) => update((d) => chooseDataset(d, e.target.value))}>
                  <option value="">{defaultLabel}</option>
                  {resultSetsForLibrary
                    .filter((x) => !(defaultCounted.length === 1 && x.key === defaultCounted[0]))
                    .map((x) => (
                      <option key={x.key} value={x.key}>
                        {x.label} · {count(x.cases, 'case')}
                      </option>
                    ))}
                </Select>
              </Field>
            )}
          </>
        ))}
      {draft.type === 'readers' && readsList.length > 0 && (
        <div className="flex items-start gap-2">
          <Field label="Reads to compare" help="Each import of a table is a separate choice." className="flex-1">
            <Select value={draft.reads ?? ''} onChange={(e) => update((d) => chooseReads(d, e.target.value))}>
              {readsList.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.ai.name} · {readsLabel(t)}
                </option>
              ))}
            </Select>
          </Field>
          {reads && (
            <Button variant="ghost" size="sm" className="mt-6" onClick={() => setDeletingReads(reads)}>
              Delete these reads
            </Button>
          )}
        </div>
      )}
      {draft.type === 'readers' && reads?.example && (
        <InlineMessage>These reads are made up and come with the app, to try this page. They are not anyone's real reads.</InlineMessage>
      )}
      {draft.source && draft.source !== 'dataset' && draft.type !== 'agent-workups' && draft.type !== 'readers' && !(draft.type === 'segmentation' && draft.source === 'images') &&
        datasets.length > 0 && (
          <Field label="Results to compare" help="Each import of a file, and each run, is a separate choice.">
            <Select value={draft.dataset ?? ''} onChange={(e) => update((d) => chooseDataset(d, e.target.value))}>
              {datasets.map((s) => (
                <option key={s.key} value={s.key}>
                  {s.label} · {count(s.cases, 'case')} · {count(s.models, 'model')}
                </option>
              ))}
            </Select>
          </Field>
        )}
    </>
  );

  const modelsControls =
    options.length === 0 ? (
      <InlineMessage>
        {draft.source === 'images' ? (
          <>
            No models in Library yet.{' '}
            <Button size="xs" onClick={() => openAddModel('evaluate')} data-testid="evaluate-add-model">
              Add a model…
            </Button>
          </>
        ) : (
          'These results have no models yet. Go back and choose other results.'
        )}
      </InlineMessage>
    ) : (
      <fieldset className="space-y-1.5">
        <legend className="sr-only">Models</legend>
        {options.map((o) => {
          const on = draft.models.includes(o.id);
          return (
            <div
              key={o.id}
              className={cn('rounded-sm border bg-raised px-2.5 py-2', on ? 'border-accent' : 'border-line-control')}
            >
              <Checkbox
                label={
                  <span className="min-w-0">
                    <span className="font-medium">{o.name}</span>
                    {o.detail && <span className="ml-2 text-body-sm text-muted">{o.detail}</span>}
                  </span>
                }
                checked={on}
                onChange={(e) => update((d) => toggleModel(d, o.id, e.target.checked))}
              />
              {o.checks.length > 0 && (
                <div className="mt-1 space-y-0.5 pl-6">
                  {o.checks.map((c) => (
                    <CheckLine key={c.text} check={c} />
                  ))}
                </div>
              )}
            </div>
          );
        })}
        {draft.source === 'images' && (
          <Button size="xs" variant="ghost" onClick={() => openAddModel('evaluate')} data-testid="evaluate-add-model">
            Add a model…
          </Button>
        )}
      </fieldset>
    );

  const notes = reviewNotes(draft, ctx);
  const reviewControls = (
    <>
      <Field label="Name" help="Shown in the list of comparisons and in the command palette.">
        <Input
          id={nameId}
          value={name}
          maxLength={MAX_NAME}
          onChange={(e) => update((d) => ({ ...d, name: e.target.value, nameEdited: true }))}
        />
      </Field>
      {draft.type === 'segmentation' && draft.source === 'images' && (
        <Checkbox
          label="Boundary distances (HD95, ASSD), slower"
          checked={draft.surface}
          onChange={(e) => update((d) => ({ ...d, surface: e.target.checked }))}
        />
      )}
      {runsOnImages && exampleFiles && (
        <div data-testid="image-example-note">
          <InlineMessage role="note">{IMAGE_EXAMPLE_NOTE}</InlineMessage>
        </div>
      )}
      {notes.map((n) => (
        <InlineMessage key={n} tone="warning">
          {n}
        </InlineMessage>
      ))}
      {runsOnImages &&
        mappingNotes.map((n) => (
          <div key={n.text} data-testid="mapping-note">
            <InlineMessage tone={n.tone === 'warning' ? 'warning' : 'neutral'} role="note">
              {n.text}
            </InlineMessage>
          </div>
        ))}
    </>
  );

  const controls: Record<SetupStep, ReactNode> = {
    type: typeControls,
    cases: casesControls,
    models: modelsControls,
    review: reviewControls,
  };

  // ---------------------------------------------------------------- summaries of done steps

  const summaries: Record<SetupStep, ReactNode> = {
    type: draft.type ? typeOption(draft.type).title : null,
    cases:
      draft.source === 'images'
        ? `${count(files.images, 'image')}, ${files.paired} with a reference mask`
        : draft.source === 'dataset'
          ? library
            ? `${library.name}, version ${shortVersion(library.version)} · ${count(library.cases.length, 'case')}`
            : null
          : draft.type === 'readers'
            ? reads
              ? readsLabel(reads)
              : null
          : draft.type === 'agent-workups'
          ? `${count(new Set(ctx.traces.map((t) => t.caseId)).size, 'case')} in imported traces`
          : chosenSet
            ? `${chosenSet.label} · ${count(chosenSet.cases, 'case')}`
            : null,
    models: preview.models.length ? suggestedName(preview.models) : null,
    review: null,
  };

  // ---------------------------------------------------------------- the preview

  const table = casesTable(draft, ctx);
  const casesPreview =
    draft.source === 'images' ? (
      pairs.length > 0 && (
        <Table aria-label="Images and their reference masks">
          <THead>
            <tr>
              <Th>Case</Th>
              <Th>Image</Th>
              <Th>Reference mask</Th>
            </tr>
          </THead>
          <tbody>
            {pairs.slice(0, 8).map((c) => (
              <Tr key={c.caseId}>
                <Td>{c.caseId}</Td>
                <Td className="font-mono text-body-sm">{c.imageName}</Td>
                <Td className={c.referenceName ? 'font-mono text-body-sm' : 'text-warning'}>
                  {c.referenceName ?? 'None with this name'}
                </Td>
              </Tr>
            ))}
            {pairs.length > 8 && (
              <Tr>
                <Td colSpan={3} className="text-muted">
                  {pairs.length - 8} more
                </Td>
              </Tr>
            )}
          </tbody>
        </Table>
      )
    ) : (
      // A dataset no model covers yet is said above, not listed as bare case ids.
      table.total > 0 &&
      table.models.length > 0 && (
        <Table aria-label="Cases scored by each model">
          <THead>
            <tr>
              <Th>Case</Th>
              {table.models.map((m) => (
                <Th key={m}>{m}</Th>
              ))}
            </tr>
          </THead>
          <tbody>
            {table.rows.map((r) => (
              <Tr key={r.caseId}>
                <Td>{r.caseId}</Td>
                {r.has.map((h, i) => (
                  <Td key={i} className={h ? 'text-fg' : 'text-subtle'}>
                    {h ? (
                      <>
                        <Check aria-hidden="true" className="mr-1 inline h-3.5 w-3.5 text-success" />
                        Scored
                      </>
                    ) : (
                      'No result'
                    )}
                  </Td>
                ))}
              </Tr>
            ))}
            {table.total > table.rows.length && (
              <Tr>
                <Td colSpan={table.models.length + 1} className="text-muted">
                  {table.total - table.rows.length} more
                </Td>
              </Tr>
            )}
            {(table.uncovered ?? 0) > 0 && (
              <Tr>
                <Td colSpan={table.models.length + 1} className="text-muted">
                  {count(table.uncovered!, 'case')} without results
                </Td>
              </Tr>
            )}
          </tbody>
        </Table>
      )
    );

  // Step 2's tool for bringing cases in: open while there is nothing to choose, folded after.
  const tool =
    draft.type === 'readers' ? (
      <ReadsImport profileId={profileId} onAdded={(t) => {
          setAddedReads(t.id);
          update((d) => chooseReads(d, t.id));
        }} onPending={setReadsPending} />
    ) : draft.type === 'agent-workups' ? (
      <TraceEvalPanel key={`traces-${profileId ?? ''}`} />
    ) : draft.type === 'classification' ? (
      <BenchmarkClassifyPanel />
    ) : draft.type === 'foundation' ? (
      <FoundationBenchmarkPanel />
    ) : draft.type === 'segmentation' && draft.source === 'import' ? (
      <BenchmarkResultsImportPanel />
    ) : draft.type === 'segmentation' && draft.source === 'dataset' && library && library.kind !== 'example' ? (
      // The example results are for other cases; the example set has its own button above.
      <BenchmarkResultsImportPanel example={false} />
    ) : null;
  const readerCaseCount = useBenchmarkStore((st) => st.readerCases.length);
  const toolTitle =
    draft.type === 'readers'
      ? 'Table of reads'
      : draft.type === 'agent-workups'
      ? 'Trace files'
      : draft.type === 'classification'
        ? 'Classification results'
        : draft.type === 'foundation'
          ? 'Encoder benchmark'
          : 'Results file';
  const haveCases =
    draft.type === 'agent-workups'
      ? ctx.traces.length > 0
      : draft.type === 'readers'
        ? readsList.length > 0
        : draft.source === 'dataset'
        ? (coverage?.models.length ?? 0) > 0
        : datasets.length > 0;
  const [toolOpen, setToolOpen] = useState<boolean | null>(null);
  const toolShown = toolOpen ?? !haveCases;

  const shortcut = IS_MAC ? '⌘' : 'Ctrl';
  const following = SETUP_STEPS[index + 1];
  const nextLabel = !following || following === 'type' ? 'Run comparison' : SETUP_STEP_NEXT[following];

  return (
    <div
      role="region"
      aria-labelledby={titleId}
      className="flex min-h-0 min-w-0 flex-1"
      onKeyDown={(e) => {
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          next();
        }
      }}
    >
      <div className="flex w-[400px] shrink-0 flex-col border-r border-line bg-panel xl:w-[440px]">
        <div className="flex h-12 shrink-0 items-center gap-2 border-b border-line px-3">
          <Button variant="ghost" size="icon" aria-label="Close new comparison" title="Close. Your choices are kept." onClick={onClose}>
            <X />
          </Button>
          <h1 id={titleId} className="min-w-0 flex-1 truncate text-title font-semibold text-fg">
            New comparison
          </h1>
          <span className="shrink-0 text-body-sm text-muted">
            Step {index + 1} of {SETUP_STEPS.length}
          </span>
        </div>
        <ol className="min-h-0 flex-1 overflow-y-auto px-4">
          {SETUP_STEPS.map((s, i) => (
            <StepItem
              key={s}
              step={s}
              state={i < index ? 'done' : i === index ? 'current' : 'later'}
              summary={summaries[s]}
              help={stepHelp(s, draft)}
              {...(i === index ? { headingRef } : {})}
              onEdit={() => go(s)}
            >
              {i !== index ? null : settled ? (
                controls[s]
              ) : (
                <InlineMessage role="status">Reading your results…</InlineMessage>
              )}
            </StepItem>
          ))}
        </ol>
        <div className="shrink-0 space-y-2 border-t border-line p-4">
          {wait && (
            <div id={waitId}>
              <InlineMessage role="status">{wait}</InlineMessage>
            </div>
          )}
          {showIssues && issues.length > 0 && <InlineMessage tone="danger">{issues.join(' ')}</InlineMessage>}
          {error && <InlineMessage tone="danger">{error}</InlineMessage>}
          {running && (
            <div className="space-y-1" role="status">
              <Progress value={progress ? ((progress.index + 1) / progress.total) * 100 : undefined} aria-label="Run progress" />
              <span className="text-body-sm text-muted">
                {progress ? `Case ${progress.index + 1} of ${progress.total} · ${progress.caseId}` : 'Saving…'}
              </span>
            </div>
          )}
          {/* Back or Cancel at its own width; the next step takes the rest, so its label always fits. */}
          <div className="flex gap-2">
            {running && draft.source === 'images' ? (
              <Button size="md" onClick={() => (cancelRef.current = true)}>
                Stop
              </Button>
            ) : (
              <Button size="md" onClick={back} disabled={running}>
                {index === 0 ? 'Cancel' : 'Back'}
              </Button>
            )}
            <Button
              size="md"
              variant="primary"
              className="min-w-0 flex-1"
              onClick={next}
              disabled={running || !!wait}
              aria-describedby={wait ? waitId : undefined}
              aria-keyshortcuts={IS_MAC ? 'Meta+Enter' : 'Control+Enter'}
            >
              {nextLabel}
              <kbd aria-hidden="true" className="hidden rounded-sm border border-current px-1 font-sans text-caption font-normal opacity-70 xl:inline">
                {shortcut} ↵
              </kbd>
            </Button>
          </div>
        </div>
      </div>

      <div className={cn('min-h-0 min-w-0 flex-1 overflow-y-auto bg-canvas', NARROW_CONTENT)}>
        <div className="max-w-page space-y-4 px-6 py-5">
          <div className="flex items-baseline justify-between gap-3">
            <h2 className="text-title font-semibold text-fg">Preview</h2>
            <span className="text-body-sm text-muted">Updates as you choose</span>
          </div>
          <div className="grid grid-cols-3 divide-x divide-line rounded-sm border border-line bg-panel">
            <Kpi label="Cases" value={preview.cases ?? '—'} note={preview.casesNote} />
            <Kpi label="Models" value={preview.models.length || '—'} note={preview.models.length ? suggestedName(preview.models) : null} />
            <Kpi
              label={draft.source === 'images' ? 'Cases from' : draft.source === 'dataset' ? 'Dataset' : draft.type === 'readers' ? 'Reads' : 'Results'}
              value={
                draft.source === 'images'
                  ? 'This device'
                  : draft.type === 'agent-workups'
                    ? ctx.traces.length
                      ? 'Imported traces'
                      : '—'
                    : (preview.dataset ?? '—')
              }
            />
          </div>
          {step !== 'type' && preview.leftOut && <p className="text-body-sm text-muted">{preview.leftOut}</p>}
          {step !== 'type' && coverage && (
            <section aria-label="Cases each model covers" className="space-y-1.5">
              <h3 className="text-body font-semibold text-fg">Cases each model covers</h3>
              {coverage.models.length === 0 ? (
                library?.kind === 'example' ? (
                  <div className="flex flex-wrap items-center gap-3 text-body-sm text-muted">
                    <span>No stored results cover this example case yet.</span>
                    <Button size="xs" disabled={adding} onClick={() => void addExample('results')}>
                      {adding ? 'Adding…' : 'Use example results for it'}
                    </Button>
                  </div>
                ) : (
                  <div className="space-y-1.5 text-body-sm text-muted">
                    <p>
                      {library?.kind === 'dicom'
                        ? 'Results must name each case by its series UID. Import a results file keyed by series UID below, or run both models on the images.'
                        : `No stored results cover these ${count(coverage.cases, 'case')} yet. Import results that name these cases below, or run both models on the images.`}
                    </p>
                    <Button size="xs" onClick={() => update((d) => chooseSource(d, 'images'))}>
                      Run on images instead
                    </Button>
                  </div>
                )
              ) : (
                <ul className="space-y-1">
                  {coverage.models.map((m) => (
                    <li key={m.id} className="flex items-center gap-3 text-body-sm">
                      <span className="w-40 min-w-0 truncate text-fg" title={m.name}>
                        {m.name}
                      </span>
                      <span
                        aria-hidden="true"
                        className="relative h-1.5 max-w-[240px] flex-1 overflow-hidden rounded-sm bg-raised forced-colors:border forced-colors:border-[color:CanvasText]"
                      >
                        <span
                          className="absolute inset-y-0 left-0 bg-accent forced-colors:[background-color:Highlight] forced-colors:[forced-color-adjust:none]"
                          style={{ width: `${(m.cases / Math.max(1, coverage.cases)) * 100}%` }}
                        />
                      </span>
                      <span className="shrink-0 tabular-nums text-muted">
                        {m.cases} of {coverage.cases}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              {library?.kind === 'example' && coverage.models.length > 0 && (
                // The set has no reference mask, yet its results have Dice: say where those come from.
                <p className="text-body-sm text-muted">
                  The example scores are made up. Imported scores were computed elsewhere, so the set needs no reference of its own.
                </p>
              )}
            </section>
          )}
          {step === 'cases' && tool && (
            <div className="rounded-sm border border-line bg-panel">
              <CollapsibleSection
                className="border-b-0"
                open={toolShown}
                onOpenChange={setToolOpen}
                keepMounted
                title={toolTitle}
                trailing={haveCases ? 'Add more' : undefined}
                contentClassName="border-t border-line pt-3"
              >
                {tool}
              </CollapsibleSection>
            </div>
          )}
          {step === 'cases' && draft.type === 'readers' && readerMasks && (
            <div className="rounded-sm border border-line bg-panel">
              <CollapsibleSection
                className="border-b-0"
                title="Reader masks on the open study"
                trailing={readerCaseCount > 0 ? count(readerCaseCount, 'case') : undefined}
                contentClassName="border-t border-line pt-3"
              >
                <p className="mb-3 text-body-sm text-muted">
                  Agreement between readers' masks of one case, and a consensus mask to score against. Not saved as a comparison.
                </p>
                {readerMasks}
              </CollapsibleSection>
            </div>
          )}
          {step !== 'type' && draft.type === 'readers' && reads && (
            <Table aria-label="First cases with each reader's read and the AI's">
              <THead>
                <tr>
                  <Th>Case</Th>
                  {reads.readers.map((r) => (
                    <Th key={r}>{r}</Th>
                  ))}
                  <Th>{reads.ai.name}</Th>
                </tr>
              </THead>
              <tbody>
                {reads.cases.slice(0, 8).map((c, i) => (
                  <Tr key={c}>
                    <Td className="font-mono text-body-sm">{c}</Td>
                    {reads.values[i]!.map((v, j) => (
                      <Td key={j} className={v === null ? 'text-subtle' : undefined}>
                        {v ?? 'Not read'}
                      </Td>
                    ))}
                    <Td>{reads.ai.values[i] ?? 'Not read'}</Td>
                  </Tr>
                ))}
                {reads.cases.length > 8 && (
                  <Tr>
                    <Td colSpan={reads.readers.length + 2} className="text-muted">
                      {reads.cases.length - 8} more
                    </Td>
                  </Tr>
                )}
              </tbody>
            </Table>
          )}
          {step !== 'type' && casesPreview}
          {step === 'type' && (
            <p className="text-body text-muted">
              The cases and models you choose appear here, with how many cases the models share.
            </p>
          )}
          <p className="text-body-sm text-subtle">Files are read on this device. Nothing is uploaded.</p>
        </div>
      </div>
      {deletingReads && (
        <ConfirmDialog
          title="Delete these reads?"
          description={readsUsedBy(deletingReads.id)}
          confirmLabel="Delete reads"
          cancelLabel="Keep them"
          onClose={() => setDeletingReads(null)}
          onConfirm={() => {
            const t = deletingReads;
            setDeletingReads(null);
            // The newest table left is chosen next (the effect above).
            if (profileId) void deleteReads(profileId, t.id);
          }}
        />
      )}
      {replacing && (
        <ConfirmDialog
          title="Replace the comparison you were setting up?"
          description="Opening this clears the choices you have made so far. Keep them to carry on where you left off."
          confirmLabel="Replace it"
          cancelLabel="Keep my choices"
          onClose={() => {
            setReplacing(null);
            onStep(step, true);
            applied.current = null;
          }}
          onConfirm={() => {
            const { apply } = replacing;
            setReplacing(null);
            apply();
          }}
        />
      )}
    </div>
  );
}

/** "a.csv and b.csv", "a.csv, b.csv and c.csv". */
function listNames(names: readonly string[]): string {
  return names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}
