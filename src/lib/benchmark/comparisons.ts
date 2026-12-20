/**
 * Saved comparisons (UX spec §3.3): what was compared, on which cases, with
 * which models, and a link to the results the app already keeps. A
 * comparison stores no scores of its own. Its `results` point at the
 * profile's benchmark records (lib/benchmark/store.ts) or, for agent
 * work-ups, at its saved trace files (lib/state/profile-data.ts), so the
 * statistics are always computed by the existing code from the same data.
 *
 * Kept per profile in the profile data store (IndexedDB) under the profile's
 * namespace (`profileScope`), so deleting a profile removes them
 * (lib/state/profile-delete.ts → clearProfileData). Names, model names and
 * counts only: no file contents, no patient data. Nothing leaves the device.
 *
 * The store is injectable (`memoryKV` in tests/comparisons.test.ts).
 */

import { profileScope } from '../workspace/profiles';
import { profileDataKV, updateKey, type AsyncKV } from '../state/profile-data';
import { isComparisonId, newComparisonId } from '../ui/evaluate-route';
import { isFreezeEvent, isFrozenState, type FreezeEvent, type FrozenState } from './freeze';

/** What a comparison compares (spec §3.3 step 1). */
export const COMPARISON_TYPES = [
  'segmentation',
  'classification',
  'detection',
  'agent-workups',
  'foundation',
  'readers',
] as const;
export type ComparisonType = (typeof COMPARISON_TYPES)[number];

export const COMPARISON_TYPE_LABELS: Record<ComparisonType, string> = {
  segmentation: 'Segmentation',
  classification: 'Classification',
  detection: 'Detection',
  'agent-workups': 'Agent work-ups',
  foundation: 'Foundation encoders',
  readers: 'Readers vs AI',
};

/**
 * Where the cases' results come from: models run here on images, a results
 * file, or the case list of a Library dataset (scored with stored results).
 */
export type CaseSource = 'images' | 'import' | 'dataset';

export const CASE_SOURCES: readonly CaseSource[] = ['images', 'import', 'dataset'];

/**
 * The Library dataset a comparison's cases came from, as it was then: its id,
 * the version used (the SHA-256 of its case list, lib/datasets/store.ts) and
 * that version's case list fingerprint. A saved version never changes, so a
 * later read of the folder adds a version and this comparison keeps its own.
 */
export interface DatasetRef {
  id: string;
  /** The name when the comparison was saved (the dataset may be renamed or deleted since). */
  name: string;
  version: string;
  fingerprint: string;
}

export interface ComparisonModel {
  /** The id the results use: `name@version` for benchmark records, the trace's model id for work-ups. */
  id: string;
  /** Name as shown. */
  name: string;
}

/** The results a comparison reads. */
export type ComparisonResults =
  | { store: 'benchmark-records'; recordIds: string[] }
  | { store: 'traces'; traceFiles: string[] }
  /** Readers vs AI: an imported table of case-level reads (lib/benchmark/reads.ts). */
  | { store: 'reads'; readsId: string };

export interface Comparison {
  schema: 'tamias.comparison.v1';
  id: string;
  name: string;
  type: ComparisonType;
  source: CaseSource;
  /** Two or more. */
  models: ComparisonModel[];
  /** Cases the models were compared on. */
  cases: number;
  /** The results file, the batch, the trace files or the Library dataset the cases came from (a name only). */
  dataset: string;
  /** The Library dataset and version, for a comparison made from one (`source: 'dataset'`). */
  datasetRef?: DatasetRef;
  results: ComparisonResults;
  createdAt: string;
  updatedAt: string;
  /**
   * Set while the comparison is frozen (lib/benchmark/freeze.ts): its exact
   * inputs, their SHA-256 and the settings behind the verdict. Its models,
   * cases and settings are then read-only, and it can make a reproducibility
   * bundle.
   */
  frozen?: FrozenState;
  /** Every freeze and unfreeze, oldest first. */
  history?: FreezeEvent[];
  /**
   * Set on the example comparison made from the chest CT that comes with the
   * app (lib/benchmark/image-example.ts): its reference was made by the app,
   * not drawn by a person, and its result pages say so.
   */
  example?: 'chest-ct';
}

export type NewComparison = Omit<Comparison, 'schema' | 'id' | 'createdAt' | 'updatedAt' | 'frozen' | 'history'>;

/** Longest name kept. */
export const MAX_NAME = 80;

/** A name as stored: one line, trimmed, at most {@link MAX_NAME} characters. */
export function cleanName(name: string): string {
  return name.replace(/\s+/g, ' ').trim().slice(0, MAX_NAME).trim();
}

