import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ArrowRight,
  Boxes,
  Circle,
  CircleCheck,
  File,
  GitCompareArrows,
  ListChecks,
  PenLine,
  ScanLine,
  Search,
  TriangleAlert,
  Upload,
  type LucideIcon,
} from 'lucide-react';
import { listRecords } from '../lib/benchmark/store';
import type { BenchmarkRecord } from '../lib/benchmark/types';
import { useAppStore } from '../lib/state/store';
import { useBenchmarkStore } from '../lib/state/benchmarkStore';
import { loadMonitoring } from '../lib/state/profile-data';
import { monitorAuditStore } from '../lib/state/audit-store';
import {
  HOME_LINKS,
  HOME_TASKS,
  commandById,
  commandPath,
  recentCommands,
  type Command,
} from '../lib/ui/commands';
import {
  GETTING_STARTED_EVENT,
  checklistSignals,
  checklistView,
  pendingStopRules,
  readChecklist,
  startCompletes,
  stepCommand,
  updateChecklist,
  withHidden,
  withStepDone,
  type ChecklistState,
  type StepId,
} from '../lib/ui/getting-started';
import { PRIVACY_NOTE } from '../lib/ui/privacy';
import { cn } from '../lib/ui/cn';
import { Button } from './ui/Button';
import { Progress } from './ui/Progress';

const TASK_ICONS: Record<string, LucideIcon> = {
  'task:compare-models': GitCompareArrows,
  'task:check-over-time': Activity,
  'task:review-study': ScanLine,
  'task:annotate': PenLine,
};

const LINK_ICONS: Record<string, LucideIcon> = {
  'task:import-results': Upload,
  'task:agent-workups': ListChecks,
  'task:try-foundation': Boxes,
  'task:search-idc': Search,
};

const MAX_RECENT = 3;

/** One task card: the whole card is the button; its name is the title alone. */
function TaskCard({ command, onRun }: { command: Command; onRun(c: Command): void }) {
  const id = useId();
  const Icon = TASK_ICONS[command.id] ?? ArrowRight;
  return (
    <li className="flex">
      <button
        type="button"
        onClick={() => onRun(command)}
        aria-labelledby={`${id}-t`}
        aria-describedby={`${id}-d ${id}-w`}
        className="flex w-full items-start gap-3 rounded-md border border-line bg-panel p-4 text-left transition-colors hover:border-line-strong hover:bg-hover motion-reduce:transition-none"
      >
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-accent-soft text-accent">
          <Icon aria-hidden="true" className="h-4 w-4 stroke-[1.5]" />
        </span>
        <span className="min-w-0 flex-1">
          <span id={`${id}-t`} className="block text-title font-semibold text-fg">
            {command.title}
          </span>
          <span id={`${id}-d`} className="mt-1 block text-body text-muted">
            {command.description}
          </span>
          <span id={`${id}-w`} className="mt-2 block text-body-sm text-subtle">
            Opens {commandPath(command)}
          </span>
        </span>
      </button>
    </li>
  );
}

/** Reads what the profile has stored that the checklist and the alert card need. */
function useProfileFacts(profileId: string | null) {
  const [facts, setFacts] = useState<{
    profileId: string | null;
    records: BenchmarkRecord[];
    monitoring: number;
    alarms: number;
  }>({ profileId: null, records: [], monitoring: 0, alarms: 0 });
  useEffect(() => {
    let cancelled = false;
    if (!profileId) return;
    // All local: the profile's results file, its saved monitoring records and
    // its monitoring audit log. A read that fails counts as nothing stored.
    void Promise.all([
      listRecords(profileId).catch(() => []),
      loadMonitoring(profileId)
        .then((m) => m?.records.length ?? 0)
        .catch(() => 0),
      monitorAuditStore()
        .load(profileId)
        .then(pendingStopRules)
        .catch(() => 0),
    ]).then(([records, monitoring, alarms]) => {
      if (!cancelled) setFacts({ profileId, records, monitoring, alarms });
    });
    return () => {
      cancelled = true;
    };
  }, [profileId]);
  return facts.profileId === profileId ? facts : null;
}

/** The profile's checklist, re-read when something outside Home changes it. */
function useChecklist(profileId: string | null) {
  const [state, setState] = useState<ChecklistState>(() =>
    profileId ? readChecklist(profileId) : { done: [], hidden: false }
  );
  useEffect(() => {
    const read = () => setState(profileId ? readChecklist(profileId) : { done: [], hidden: false });
    read();
    window.addEventListener(GETTING_STARTED_EVENT, read);
    return () => window.removeEventListener(GETTING_STARTED_EVENT, read);
  }, [profileId]);
  const update = useCallback(
    (change: (s: ChecklistState) => ChecklistState) => {
      if (profileId) setState(updateChecklist(profileId, change));
      else setState(change);
    },
    [profileId]
  );
  return [state, update] as const;
}

