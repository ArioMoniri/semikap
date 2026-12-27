/**
 * Home's "Get started" checklist (UX spec §4): five steps that use the
 * examples that come with the app, a progress count, and a hide switch. The
 * first step opens an example with one click (a CT scan or a tissue slide).
 *
 * A step is done when the app records that it happened: a study or the
 * example slide opened or a model run finished (the viewers save those as
 * they happen: AppShell for radiology, PathologyShell for the example slide
 * and a run on it), a radiology image in the profile's recent files, two
 * models' scores in its benchmark records, saved monitoring records, a saved
 * model storage choice. Opening a step's page is not enough. What is kept
 * here is small: the steps seen done
 * and whether the list is hidden, in the profile's own localStorage namespace
 * (`profileScope`), so deleting a profile removes it
 * (lib/state/profile-delete.ts) and profiles never share a list. A step is
 * saved only from facts read for the active profile (`stepsToRecord`).
 *
 * Pure apart from storage, which is injectable (tests/getting-started.test.ts).
 */

import { firingRuleName, ruleIdOf } from '../monitor/alert-rules';
import { stopRulesFromLog } from '../monitor/stop-rules';
import { recentWorkspace, type RecentFile } from '../state/recent-files';
import type { AuditRecord } from '../monitor/audit-log';
import { profileScope, type KVStore } from '../workspace/profiles';
import { commandById, type Command } from './commands';
import { pushTo } from '../collections/group';
import { nextTask } from '../ohif/next-task';

export const GETTING_STARTED_STEPS = [
  {
    id: 'open-example',
    title: 'Open an example',
    hint: 'Both come with the app. Nothing is downloaded.',
    command: 'task:open-example',
    // One click each: the viewer opens with the example drawn, then shows the next step.
    actions: [
      { label: 'CT scan', command: 'task:open-example', testId: 'home-example-ct' },
      { label: 'Tissue slide', command: 'task:open-example-slide', testId: 'home-example-slide' },
    ],
  },
  {
    id: 'run-model',
    title: 'Run a model on it',
    hint: 'Choose “Run the example model”. In a browser, needs one online visit to download the model runtime (27 MB).',
    command: 'task:run-model',
  },
  {
    id: 'compare',
    title: 'Compare two models',
    hint: 'Two example models scored on 24 cases, both chosen. Choose Run comparison for the verdict.',
    command: 'task:compare-examples',
  },
  {
    id: 'monitor',
    title: 'Set up monitoring with the sample records',
    hint: 'Choose “Use the sample records”: 200 made-up exams that come with the app.',
    command: 'task:check-over-time',
  },
  {
    id: 'model-folder',
    title: 'Choose where models are saved',
    hint: 'Choose “Keep browser storage”, or pick a folder on this computer.',
    command: 'setting:model-download-folder',
  },
] as const satisfies ReadonlyArray<{
  id: string;
  title: string;
  hint: string;
  command: string;
  /** Buttons shown in place of the one "Start" (the first is the primary one; it runs `command`). */
  actions?: ReadonlyArray<{ label: string; command: string; testId: string }>;
}>;

export type StepId = (typeof GETTING_STARTED_STEPS)[number]['id'];
export type Step = (typeof GETTING_STARTED_STEPS)[number];

const STEP_IDS: readonly string[] = GETTING_STARTED_STEPS.map((s) => s.id);
const isStepId = (v: unknown): v is StepId => typeof v === 'string' && STEP_IDS.includes(v);

/** The buttons of a step that offers more than "Start"; none for the others. */
export function stepActions(id: StepId): ReadonlyArray<{ label: string; command: Command; testId: string }> {
  const step: Step = GETTING_STARTED_STEPS.find((s) => s.id === id)!;
  if (!('actions' in step)) return [];
  return step.actions.map((a) => ({ label: a.label, command: commandById(a.command)!, testId: a.testId }));
}

/** The registry command a step's Start button runs. */
export function stepCommand(id: StepId): Command {
  const step = GETTING_STARTED_STEPS.find((s) => s.id === id)!;
  return commandById(step.command)!;
}