const BASE_KEY = 'tamias.data.comparisons.v1';
const keyFor = (profileId: string) => profileScope(profileId).key(BASE_KEY);
const kv = (store?: AsyncKV) => store ?? profileDataKV();

function isModel(v: unknown): v is ComparisonModel {
  const m = v as Partial<ComparisonModel> | null;
  return !!m && typeof m.id === 'string' && typeof m.name === 'string';
}

function isResults(v: unknown): v is ComparisonResults {
  const r = v as { store?: unknown; recordIds?: unknown; traceFiles?: unknown; readsId?: unknown } | null;
  if (!r) return false;
  const strings = (a: unknown) => Array.isArray(a) && a.every((x) => typeof x === 'string');
  return (
    (r.store === 'benchmark-records' && strings(r.recordIds)) ||
    (r.store === 'traces' && strings(r.traceFiles)) ||
    (r.store === 'reads' && typeof r.readsId === 'string' && r.readsId.length > 0)
  );
}

function isDatasetRef(v: unknown): v is DatasetRef {
  const r = v as Partial<DatasetRef> | null;
  return (
    !!r &&
    typeof r.id === 'string' &&
    typeof r.name === 'string' &&
    typeof r.version === 'string' &&
    r.version.length > 0 &&
    typeof r.fingerprint === 'string'
  );
}

/** A stored value that is a well-formed comparison (anything else is skipped on read). */
export function isComparison(v: unknown): v is Comparison {
  const c = v as Partial<Comparison> | null;
  return (
    !!c &&
    c.schema === 'tamias.comparison.v1' &&
    isComparisonId(c.id) &&
    typeof c.name === 'string' &&
    c.name.length > 0 &&
    (COMPARISON_TYPES as readonly string[]).includes(c.type as string) &&
    CASE_SOURCES.includes(c.source as CaseSource) &&
    // Made from a dataset: it names the dataset and version. Older comparisons have none.
    (c.source === 'dataset' ? isDatasetRef(c.datasetRef) : c.datasetRef === undefined || isDatasetRef(c.datasetRef)) &&
    Array.isArray(c.models) &&
    c.models.length >= 2 &&
    c.models.every(isModel) &&
    typeof c.cases === 'number' &&
    typeof c.dataset === 'string' &&
    isResults(c.results) &&
    typeof c.createdAt === 'string' &&
    typeof c.updatedAt === 'string' &&
    (c.frozen === undefined || isFrozenState(c.frozen)) &&
    (c.history === undefined || (Array.isArray(c.history) && c.history.every(isFreezeEvent))) &&
    (c.example === undefined || c.example === 'chest-ct')
  );
}

