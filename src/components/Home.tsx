import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ArrowRight,
  Boxes,
  ChevronRight,
  Circle,
  CircleCheck,
  File,
  GitCompareArrows,
  ListChecks,
  PenLine,
  Plus,
  ScanLine,
  Search,
  TriangleAlert,
  Upload,
  Users,
  type LucideIcon,
} from 'lucide-react';
import { listRecordModelNames } from '../lib/benchmark/store';
import { useAppStore } from '../lib/state/store';
import { useBenchmarkStore } from '../lib/state/benchmarkStore';
import { loadMonitoring } from '../lib/state/profile-data';
import { usePendingAlarmSummaries } from '../lib/monitor/usePendingAlarms';
import { requestAlertsFocus } from '../lib/monitor/focus-firing';
import { profileModelHashes } from '../lib/state/model-cache-index';
import {
  HOME_LINKS,
  HOME_TASKS,
  commandById,
  commandPath,
  recentEntries,
  type Command,
  type RecentEntry,
} from '../lib/ui/commands';
import {
  GETTING_STARTED_EVENT,
  checklistSignals,
  checklistView,
  readChecklist,
  stepActions,
  stepCommand,
  stepsToRecord,
  updateChecklist,
  withHidden,
  withStepDone,
  type ChecklistSignals,
  type ChecklistState,
  type StepId,
} from '../lib/ui/getting-started';
import { SHIPPED_EXAMPLE } from '../lib/fs/shipped-example';
import { BUNDLED_SLIDE_SHORT_CREDIT } from '../lib/fs/bundled-examples';
import { PRIVACY_NOTE } from '../lib/ui/privacy';
import { formatLocalMinute } from '../lib/ui/format';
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
  'task:readers': Users,
  'task:agent-workups': ListChecks,
  'task:try-foundation': Boxes,
  'task:search-idc': Search,
  'task:add-model': Plus,
};

const MAX_RECENT = 3;

/**
 * One task: a row of the task list, the whole row is the button; its name is
 * the title alone. A line icon in the text colour, no tile behind it.
 */
function TaskCard({ command, onRun }: { command: Command; onRun(c: Command): void }) {
  const id = useId();
  const Icon = TASK_ICONS[command.id] ?? ArrowRight;
  return (
    <li>
      <button
        type="button"
        onClick={() => onRun(command)}
        aria-labelledby={`${id}-t`}
        aria-describedby={`${id}-d ${id}-w`}
        className="group flex w-full items-start gap-3 px-4 py-3 text-left transition-colors hover:bg-hover focus-visible:-outline-offset-2 motion-reduce:transition-none"
      >
        <Icon aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 stroke-[1.5] text-muted group-hover:text-fg" />
        <span className="min-w-0 flex-1">
          <span id={`${id}-t`} className="block text-title font-medium text-fg">
            {command.title}
          </span>
          <span id={`${id}-d`} className="block text-body text-muted">
            {command.description}
          </span>
        </span>
        {/* Where it leads: shown on hover or keyboard focus, always in the accessible description. */}
        <span
          id={`${id}-w`}
          data-testid="task-path"
          className="mt-0.5 hidden shrink-0 text-body-sm text-subtle opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100 motion-reduce:transition-none sm:block"
        >
          Opens {commandPath(command)}
        </span>
      </button>
    </li>
  );
}

const RECENT_ICONS: Record<string, LucideIcon> = { image: ScanLine, model: Boxes, 'sam-model': Boxes, mask: PenLine };

/**
 * One recent file: its name, when it was opened (relative, with the full
 * local time in the tooltip and for screen readers), and what the row does.
 */
function RecentRow({ entry, onRun }: { entry: RecentEntry; onRun(c: Command): void }) {
  const id = useId();
  const Icon = RECENT_ICONS[entry.file.kind] ?? File;
  return (
    <li>
      <button
        type="button"
        onClick={() => onRun(entry.command)}
        aria-labelledby={`${id}-n`}
        aria-describedby={`${id}-m ${id}-a`}
        data-recent-kind={entry.file.kind}
        className="flex w-full items-center gap-3 px-4 py-2.5 text-left transition-colors hover:bg-hover focus-visible:-outline-offset-2 motion-reduce:transition-none"
      >
        <Icon aria-hidden="true" className="h-4 w-4 shrink-0 stroke-[1.5] text-muted" />
        <span className="min-w-0 flex-1">
          <span id={`${id}-n`} className="block truncate text-body text-fg">
            {entry.file.name}
          </span>
          <span id={`${id}-m`} className="block truncate text-body-sm text-muted">
            {entry.kindLabel} ·{' '}
            <time dateTime={entry.iso} title={entry.full}>
              <span aria-hidden="true">{entry.relative}</span>
              <span className="sr-only">opened {entry.full}</span>
            </time>
          </span>
        </span>
        <span id={`${id}-a`} className="shrink-0 text-right">
          <span className="block text-body-sm text-accent">{entry.label}</span>
          <span className="block text-caption text-subtle">{entry.command.where}</span>
        </span>
      </button>
    </li>
  );
}