export interface ChecklistState {
  /** Steps seen done, in the order they were done. */
  done: StepId[];
  hidden: boolean;
}

/** Done right now, from what the app records (not stored here). */
export type ChecklistSignals = Partial<Record<StepId, boolean>>;

const EMPTY: ChecklistState = { done: [], hidden: false };

export function withStepDone(s: ChecklistState, id: StepId): ChecklistState {
  return s.done.includes(id) ? s : { ...s, done: [...s.done, id] };
}

export function withHidden(s: ChecklistState, hidden: boolean): ChecklistState {
  return s.hidden === hidden ? s : { ...s, hidden };
}

export interface ChecklistView {
  steps: Array<Step & { done: boolean }>;
  doneCount: number;
  total: number;
  /** The first step not done yet (it gets the Start button), or null when all are. */
  next: StepId | null;
}

export function checklistView(s: ChecklistState, signals: ChecklistSignals): ChecklistView {
  const steps = GETTING_STARTED_STEPS.map((step) => ({
    ...step,
    done: s.done.includes(step.id) || signals[step.id] === true,
  }));
  return {
    steps,
    doneCount: steps.filter((x) => x.done).length,
    total: steps.length,
    next: steps.find((x) => !x.done)?.id ?? null,
  };
}

/** What the app already records, as the checklist reads it, all for one profile. */
export interface ChecklistInputs {
  /** The profile's recent files (images, masks, models). */
  recentFiles: ReadonlyArray<Pick<RecentFile, 'id' | 'kind' | 'workspace'>>;
  /** The profile's benchmark records (scored runs and imported results). */
  records: ReadonlyArray<{ model: { name: string } }>;
  /** The profile's saved monitoring records. */
  monitoringRecords: number;
  /**
   * Where models are saved was chosen in Settings (a folder, or "Keep browser
   * storage"). This one is a device preference, not the profile's: models
   * are downloaded once per computer and shared by hash between profiles
   * (lib/fs/opfs.ts), so the folder is the same for everyone who uses it.
   */
  modelStorageChosen: boolean;
}

export function checklistSignals(i: ChecklistInputs): ChecklistSignals {
  return {
    // A radiology image (the example scan or one from this computer). The
    // example tissue slide is not read from here: the pathology viewer saves
    // the step itself when the example opens, and the next one when a model
    // has run on it (PathologyShell's markStep), the way AppShell does for a
    // study. A slide of one's own is not the example, so it does not count.
    'open-example': i.recentFiles.some((f) => f.kind === 'image' && recentWorkspace(f) === 'radiology'),
    compare: new Set(i.records.map((r) => r.model.name)).size >= 2,
    monitor: i.monitoringRecords > 0,
    'model-folder': i.modelStorageChosen,
  };
}

/**
 * Steps to save as done for `profileId`, from signals read for `readFor`.
 * Nothing unless the two are the same profile: right after a switch the
 * screen can still hold the previous profile's data for a render, and a step
 * saved from it would stay done for the new profile for good.
 */
export function stepsToRecord(
  profileId: string | null,
  readFor: string | null,
  signals: ChecklistSignals,
  done: readonly StepId[]
): StepId[] {
  if (!profileId || readFor !== profileId) return [];
  return GETTING_STARTED_STEPS.map((s) => s.id).filter((id) => signals[id] === true && !done.includes(id));
}

/** Alarms in the monitoring audit log still waiting for someone's decision. */
export function pendingStopRules(log: readonly AuditRecord[]): number {
  return stopRulesFromLog(log).filter((e) => e.status === 'pending').length;
}

/** One row of Home's alert card: a rule with alerts waiting, for one decision. */
export interface PendingAlarmSummary {
  /** Key of the newest waiting firing: Decide hands it to Monitor › Alerts. */
  key: string;
  /** The rule, as Alerts names it. */
  rule: string;
  /** The model versions of its waiting firings, or "Any model" when they name none. */
  model: string;
  /** When the first of its waiting firings was raised. */
  since: string;
  /** How many of its firings wait. */
  count: number;
}