/** Newest first (by last change). */
function newestFirst(list: Comparison[]): Comparison[] {
  return [...list].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

const readList = (v: unknown): Comparison[] => (Array.isArray(v) ? newestFirst(v.filter(isComparison)) : []);

/**
 * Change the profile's list in one read-and-write (one IndexedDB
 * transaction), so a save and a delete at once cannot lose either.
 */
async function change(profileId: string, store: AsyncKV | undefined, fn: (list: Comparison[]) => Comparison[]): Promise<void> {
  await updateKey(kv(store), keyFor(profileId), (v) => {
    const next = fn(readList(v));
    return next.length === 0 ? undefined : next;
  });
}

/** The profile's comparisons, newest first. */
export async function listComparisons(profileId: string, store?: AsyncKV): Promise<Comparison[]> {
  return readList(await kv(store).get(keyFor(profileId)));
}

export async function getComparison(profileId: string, id: string, store?: AsyncKV): Promise<Comparison | null> {
  return (await listComparisons(profileId, store)).find((c) => c.id === id) ?? null;
}

export interface CreateOptions {
  store?: AsyncKV;
  /** ISO time (tests fix it). */
  now?: string;
  id?: string;
}

/** Check a new comparison; the message says what is wrong. */
export function comparisonProblem(input: NewComparison): string | null {
  if (!cleanName(input.name)) return 'Give the comparison a name.';
  if (new Set(input.models.map((m) => m.id)).size < 2) return 'A comparison needs two or more different models.';
  const linked =
    input.results.store === 'benchmark-records'
      ? input.results.recordIds
      : input.results.store === 'traces'
        ? input.results.traceFiles
        : [input.results.readsId].filter(Boolean);
  if (linked.length === 0) return 'There are no results to compare yet.';
  if (input.source === 'dataset' && !isDatasetRef(input.datasetRef)) return 'Choose the dataset the cases come from.';
  return null;
}

/** Save a new comparison for the profile and return it. */
export async function createComparison(profileId: string, input: NewComparison, opts: CreateOptions = {}): Promise<Comparison> {
  const problem = comparisonProblem(input);
  if (problem) throw new Error(problem);
  const now = opts.now ?? new Date().toISOString();
  const c: Comparison = {
    schema: 'tamias.comparison.v1',
    id: opts.id ?? newComparisonId(),
    ...input,
    name: cleanName(input.name),
    models: input.models.map((m) => ({ id: m.id, name: m.name })),
    ...(input.datasetRef
      ? {
          datasetRef: {
            id: input.datasetRef.id,
            name: input.datasetRef.name,
            version: input.datasetRef.version,
            fingerprint: input.datasetRef.fingerprint,
          },
        }
      : {}),
    createdAt: now,
    updatedAt: now,
  };
  await change(profileId, opts.store, (list) => [c, ...list.filter((x) => x.id !== c.id)]);
  return c;
}

/** Rename a comparison; null when it is not there. */
export async function renameComparison(
  profileId: string,
  id: string,
  name: string,
  opts: { store?: AsyncKV; now?: string } = {}
): Promise<Comparison | null> {
  const clean = cleanName(name);
  if (!clean) throw new Error('Give the comparison a name.');
  let renamed: Comparison | null = null;
  await change(profileId, opts.store, (list) => {
    const found = list.find((c) => c.id === id);
    if (!found) return list;
    const next = { ...found, name: clean, updatedAt: opts.now ?? new Date().toISOString() };
    renamed = next;
    return newestFirst(list.map((c) => (c.id === id ? next : c)));
  });
  return renamed;
}

const eventOf = (f: FrozenState, what: FreezeEvent['what'], at: string): FreezeEvent => ({
  at,
  what,
  definitionId: f.definitionId,
  inputsSha256: f.inputsSha256,
  settingsSha256: f.settingsSha256,
});

/** Freeze a comparison (lib/benchmark/freeze.ts freezeState); null when it is not there. Refused when it is frozen already. */
export async function freezeComparison(
  profileId: string,
  id: string,
  frozen: FrozenState,
  opts: { store?: AsyncKV } = {}
): Promise<Comparison | null> {
  let out: Comparison | null = null;
  let already = false;
  await change(profileId, opts.store, (list) => {
    const found = list.find((c) => c.id === id);
    if (!found) return list;
    if (found.frozen) {
      already = true;
      return list;
    }
    const next: Comparison = {
      ...found,
      frozen,
      history: [...(found.history ?? []), eventOf(frozen, 'frozen', frozen.at)],
      updatedAt: frozen.at,
    };
    out = next;
    return newestFirst(list.map((c) => (c.id === id ? next : c)));
  });
  if (already) throw new Error('This comparison is frozen already.');
  return out;
}

/**
 * Unfreeze: its models, cases and settings can change again; the history
 * keeps the freeze. Only the freeze the caller saw (`definitionId`) is
 * undone, so a page left open on an older freeze cannot undo a newer one.
 */
export async function unfreezeComparison(
  profileId: string,
  id: string,
  definitionId: string,
  opts: { store?: AsyncKV; now?: string } = {}
): Promise<Comparison | null> {
  let out: Comparison | null = null;
  let other = false;
  await change(profileId, opts.store, (list) => {
    const found = list.find((c) => c.id === id);
    if (!found?.frozen) return list;
    if (found.frozen.definitionId !== definitionId) {
      other = true;
      return list;
    }
    const at = opts.now ?? new Date().toISOString();
    const { frozen, ...rest } = found;
    const next: Comparison = { ...rest, history: [...(found.history ?? []), eventOf(frozen, 'unfrozen', at)], updatedAt: at };
    out = next;
    return newestFirst(list.map((c) => (c.id === id ? next : c)));
  });
  if (other) throw new Error('This comparison was frozen again in another window. Reload it to see that freeze.');
  return out;
}

/** Delete comparisons. Their results stay where they are (other pages use them too). */
export async function deleteComparison(profileId: string, id: string | readonly string[], store?: AsyncKV): Promise<void> {
  const gone = new Set(typeof id === 'string' ? [id] : id);
  await change(profileId, store, (list) => list.filter((c) => !gone.has(c.id)));
}

/** Names of the comparisons whose cases came from a Library dataset (any of its versions). */
export function comparisonsUsingDataset(list: readonly Comparison[], datasetId: string): string[] {
  return list.filter((c) => c.datasetRef?.id === datasetId).map((c) => c.name);
}

/** What the command palette lists for a comparison. */
export interface ComparisonSummary {
  id: string;
  name: string;
  typeLabel: string;
  models: string[];
  updatedAt: string;
}

export function summarize(c: Comparison): ComparisonSummary {
  return {
    id: c.id,
    name: c.name,
    typeLabel: COMPARISON_TYPE_LABELS[c.type],
    models: c.models.map((m) => m.name),
    updatedAt: c.updatedAt,
  };
}