function GettingStarted({
  state,
  signals,
  onStart,
  onHide,
}: {
  state: ChecklistState;
  signals: Partial<Record<StepId, boolean>>;
  onStart(id: StepId): void;
  onHide(): void;
}) {
  const view = checklistView(state, signals);
  const pct = Math.round((view.doneCount / view.total) * 100);
  return (
    <section
      aria-labelledby="home-start"
      className="rounded-md border border-line bg-panel p-4"
    >
      <div className="flex items-baseline justify-between gap-2">
        <h2 id="home-start" className="text-title font-semibold text-fg">
          Get started
        </h2>
        <span className="text-body-sm text-muted tabular-nums">
          {view.doneCount} of {view.total}
        </span>
      </div>
      <Progress
        value={pct}
        aria-label={`Getting started: ${view.doneCount} of ${view.total} done`}
        className="mt-3"
      />
      <ol className="mt-3 space-y-2.5">
        {view.steps.map((step) => {
          const next = step.id === view.next;
          return (
            <li key={step.id} className="flex gap-2">
              {step.done ? (
                <CircleCheck aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 stroke-[1.5] text-success" />
              ) : (
                <Circle
                  aria-hidden="true"
                  className={cn('mt-0.5 h-4 w-4 shrink-0 stroke-[1.5]', next ? 'text-accent' : 'text-subtle')}
                />
              )}
              <div className="min-w-0 flex-1">
                <span className={cn('text-body', step.done ? 'text-muted line-through' : 'text-fg')}>
                  {step.title}
                </span>
                {step.done && <span className="sr-only"> (done)</span>}
                {next && (
                  <>
                    <p className="mt-0.5 text-body-sm text-muted">{step.hint}</p>
                    <Button
                      variant="primary"
                      size="xs"
                      className="mt-2"
                      onClick={() => onStart(step.id)}
                      aria-describedby={`home-step-${step.id}`}
                    >
                      Start
                    </Button>
                    <span id={`home-step-${step.id}`} className="sr-only">
                      {step.title}
                    </span>
                  </>
                )}
              </div>
            </li>
          );
        })}
      </ol>
      {view.next === null && (
        <p className="mt-3 text-body-sm text-muted">All five steps are done.</p>
      )}
      <div className="mt-3 border-t border-line pt-2">
        <button
          type="button"
          onClick={onHide}
          className="rounded-sm text-body-sm text-accent underline-offset-2 hover:underline"
        >
          Hide this list
        </button>
      </div>
    </section>
  );
}

/**
 * Home (UX spec §4): what you can do here, what you did last, and a short
 * checklist that walks through the bundled examples. Every task and link is
 * a command from the registry (lib/ui/commands.ts), so Home, the rail and
 * the palette say the same thing and lead to the same place. Nothing here
 * reaches the network; the reads are the profile's local stores.
 */
