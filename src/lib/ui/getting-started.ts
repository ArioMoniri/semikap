/**
 * Home's "Get started" checklist (UX spec §4): five steps that use the
 * bundled examples, a progress count, and a hide switch.
 *
 * A step is done when the app already records that it happened (a study in
 * the profile's recent files, two models' scores in its benchmark records,
 * saved monitoring records, a chosen model folder), or when the user did it
 * through the step's Start button where nothing else records it. What is
 * kept here is small: the steps seen done and whether the list is hidden, in
 * the profile's own localStorage namespace (`profileScope`), so deleting a
 * profile removes it (lib/state/profile-delete.ts) and profiles never share
 * a list.
 *
 * Pure apart from storage, which is injectable (tests/getting-started.test.ts).
 */

import { stopRulesFromLog } from '../monitor/stop-rules';
import type { AuditRecord } from '../monitor/audit-log';
import { profileScope, type KVStore } from '../workspace/profiles';
import { commandById, type Command } from './commands';

export const GETTING_STARTED_STEPS = [
  {
    id: 'open-example',
    title: 'Open an example study',
    hint: 'Opens Radiology. Use the example scan, or a scan from this computer.',
    command: 'task:open-example',
  },
  {
    id: 'run-model',
    title: 'Run a model on it',
    hint: 'Load a model and run it on the open study. It runs on this computer.',
    command: 'task:run-model',
  },
  {
    id: 'compare',
    title: 'Compare two models',
    hint: 'Uses the two example models: choose “Try with example data” on the next page.',
    command: 'task:compare-models',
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
    hint: 'Keep browser storage, or pick a folder on this computer.',
    command: 'setting:model-download-folder',
    /** Keeping the default is a choice too, so opening the setting completes it. */
    doneOnStart: true,
  },
] as const satisfies ReadonlyArray<{
  id: string;
  title: string;
  hint: string;
  command: string;
  doneOnStart?: boolean;
}>;

export type StepId = (typeof GETTING_STARTED_STEPS)[number]['id'];
export type Step = (typeof GETTING_STARTED_STEPS)[number];

const STEP_IDS: readonly string[] = GETTING_STARTED_STEPS.map((s) => s.id);
const isStepId = (v: unknown): v is StepId => typeof v === 'string' && STEP_IDS.includes(v);

/** The registry command a step's Start button runs. */
export function stepCommand(id: StepId): Command {
  const step = GETTING_STARTED_STEPS.find((s) => s.id === id)!;
  return commandById(step.command)!;
}

export function startCompletes(id: StepId): boolean {
  const step = GETTING_STARTED_STEPS.find((s) => s.id === id)!;
  return 'doneOnStart' in step && step.doneOnStart;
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

/** What the app already records, as the checklist reads it. */
export interface ChecklistInputs {
  /** The profile's recent files (images, masks, models). */
  recentFiles: ReadonlyArray<{ kind: string }>;
  /** A study is open in the viewer now. */
  studyOpen: boolean;
  /** A model run finished in this session. */
  resultReady: boolean;
  /** The profile's benchmark records (scored runs and imported results). */
  records: ReadonlyArray<{ model: { name: string } }>;
  /** Saved monitoring records. */
  monitoringRecords: number;
  /** A model download folder was picked in Settings. */
  modelFolderChosen: boolean;
}

export function checklistSignals(i: ChecklistInputs): Record<StepId, boolean> {
  return {
    'open-example': i.studyOpen || i.recentFiles.some((f) => f.kind === 'image'),
    'run-model': i.resultReady,
    compare: new Set(i.records.map((r) => r.model.name)).size >= 2,
    monitor: i.monitoringRecords > 0,
    'model-folder': i.modelFolderChosen,
  };
}

/** Alarms in the monitoring audit log still waiting for someone's decision. */
export function pendingStopRules(log: readonly AuditRecord[]): number {
  return stopRulesFromLog(log).filter((e) => e.status === 'pending').length;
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
