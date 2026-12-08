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
import { profileDataKV, type AsyncKV } from '../state/profile-data';
import { isComparisonId, newComparisonId } from '../ui/evaluate-route';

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

/** Where the cases' results come from: models run here on images, or a results file. */
export type CaseSource = 'images' | 'import';

export interface ComparisonModel {
  /** The id the results use: `name@version` for benchmark records, the trace's model id for work-ups. */
  id: string;
  /** Name as shown. */
  name: string;
}

/** The results a comparison reads. */
export type ComparisonResults =
  | { store: 'benchmark-records'; recordIds: string[] }
  | { store: 'traces'; traceFiles: string[] };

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
  /** The results file, the batch or the trace files the cases came from (a name only). */
  dataset: string;
  results: ComparisonResults;
  createdAt: string;
  updatedAt: string;
}

export type NewComparison = Omit<Comparison, 'schema' | 'id' | 'createdAt' | 'updatedAt'>;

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
  const r = v as { store?: unknown; recordIds?: unknown; traceFiles?: unknown } | null;
  if (!r) return false;
  const strings = (a: unknown) => Array.isArray(a) && a.every((x) => typeof x === 'string');
  return (r.store === 'benchmark-records' && strings(r.recordIds)) || (r.store === 'traces' && strings(r.traceFiles));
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
    (c.source === 'images' || c.source === 'import') &&
    Array.isArray(c.models) &&
    c.models.length >= 2 &&
    c.models.every(isModel) &&
    typeof c.cases === 'number' &&
    typeof c.dataset === 'string' &&
    isResults(c.results) &&
    typeof c.createdAt === 'string' &&
    typeof c.updatedAt === 'string'
  );
}

/** Newest first (by last change). */
function newestFirst(list: Comparison[]): Comparison[] {
  return [...list].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

async function write(profileId: string, list: readonly Comparison[], store?: AsyncKV): Promise<void> {
  if (list.length === 0) await kv(store).delete(keyFor(profileId));
  else await kv(store).set(keyFor(profileId), [...list]);
}

/** The profile's comparisons, newest first. */
export async function listComparisons(profileId: string, store?: AsyncKV): Promise<Comparison[]> {
  const v = await kv(store).get(keyFor(profileId));
  return Array.isArray(v) ? newestFirst(v.filter(isComparison)) : [];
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
  const linked = input.results.store === 'benchmark-records' ? input.results.recordIds : input.results.traceFiles;
  if (linked.length === 0) return 'There are no results to compare yet.';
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
    createdAt: now,
    updatedAt: now,
  };
  const list = await listComparisons(profileId, opts.store);
  await write(profileId, [c, ...list.filter((x) => x.id !== c.id)], opts.store);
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
  const list = await listComparisons(profileId, opts.store);
  const found = list.find((c) => c.id === id);
  if (!found) return null;
  const next = { ...found, name: clean, updatedAt: opts.now ?? new Date().toISOString() };
  await write(profileId, newestFirst(list.map((c) => (c.id === id ? next : c))), opts.store);
  return next;
}

/** Delete a comparison. Its results stay where they are (other pages use them too). */
export async function deleteComparison(profileId: string, id: string, store?: AsyncKV): Promise<void> {
  const list = await listComparisons(profileId, store);
  await write(profileId, list.filter((c) => c.id !== id), store);
}

/** The stored records a comparison is bound to (none for agent work-ups). */
export function comparisonRecords<R extends { id: string }>(c: Comparison, records: readonly R[]): R[] {
  if (c.results.store !== 'benchmark-records') return [];
  const ids = new Set(c.results.recordIds);
  return records.filter((r) => ids.has(r.id));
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