/**
 * Reads what the profile has stored that the checklist needs. Of the results
 * file only the model names, up to the two that "compare" needs, and none
 * once that step is done (#160): Home never parses the whole history.
 */
function useProfileFacts(profileId: string | null, needModels: boolean) {
  const [facts, setFacts] = useState<{
    profileId: string | null;
    records: Array<{ model: { name: string } }>;
    monitoring: number;
  }>({ profileId: null, records: [], monitoring: 0 });
  useEffect(() => {
    let cancelled = false;
    if (!profileId) return;
    // All local: the profile's results file and its saved monitoring
    // records. A read that fails counts as nothing stored.
    void Promise.all([
      needModels ? listRecordModelNames(profileId, 2).catch(() => []) : Promise.resolve([]),
      loadMonitoring(profileId)
        .then((m) => m?.records.length ?? 0)
        .catch(() => 0),
    ]).then(([names, monitoring]) => {
      if (!cancelled) setFacts({ profileId, records: names.map((name) => ({ model: { name } })), monitoring });
    });
    return () => {
      cancelled = true;
    };
  }, [profileId, needModels]);
  return facts.profileId === profileId ? facts : null;
}

/**
 * The less common tasks, behind one "More tasks" switch so Home opens with
 * the four cards only. Each link says what it does to screen readers too, not
 * only in its hover title; the description sits outside the button so it is
 * not read as part of the name.
 */