/**
 * The alerts waiting for a decision, one row per rule, the rule with the
 * newest waiting firing first; at most `max` rows, and how many waiting
 * alerts the rows leave out.
 */
export function pendingAlarmSummaries(
  log: readonly AuditRecord[],
  max = 3
): { rows: PendingAlarmSummary[]; more: number; total: number } {
  const pending = stopRulesFromLog(log).filter((e) => e.status === 'pending');
  const groups = new Map<string, typeof pending>();
  for (const e of [...pending].sort((a, b) => b.seq - a.seq)) {
    const id = ruleIdOf(e);
    pushTo(groups, id, e);
  }
  const all = [...groups.values()].map((es): PendingAlarmSummary => {
    const models = [...new Set(es.flatMap((e) => (e.trigger.models ?? []).map((m) => `${m.model} ${m.swVersion}`)))];
    return {
      key: es[0]!.key,
      rule: firingRuleName(es[0]!),
      model: models.length ? models.join(', ') : 'Any model',
      since: es[es.length - 1]!.raisedAt,
      count: es.length,
    };
  });
  const rows = all.slice(0, max);
  return { rows, more: pending.length - rows.reduce((n, r) => n + r.count, 0), total: pending.length };
}

// --- Storage -----------------------------------------------------------------

const BASE_KEY = 'tamias.gettingStarted.v1';

/** The profile's checklist key, inside its namespace (swept by profile delete). */
export const checklistKey = (profileId: string) => profileScope(profileId).key(BASE_KEY);

export function parseChecklist(raw: string | null): ChecklistState {
  if (!raw) return EMPTY;
  try {
    const v = JSON.parse(raw) as unknown;
    if (!v || typeof v !== 'object' || Array.isArray(v)) return EMPTY;
    const r = v as { done?: unknown; hidden?: unknown };
    const done = Array.isArray(r.done) ? [...new Set(r.done.filter(isStepId))] : [];
    return { done, hidden: r.hidden === true };
  } catch {
    return EMPTY;
  }
}

function defaultStore(): KVStore | null {
  try {
    if (typeof localStorage !== 'undefined') return localStorage;
  } catch {
    /* access can throw in sandboxed contexts */
  }
  return null;
}

export function readChecklist(profileId: string, store: KVStore | null = defaultStore()): ChecklistState {
  try {
    return parseChecklist(store?.getItem(checklistKey(profileId)) ?? null);
  } catch {
    return EMPTY;
  }
}

export function writeChecklist(
  profileId: string,
  s: ChecklistState,
  store: KVStore | null = defaultStore()
): void {
  try {
    if (s.done.length === 0 && !s.hidden) store?.removeItem(checklistKey(profileId));
    else store?.setItem(checklistKey(profileId), JSON.stringify(s));
  } catch {
    /* storage full or blocked: the list still works for this session */
  }
}

/** Dispatched on window when a profile's checklist changes outside Home. */
export const GETTING_STARTED_EVENT = 'tamias:getting-started';

/** Change a profile's checklist and tell Home (if it is shown) to read it again. */
export function updateChecklist(
  profileId: string,
  change: (s: ChecklistState) => ChecklistState,
  store: KVStore | null = defaultStore()
): ChecklistState {
  const before = readChecklist(profileId, store);
  const after = change(before);
  if (after !== before) {
    writeChecklist(profileId, after, store);
    if (typeof window !== 'undefined') window.dispatchEvent(new Event(GETTING_STARTED_EVENT));
  }
  return after;
}

/**
 * Mark a step done in a later task (opening a study does not write it in the
 * task that shows the study, #240), for `profileId`: the profile it was done
 * in, read when it was done, not when it is written; a profile switch can
 * come in between.
 */
export async function markStepDoneLater(profileId: string | null, id: StepId, store: KVStore | null = defaultStore()): Promise<void> {
  await nextTask();
  if (profileId) updateChecklist(profileId, (s) => withStepDone(s, id), store);
}