export function Home({ onRun }: { onRun(c: Command): void }) {
  const profileId = useBenchmarkStore((s) => s.currentProfileId);
  const storeRecords = useBenchmarkStore((s) => s.records);
  const recentFiles = useAppStore((s) => s.recentFiles);
  const studyOpen = useAppStore((s) => s.volume !== null);
  const resultReady = useAppStore((s) => s.result !== null);
  const modelFolderChosen = useAppStore((s) => Boolean(s.prefs.modelDownloadDirName));
  const facts = useProfileFacts(profileId);
  const [checklist, updateList] = useChecklist(profileId);
  const [justHidden, setJustHidden] = useState(false);
  const mainRef = useRef<HTMLElement>(null);

  const signals = useMemo(
    () =>
      checklistSignals({
        recentFiles,
        studyOpen,
        resultReady,
        records: storeRecords.length ? storeRecords : (facts?.records ?? []),
        monitoringRecords: facts?.monitoring ?? 0,
        modelFolderChosen,
      }),
    [recentFiles, studyOpen, resultReady, storeRecords, facts, modelFolderChosen]
  );

  // A step the app saw done stays done (a model result, for one, is gone after a reload).
  useEffect(() => {
    const fresh = (Object.keys(signals) as StepId[]).filter(
      (id) => signals[id] && !checklist.done.includes(id)
    );
    if (fresh.length) updateList((s) => fresh.reduce(withStepDone, s));
  }, [signals, checklist.done, updateList]);

  const startStep = (id: StepId) => {
    if (startCompletes(id)) updateList((s) => withStepDone(s, id));
    onRun(stepCommand(id));
  };
  const hide = () => {
    updateList((s) => withHidden(s, true));
    setJustHidden(true);
    mainRef.current?.focus({ preventScroll: true });
  };

  const recents = recentCommands(recentFiles).slice(0, MAX_RECENT);
  const alarms = facts?.alarms ?? 0;
  const monitoring = commandById('task:check-over-time')!;

  return (
    <main
      ref={mainRef}
      data-view="home"
      tabIndex={-1}
      aria-label="Home"
      className="min-h-0 min-w-0 flex-1 overflow-y-auto outline-none"
    >
      <div className="mx-auto grid max-w-[1120px] gap-x-8 gap-y-6 px-8 py-10 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="min-w-0">
          <section aria-labelledby="home-title">
            <h1 id="home-title" className="text-display font-semibold text-fg">
              What do you want to do?
            </h1>
            <p className="mt-1 text-body text-muted">
              Pick a task and TAMIAS opens the page for it. Everything runs on this computer.
            </p>
            <ul aria-label="Tasks" className="mt-6 grid gap-3 sm:grid-cols-2">
              {HOME_TASKS.map((c) => (
                <TaskCard key={c.id} command={c} onRun={onRun} />
              ))}
            </ul>
            <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 text-body-sm">
              <span className="text-subtle">Also:</span>
              {HOME_LINKS.map((c) => {
                const Icon = LINK_ICONS[c.id] ?? ArrowRight;
                return (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => onRun(c)}
                    title={c.description}
                    className="inline-flex items-center gap-1.5 rounded-sm text-accent underline-offset-2 hover:underline"
                  >
                    <Icon aria-hidden="true" className="h-3.5 w-3.5 stroke-[1.5]" />
                    {c.title}
                  </button>
                );
              })}
            </div>
          </section>

          <section aria-labelledby="home-recent" className="mt-10">
            <h2 id="home-recent" className="text-title font-semibold text-fg">
              Continue where you left off
            </h2>
            {recents.length === 0 ? (
              <p className="mt-2 text-body text-muted">
                Nothing yet. Studies and models you open in this profile are listed here.
              </p>
            ) : (
              <ul className="mt-3 divide-y divide-line overflow-hidden rounded-md border border-line bg-panel">
                {recents.map((c) => (
                  <li key={c.id}>
                    <button
                      type="button"
                      onClick={() => onRun(c)}
                      className="flex w-full items-center gap-3 px-4 py-2.5 text-left transition-colors hover:bg-hover motion-reduce:transition-none"
                    >
                      <File aria-hidden="true" className="h-4 w-4 shrink-0 stroke-[1.5] text-muted" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-body text-fg">{c.title}</span>
                        <span className="block truncate text-body-sm text-muted">{c.description}</span>
                      </span>
                      <span className="shrink-0 text-body-sm text-subtle">Opens {c.where}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>

        <div className="min-w-0 space-y-3">
          {!checklist.hidden && (
            <GettingStarted state={checklist} signals={signals} onStart={startStep} onHide={hide} />
          )}
          <p role="status" className={cn('text-body-sm text-muted', !justHidden && 'sr-only')}>
            {checklist.hidden && justHidden
              ? 'Checklist hidden. Search for “Show getting started” to bring it back.'
              : ''}
          </p>
          {alarms > 0 && (
            <section
              aria-labelledby="home-alert"
              className="rounded-md border border-warning/50 bg-panel p-4"
            >
              <h2 id="home-alert" className="flex items-center gap-2 text-title font-semibold text-fg">
                <TriangleAlert aria-hidden="true" className="h-4 w-4 shrink-0 stroke-[1.5] text-warning" />
                {alarms === 1 ? '1 alarm needs a decision' : `${alarms} alarms need a decision`}
              </h2>
              <p className="mt-1 text-body-sm text-muted">
                A monitoring stop rule fired. Choose to continue, pause the model, or retrain.
              </p>
              <button
                type="button"
                onClick={() => onRun(monitoring)}
                className="mt-2 rounded-sm text-body-sm text-accent underline-offset-2 hover:underline"
              >
                Review in Monitoring
              </button>
            </section>
          )}
          <p className="rounded-md border border-line px-4 py-3 text-body-sm text-muted">
            {PRIVACY_NOTE}
          </p>
        </div>
      </div>
    </main>
  );
}