function MoreTasks({ onRun }: { onRun(c: Command): void }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className="mt-4 text-body-sm">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((o) => !o)}
        className="inline-flex min-h-6 items-center gap-1 rounded-sm text-accent underline-offset-2 hover:underline"
      >
        <ChevronRight
          aria-hidden="true"
          className={cn('h-3.5 w-3.5 stroke-[1.5] transition-transform motion-reduce:transition-none', open && 'rotate-90')}
        />
        More tasks
      </button>
      <ul id={id} hidden={!open} aria-label="More tasks" className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
        {HOME_LINKS.map((c) => {
          const Icon = LINK_ICONS[c.id] ?? ArrowRight;
          const descId = `home-link-${c.id.replace(/[^a-z0-9]+/gi, '-')}`;
          return (
            <li key={c.id} className="inline-flex">
              <button
                type="button"
                onClick={() => onRun(c)}
                title={c.description}
                aria-describedby={descId}
                className="inline-flex items-center gap-1.5 rounded-sm text-accent underline-offset-2 hover:underline"
              >
                <Icon aria-hidden="true" className="h-3.5 w-3.5 stroke-[1.5]" />
                {c.title}
              </button>
              <span id={descId} className="sr-only">
                {c.description}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

const NO_CHECKLIST: ChecklistState = { done: [], hidden: false };

/**
 * The profile's checklist, re-read when something outside Home changes it.
 * Held with the profile it was read for, so a switch never shows (or
 * extends) the previous profile's list, not even for one render.
 */
function useChecklist(profileId: string | null) {
  const read = useCallback(() => (profileId ? readChecklist(profileId) : NO_CHECKLIST), [profileId]);
  const [held, setHeld] = useState(() => ({ profileId, state: read() }));
  useEffect(() => {
    const sync = () => setHeld({ profileId, state: read() });
    sync();
    window.addEventListener(GETTING_STARTED_EVENT, sync);
    return () => window.removeEventListener(GETTING_STARTED_EVENT, sync);
  }, [profileId, read]);
  const update = useCallback(
    (change: (s: ChecklistState) => ChecklistState) => {
      if (profileId) setHeld({ profileId, state: updateChecklist(profileId, change) });
    },
    [profileId]
  );
  const state = held.profileId === profileId ? held.state : read();
  return [state, update] as const;
}

function GettingStarted({
  state,
  signals,
  onStart,
  onRun,
  onHide,
}: {
  state: ChecklistState;
  signals: ChecklistSignals;
  onStart(id: StepId): void;
  onRun(c: Command): void;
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
          const actions = next ? stepActions(step.id) : [];
          return (
            // In a narrow window the card sits above the tasks and shows only the step to do next.
            <li key={step.id} className={cn('gap-2', next ? 'flex' : 'hidden lg:flex')}>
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
                {step.done && step.id === 'open-example' && (
                  // The step is done once either example opened; the other one stays one click away (#270).
                  <div>
                    <button
                      type="button"
                      data-testid="home-example-slide-again"
                      onClick={() => onRun(commandById('task:open-example-slide')!)}
                      title={commandById('task:open-example-slide')!.description}
                      className="inline-flex min-h-6 items-center rounded-sm text-body-sm text-accent underline-offset-2 hover:underline"
                    >
                      Open the tissue slide example
                    </button>
                  </div>
                )}
                {next && (
                  <>
                    {actions.length > 0 ? (
                      <>
                        <div className="mt-2 flex flex-wrap gap-2">
                          {actions.map((a, i) => (
                            <Button
                              key={a.testId}
                              variant={i === 0 ? 'primary' : 'secondary'}
                              size="sm"
                              data-testid={a.testId}
                              onClick={() => onRun(a.command)}
                              title={a.command.description}
                              aria-describedby={`home-step-${step.id} ${a.testId}-what home-step-${step.id}-hint`}
                            >
                              {a.label}
                            </Button>
                          ))}
                        </div>
                        {/* What each button opens, for screen readers too (the hover title alone is not enough). */}
                        {actions.map((a) => (
                          <span key={a.testId} id={`${a.testId}-what`} className="sr-only">
                            {a.command.description}
                          </span>
                        ))}
                        <p id={`home-step-${step.id}-hint`} className="mt-2 text-body-sm text-muted">
                          {step.hint}
                        </p>
                        {step.id === 'open-example' && (
                          // Both are CC BY images: each one's credit is shown where it is offered.
                          <>
                            <p data-testid="home-example-credit" className="mt-1 text-caption text-subtle">
                              {SHIPPED_EXAMPLE.summary}
                            </p>
                            <p data-testid="home-example-slide-credit" className="mt-1 text-caption text-subtle">
                              {BUNDLED_SLIDE_SHORT_CREDIT}
                            </p>
                          </>
                        )}
                      </>
                    ) : (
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
                      </>
                    )}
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
          className="inline-flex min-h-6 items-center rounded-sm text-body-sm text-accent underline-offset-2 hover:underline"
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
  const recentFiles = useAppStore((s) => s.recentFiles);
  const recentFor = useAppStore((s) => s.recentFilesProfile);
  const modelStorageChosen = useAppStore((s) => s.prefs.modelStorageChosen || Boolean(s.prefs.modelDownloadDirName));
  const [checklist, updateList] = useChecklist(profileId);
  const facts = useProfileFacts(profileId, !checklist.done.includes('compare'));
  const [justHidden, setJustHidden] = useState(false);
  const mainRef = useRef<HTMLElement>(null);

  // Everything the checklist reads must belong to one profile: the facts
  // read for it, and the recent files shown for it. Until both are the active
  // profile's (just after a switch), it reads nothing.
  const readFor = facts && recentFor === facts.profileId ? facts.profileId : null;
  const signals = useMemo<ChecklistSignals>(
    () =>
      facts && readFor
        ? checklistSignals({
            recentFiles,
            records: facts.records,
            monitoringRecords: facts.monitoring,
            modelStorageChosen,
          })
        : {},
    [facts, readFor, recentFiles, modelStorageChosen]
  );

  // A step the app saw done stays done (a model result, for one, is gone after a reload).
  useEffect(() => {
    const fresh = stepsToRecord(profileId, readFor, signals, checklist.done);
    if (fresh.length) updateList((s) => fresh.reduce(withStepDone, s));
  }, [profileId, readFor, signals, checklist.done, updateList]);

  const startStep = (id: StepId) => onRun(stepCommand(id));
  const hide = () => {
    updateList((s) => withHidden(s, true));
    setJustHidden(true);
    mainRef.current?.focus({ preventScroll: true });
  };

  const recents = useMemo(
    () =>
      profileId && recentFor === profileId
        ? recentEntries(recentFiles, { cachedModels: profileModelHashes(profileId) }).slice(0, MAX_RECENT)
        : [],
    [profileId, recentFor, recentFiles]
  );
  // The same read as the rail's warning dot on Monitor, one row per rule.
  const alarms = usePendingAlarmSummaries(profileId);
  const alerts = commandById('goto:monitor/alerts')!;

  return (
    <main
      ref={mainRef}
      data-view="home"
      tabIndex={-1}
      aria-label="Home"
      className="min-h-0 min-w-0 flex-1 overflow-y-auto outline-none"
    >
      <div className="grid max-w-page gap-x-10 gap-y-6 px-6 py-6 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="min-w-0">
          <section aria-labelledby="home-title">
            <h1 id="home-title" className="text-display font-semibold text-fg">
              What do you want to do?
            </h1>
            <ul aria-label="Tasks" className="mt-4 divide-y divide-line overflow-hidden rounded-md border border-line bg-panel">
              {HOME_TASKS.map((c) => (
                <TaskCard key={c.id} command={c} onRun={onRun} />
              ))}
            </ul>
            <MoreTasks onRun={onRun} />
            <p className="mt-3 text-body-sm text-muted">
              New to comparing models?{' '}
              <button
                type="button"
                data-testid="home-example-compare"
                className="inline-flex min-h-6 items-center rounded-sm align-middle text-accent underline-offset-2 hover:underline"
                aria-describedby="home-example-compare-what"
                onClick={() => onRun(commandById('task:compare-examples')!)}
              >
                Try the example comparison
              </button>
              <span id="home-example-compare-what" className="sr-only">
                {commandById('task:compare-examples')!.description}
              </span>
            </p>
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
                {recents.map((e) => (
                  <RecentRow key={e.command.id} entry={e} onRun={onRun} />
                ))}
              </ul>
            )}
          </section>
        </div>

        {/* Narrow windows: one column, with "Get started" first so the way to an example is not below the fold. */}
        <div className="contents min-w-0 lg:block lg:space-y-3">
          {!checklist.hidden && (
            <div className="order-first min-w-0 lg:order-none">
              <GettingStarted state={checklist} signals={signals} onStart={startStep} onRun={onRun} onHide={hide} />
            </div>
          )}
          <p role="status" className={cn('order-first text-body-sm text-muted lg:order-none', !justHidden && 'sr-only')}>
            {checklist.hidden && justHidden
              ? 'Checklist hidden. Search for “Show getting started” to bring it back.'
              : ''}
          </p>
          {alarms && alarms.total > 0 && (
            <section
              aria-labelledby="home-alert"
              className="rounded-md border border-warning/50 bg-panel p-4"
            >
              <h2 id="home-alert" className="flex items-center gap-2 text-title font-semibold text-fg">
                <TriangleAlert aria-hidden="true" className="h-4 w-4 shrink-0 stroke-[1.5] text-warning" />
                {alarms.total === 1 ? '1 alert needs a decision' : `${alarms.total} alerts need a decision`}
              </h2>
              <ul className="mt-2 divide-y divide-line">
                {alarms.rows.map((r) => (
                  <li key={r.key} data-count={r.count} className="flex items-center gap-2 py-2">
                    <div className="min-w-0 flex-1">
                      <div className="text-body-sm text-fg">
                        <span data-testid="home-alert-rule" className="font-medium">
                          {r.rule}
                        </span>
                        {r.count > 1 && <span className="text-muted"> · {r.count} alerts</span>}
                      </div>
                      <div className="break-words text-caption text-muted">
                        {r.model} · waiting since {formatLocalMinute(r.since)}
                      </div>
                    </div>
                    <Button
                      size="xs"
                      variant="outline"
                      aria-label={`Decide: ${r.rule}`}
                      onClick={() => {
                        // Alerts opens this rule's waiting alerts with the decision in focus.
                        requestAlertsFocus({ kind: 'firing', key: r.key });
                        onRun(alerts);
                      }}
                    >
                      Decide
                    </Button>
                  </li>
                ))}
              </ul>
              {alarms.more > 0 && (
                <p data-testid="home-alert-more" className="text-caption text-muted">
                  and {alarms.more} more
                </p>
              )}
              <button
                type="button"
                onClick={() => onRun(alerts)}
                className="mt-2 rounded-sm text-body-sm text-accent underline-offset-2 hover:underline"
              >
                Review in Monitor › Alerts
              </button>
            </section>
          )}
          <p className="text-body-sm text-muted lg:px-1">{PRIVACY_NOTE}</p>
        </div>
      </div>
    </main>
  );
}
