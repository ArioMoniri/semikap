/**
 * New comparison (UX spec §3.3): the four steps' choices (the draft), what
 * each step still needs, the models offered with their checks, and the
 * results a finished draft binds to. Pure apart from the draft's storage,
 * which is injectable; tests/comparison-setup.test.ts.
 *
 * The draft is kept in the profile's own localStorage namespace, so a reload
 * keeps it and deleting the profile removes it. It holds choices and file
 * counts only, never a file name (it may name a patient): the browser keeps
 * no handle to a picked file after a reload, so images picked for "Run on
 * images" are chosen again.
 */

import type { BenchmarkRecord } from './types';
import {
  CASE_SOURCES,
  COMPARISON_TYPES,
  type CaseSource,
  type ComparisonModel,
  type ComparisonType,
  type NewComparison,
} from './comparisons';
import { caseCount, caseIdsOf, recordModelKey } from '../eval/compare-records';
import { defaultFiles, isResultSetKey, leaderboardFiles, resultSetKey, resultSets, type ResultSet } from './result-sets';
import { displayNames, MIN_VERDICT_UNITS } from './verdict';
import { count } from '../ui/format';
import { SETUP_STEPS, type SetupStep } from '../ui/evaluate-route';
import { profileScope, type KVStore } from '../workspace/profiles';
import { currentVersion, shortVersion, type DatasetEntry } from '../datasets/store';
import { readsLabel, readsSourceLabel, type ReadsTable } from './reads';
import { maxOf } from '../stats/extent';

// ---------------------------------------------------------------- types offered

export interface TypeOption {
  id: ComparisonType;
  title: string;
  description: string;
  /** Where its cases can come from; empty when the type is not available yet. */
  sources: readonly CaseSource[];
  /** Why it cannot be chosen yet, when it cannot. */
  unavailable?: string;
  /** The page that does this today, for a type that cannot be chosen yet. */
  tool?: { label: string; href: string };
}

/** Step 1's choices, in order. The last two are shown but cannot be chosen yet. */
export const TYPE_OPTIONS: readonly TypeOption[] = [
  {
    id: 'segmentation',
    title: 'Segmentation',
    description: 'Masks scored against reference masks: overlap and boundary error',
    sources: ['images', 'import', 'dataset'],
  },
  {
    id: 'classification',
    title: 'Classification',
    description: 'A score per case against a label: ranking quality and calibration',
    sources: ['import'],
  },
  {
    id: 'agent-workups',
    title: 'Agent work-ups',
    description: "Each step of a diagnostic agent's reasoning, scored",
    sources: ['import'],
  },
  {
    id: 'foundation',
    title: 'Foundation encoders',
    description: 'Image features scored with nearest neighbours and a linear probe',
    sources: ['images'],
  },
  {
    id: 'detection',
    title: 'Detection',
    description: 'Boxes matched to reference boxes',
    sources: [],
    unavailable: 'Scores one detector at a time for now.',
    tool: { label: 'Open the detection tool', href: '#/evaluate/tasks' },
  },
  {
    id: 'readers',
    title: 'Readers vs AI',
    description: 'Readers and an AI on the same cases, from a table of case-level reads',
    sources: ['import'],
  },
];

export function typeOption(id: ComparisonType): TypeOption {
  return TYPE_OPTIONS.find((t) => t.id === id)!;
}

export function isAvailable(id: ComparisonType | null): boolean {
  return !!id && typeOption(id).sources.length > 0;
}

/** Step 2's choices, with one line each. */
export const SOURCE_OPTIONS: Record<CaseSource, { title: string; description: string }> = {
  images: { title: 'Run on images', description: 'Both models run on this computer; nothing is uploaded' },
  import: { title: 'Import results', description: 'Per-case scores from a spreadsheet or another tool' },
  dataset: { title: 'Cases from a dataset', description: 'A case list from Library, scored with the results you have for it' },
};

// ---------------------------------------------------------------- the draft

export interface SetupDraft {
  type: ComparisonType | null;
  source: CaseSource | null;
  /** The cases: one import of a results file, or one run (its result-set key). */
  dataset: string | null;
  /** The cases: a Library dataset (its id), for "Cases from a dataset". */
  libraryDataset: string | null;
  /** Readers vs AI: the imported table of reads (its id). */
  reads: string | null;
  /** Ids of the chosen models: registry hashes before a run on images, else result ids. */
  models: string[];
  name: string;
  /** The user typed the name; it no longer follows the models. */
  nameEdited: boolean;
  /** How many files were picked for "Run on images" (the files are not kept across a reload). */
  images: number;
  masks: number;
  /** Options: surface distances (HD95, ASSD) when running on images. */
  surface: boolean;
}

export const EMPTY_DRAFT: SetupDraft = {
  type: null,
  source: null,
  dataset: null,
  libraryDataset: null,
  reads: null,
  models: [],
  name: '',
  nameEdited: false,
  images: 0,
  masks: 0,
  surface: false,
};

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

/** A count of picked files; a draft from before counts were kept held their names, which are dropped. */
const fileCount = (v: unknown): number =>
  Array.isArray(v) ? v.length : typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : 0;

/** A stored draft, with anything unknown dropped. */
export function sanitizeDraft(raw: unknown): SetupDraft {
  if (!raw || typeof raw !== 'object') return { ...EMPTY_DRAFT };
  const r = raw as Record<string, unknown>;
  const type = (COMPARISON_TYPES as readonly unknown[]).includes(r.type) ? (r.type as ComparisonType) : null;
  if (!type) return { ...EMPTY_DRAFT };
  const source = CASE_SOURCES.includes(r.source as CaseSource) ? (r.source as CaseSource) : null;
  const kept = source && typeOption(type).sources.includes(source) ? source : null;
  return {
    type,
    source: kept,
    // A set's key, never a file name; an older draft's name is dropped.
    dataset: isResultSetKey(r.dataset) ? r.dataset : null,
    libraryDataset: kept === 'dataset' && isLibraryId(r.libraryDataset) ? r.libraryDataset : null,
    reads: type === 'readers' && typeof r.reads === 'string' && /^reads-[\w-]{1,64}$/.test(r.reads) ? r.reads : null,
    models: [...new Set(strings(r.models))],
    name: typeof r.name === 'string' ? r.name.slice(0, 200) : '',
    nameEdited: r.nameEdited === true,
    images: fileCount(r.images),
    masks: fileCount(r.masks),
    surface: r.surface === true,
  };
}

/** A Library dataset id (`ds-<uuid>`), never a name or path. */
const isLibraryId = (v: unknown): v is string => typeof v === 'string' && /^ds-[\w-]{1,64}$/.test(v);

const DRAFT_KEY = 'tamias.evaluate.draft.v1';
const draftKey = (profileId: string) => profileScope(profileId).key(DRAFT_KEY);

function defaultStore(): KVStore | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

export function readDraft(profileId: string | null, store: KVStore | null = defaultStore()): SetupDraft {
  if (!profileId || !store) return { ...EMPTY_DRAFT };
  try {
    return sanitizeDraft(JSON.parse(store.getItem(draftKey(profileId)) ?? 'null'));
  } catch {
    return { ...EMPTY_DRAFT };
  }
}

export function writeDraft(profileId: string | null, draft: SetupDraft, store: KVStore | null = defaultStore()): void {
  if (!profileId || !store) return;
  try {
    store.setItem(draftKey(profileId), JSON.stringify(draft));
  } catch {
    /* storage full or blocked: the draft lasts until the page closes */
  }
}

export function clearDraft(profileId: string | null, store: KVStore | null = defaultStore()): void {
  if (!profileId || !store) return;
  try {
    store.removeItem(draftKey(profileId));
  } catch {
    /* nothing to clear */
  }
}

/** Choose the type: a different one starts the later steps again. */
export function chooseType(d: SetupDraft, type: ComparisonType): SetupDraft {
  if (d.type === type) return d;
  const sources = typeOption(type).sources;
  return { ...EMPTY_DRAFT, type, source: sources.length === 1 ? sources[0]! : null };
}

/** Choose where the cases come from: a different source clears the cases and models. */
export function chooseSource(d: SetupDraft, source: CaseSource): SetupDraft {
  if (d.source === source) return d;
  return {
    ...d,
    source,
    dataset: null,
    libraryDataset: null,
    models: [],
    images: 0,
    masks: 0,
    ...(d.nameEdited ? {} : { name: '' }),
  };
}

/** Readers vs AI: choose a table of reads; a different one clears the AI chosen. */
export function chooseReads(d: SetupDraft, id: string): SetupDraft {
  return d.reads === id ? d : { ...d, reads: id, models: [] };
}

/** Choose a Library dataset: a different one clears the models. */
export function chooseLibraryDataset(d: SetupDraft, id: string): SetupDraft {
  return d.libraryDataset === id ? d : { ...d, libraryDataset: id, dataset: null, models: [] };
}

export function chooseDataset(d: SetupDraft, dataset: string): SetupDraft {
  return d.dataset === dataset ? d : { ...d, dataset, models: [] };
}

export function toggleModel(d: SetupDraft, id: string, on: boolean): SetupDraft {
  const has = d.models.includes(id);
  if (on === has) return d;
  return { ...d, models: on ? [...d.models, id] : d.models.filter((m) => m !== id) };
}

/** Starting choices from the address (`?source=import`, `?kind=traces`). */
export function applyQuery(d: SetupDraft, query: Record<string, string>): SetupDraft {
  const kind = query.kind === 'traces' ? 'agent-workups' : query.kind;
  let next = d;
  if (kind && (COMPARISON_TYPES as readonly string[]).includes(kind) && isAvailable(kind as ComparisonType)) {
    next = chooseType(next, kind as ComparisonType);
  }
  const source = query.source as CaseSource | undefined;
  if (source && next.type && typeOption(next.type).sources.includes(source)) next = chooseSource(next, source);
  else if (source && !next.type && CASE_SOURCES.includes(source)) next = { ...chooseType(next, 'segmentation'), source };
  if (next.source === 'dataset' && isLibraryId(query.dataset)) next = chooseLibraryDataset(next, query.dataset);
  return next;
}

// ---------------------------------------------------------------- what the steps read

/** A registry model, as step 3 needs it (lib/registry/registry.ts RegistryEntry). */
export interface RegistryModel {
  hash: string;
  name: string;
  version: string;
  task?: string;
  modality?: string;
  inputShape?: readonly (number | string)[];
  validationOk?: boolean;
  /** Its file is in this browser's storage; undefined while unknown. */
  cached?: boolean;
}

/** One model's results in imported trace files. */
export interface TraceCase {
  modelId: string;
  caseId: string;
  /** The saved trace file it came from (its key). */
  file: string;
}

/** A Library dataset as step 2 offers it: its current version's case list. */
export interface LibraryDatasetChoice {
  id: string;
  name: string;
  /** The current version's id (SHA-256 of its case list) and case list fingerprint. */
  version: string;
  fingerprint: string;
  cases: readonly { caseId: string; reference: boolean }[];
  /** Built from a DICOM folder (case ids are keyed hashes of series UIDs), imported as a manifest, or the example. */
  kind?: 'dicom' | 'manifest' | 'example' | 'catalogue';
  /** When it last changed (ISO): the newest is chosen first. */
  changedAt?: string;
}

export function libraryChoice(e: DatasetEntry): LibraryDatasetChoice {
  const v = currentVersion(e);
  return {
    id: e.id,
    name: e.name,
    version: v.id,
    fingerprint: v.fingerprint,
    cases: v.manifest.cases.map((c) => ({ caseId: c.caseId, reference: c.groundTruthAvailable })),
    kind: e.source === 'dicom-folder' ? 'dicom' : e.source,
    changedAt: e.updatedAt,
  };
}

export interface SetupContext {
  records: readonly BenchmarkRecord[];
  traces: readonly TraceCase[];
  registry: readonly RegistryModel[];
  /** Files picked for "Run on images" in this session. */
  files: { images: number; masks: number; paired: number };
  /** The profile's Library datasets. */
  datasets?: readonly LibraryDatasetChoice[];
  /** Readers vs AI: the profile's imported tables of reads. */
  reads?: readonly ReadsTable[];
  /**
   * A stored result's case id → this profile's salted pseudonym of it. An
   * imported manifest keeps pseudonyms (lib/datasets/store.ts), so results
   * keyed by the original ids still match its cases.
   */
  caseKeys?: ReadonlyMap<string, string>;
  /**
   * A stored result's case id → the case id a DICOM folder dataset gives the
   * series with that UID (lib/datasets/dicom-manifest.ts seriesCaseId), so
   * results named by series UID match its cases.
   */
  seriesKeys?: ReadonlyMap<string, string>;
}

/** Benchmark-record tasks each type compares. */
const TASKS: Partial<Record<ComparisonType, readonly string[]>> = {
  segmentation: ['segmentation'],
  classification: ['classification'],
  foundation: ['embedding'],
};

/** The type reads benchmark records (not trace files). */
export function usesRecords(type: ComparisonType | null): boolean {
  return !!type && !!TASKS[type];
}

function ofType(type: ComparisonType, records: readonly BenchmarkRecord[]): BenchmarkRecord[] {
  const tasks = TASKS[type] ?? [];
  return records.filter(
    (r) => tasks.includes(r.task) && (type !== 'classification' || (r.classificationCases?.length ?? 0) > 0)
  );
}


/** One import or run of results a comparison can bind (lib/benchmark/result-sets.ts). */
export type DatasetOption = ResultSet;

/**
 * The results of a type, one choice per import or run, newest first: two
 * imports of the same file name are two choices, never mixed.
 */
export function datasetsFor(
  type: ComparisonType | null,
  records: readonly BenchmarkRecord[],
  now: Date = new Date()
): DatasetOption[] {
  if (!type || !usesRecords(type)) return [];
  return resultSets(ofType(type, records), caseIdsOf, now);
}

export type CheckTone = 'ok' | 'warning' | 'danger';
export interface ModelCheck {
  tone: CheckTone;
  text: string;
}

export interface ModelOption {
  id: string;
  name: string;
  /** One line: version, modality, cases. */
  detail: string;
  /** Cases it has results for (records and traces). */
  cases?: number;
  checks: ModelCheck[];
}

function shape(s: readonly (number | string)[]): string {
  return s.map((d) => (typeof d === 'number' && d > 0 ? String(d) : '?')).join(' × ');
}

/** Checks on a registry model before it runs on images. */
export function registryChecks(m: RegistryModel): ModelCheck[] {
  const out: ModelCheck[] = [];
  if (m.cached === false) out.push({ tone: 'danger', text: 'Model file missing from this browser. Add it again in Library.' });
  if (m.task && m.task !== 'segmentation') out.push({ tone: 'danger', text: 'Not a segmentation model.' });
  if (m.validationOk === false) out.push({ tone: 'danger', text: 'Did not pass the ONNX check in Library.' });
  if (m.inputShape && m.inputShape.length !== 5) {
    out.push({ tone: 'danger', text: `Input shape ${shape(m.inputShape)} is not a 3D volume.` });
  } else if (m.inputShape && typeof m.inputShape[1] === 'number' && m.inputShape[1] > 1) {
    out.push({ tone: 'danger', text: `Expects ${m.inputShape[1]} channels; the cases have 1.` });
  }
  if (out.length === 0 && m.cached === true) {
    // "for Other" says nothing; an unknown or other modality is left out.
    const modality = m.modality && !/^(other|unknown)$/i.test(m.modality.trim()) ? m.modality.trim() : null;
    out.push({ tone: 'ok', text: `Checked: segmentation model${modality ? ` for ${modality}` : ''}.` });
  }
  return out;
}

/** Case ids per model in the draft's cases (records or traces). */
function casesByModel(d: SetupDraft, ctx: SetupContext): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  const add = (model: string, cases: readonly string[]) => {
    const s = out.get(model) ?? new Set<string>();
    for (const c of cases) s.add(c);
    out.set(model, s);
  };
  if (d.type === 'agent-workups') {
    for (const t of ctx.traces) add(t.modelId, [t.caseId]);
  } else if (d.type && usesRecords(d.type) && d.source === 'import') {
    for (const r of ofType(d.type, ctx.records)) if (resultSetKey(r) === d.dataset) add(recordModelKey(r), caseIdsOf(r));
  } else if (d.type === 'foundation') {
    for (const r of ofType(d.type, ctx.records)) if (resultSetKey(r) === d.dataset) add(recordModelKey(r), caseIdsOf(r));
  } else if (d.type && usesRecords(d.type) && d.source === 'dataset') {
    const counted = new Set(datasetCounted(d, ctx));
    for (const r of onDataset(d, ctx)) if (counted.has(resultSetKey(r))) add(recordModelKey(r), [r.case.caseId]);
  }
  return out;
}

/** The chosen Library dataset, while it is still in Library. */
function chosenLibrary(d: SetupDraft, ctx: SetupContext): LibraryDatasetChoice | null {
  return (d.libraryDataset && ctx.datasets?.find((x) => x.id === d.libraryDataset)) || null;
}

/**
 * The dataset case a stored result's case id is: the same id, or the
 * profile's pseudonym of it. Null when no dataset is chosen.
 */
function datasetMatcher(d: SetupDraft, ctx: SetupContext): ((caseId: string) => string | null) | null {
  const lib = chosenLibrary(d, ctx);
  if (!lib) return null;
  const ids = new Set(lib.cases.map((c) => c.caseId));
  return (caseId) => {
    if (ids.has(caseId)) return caseId;
    for (const keys of [ctx.caseKeys, ctx.seriesKeys]) {
      const p = keys?.get(caseId);
      if (p !== undefined && ids.has(p)) return p;
    }
    return null;
  };
}

/** A results file (or run) with results on the chosen dataset's cases. */
export interface DatasetResultSet {
  key: string;
  label: string;
  /** Dataset cases it has a result for. */
  cases: number;
  newest: string;
}

/** The chosen type's stored results on the chosen dataset's cases, each under the dataset's id for its case. */
function onDataset(d: SetupDraft, ctx: SetupContext): BenchmarkRecord[] {
  if (!d.type || !usesRecords(d.type) || d.source !== 'dataset') return [];
  const match = datasetMatcher(d, ctx);
  if (!match) return [];
  const out: BenchmarkRecord[] = [];
  for (const r of ofType(d.type, ctx.records)) {
    const k = match(r.case.caseId);
    if (k) out.push(k === r.case.caseId ? r : { ...r, case: { ...r.case, caseId: k } });
  }
  return out;
}

/** The results files (imports, runs, and "Scored in the app") with results on the chosen dataset's cases, newest first. */
export function datasetResultSets(d: SetupDraft, ctx: SetupContext, now: Date = new Date()): DatasetResultSet[] {
  return leaderboardFiles(onDataset(d, ctx), now).map((f) => ({ key: f.key, label: f.label, cases: f.cases, newest: f.newest }));
}

/**
 * The files a dataset comparison counts: the one chosen under "Results to
 * count", else the Leaderboard's default (result-sets.ts defaultFiles) on the
 * dataset's cases: every file, except one a newer file replaces with the same
 * model on some of the same cases. Files holding one model each pair; two
 * sites' files with the same models and case ids are never pooled.
 */
export function datasetCounted(d: SetupDraft, ctx: SetupContext): string[] {
  const files = leaderboardFiles(onDataset(d, ctx));
  if (d.dataset && files.some((f) => f.key === d.dataset)) return [d.dataset];
  return defaultFiles(files);
}

/** Step 2's live preview for a dataset: its cases, those with a reference, and how many each model covers. */
export interface DatasetCoverage {
  cases: number;
  withReference: number;
  models: { id: string; name: string; cases: number }[];
}

export function datasetCoverage(d: SetupDraft, ctx: SetupContext): DatasetCoverage | null {
  const lib = d.source === 'dataset' ? chosenLibrary(d, ctx) : null;
  if (!lib) return null;
  const byModel = casesByModel(d, ctx);
  const ids = [...byModel.keys()].sort();
  const nameOf = displayNames(ids);
  return {
    cases: lib.cases.length,
    withReference: lib.cases.filter((c) => c.reference).length,
    models: ids.map((id) => ({ id, name: nameOf(id), cases: byModel.get(id)!.size })),
  };
}

/** Cases every one of `models` has results for. */
function shared(byModel: Map<string, Set<string>>, models: readonly string[]): number {
  const sets = models.map((m) => byModel.get(m) ?? new Set<string>());
  if (sets.length === 0) return 0;
  return [...sets[0]!].filter((c) => sets.every((s) => s.has(c))).length;
}

/** The chosen table of reads, while it is still kept. */
export function chosenReads(d: SetupDraft, ctx: SetupContext): ReadsTable | null {
  return (d.type === 'readers' && d.reads && ctx.reads?.find((t) => t.id === d.reads)) || null;
}

/** The id a reads table's AI has as a "model" of the comparison. */
const READS_AI = 'ai';

/** The models step 3 offers, with their checks. */
export function modelOptions(d: SetupDraft, ctx: SetupContext): ModelOption[] {
  if (d.type === 'readers') {
    const t = chosenReads(d, ctx);
    if (!t) return [];
    const n = t.ai.values.filter((v) => v !== null).length;
    return [{ id: READS_AI, name: t.ai.name, detail: count(n, 'case'), cases: n, checks: [] }];
  }
  if (d.type === 'segmentation' && d.source === 'images') {
    return ctx.registry.map((m) => ({
      id: m.hash,
      name: m.name,
      detail: [m.version, m.modality].filter(Boolean).join(' · '),
      checks: registryChecks(m),
    }));
  }
  const byModel = casesByModel(d, ctx);
  const ids = [...byModel.keys()].sort();
  const nameOf = displayNames(ids);
  const most = Math.max(0, maxOf([...byModel.values()].map((s) => s.size)));
  return ids.map((id) => {
    const n = byModel.get(id)!.size;
    const checks: ModelCheck[] = [];
    if (n < most) checks.push({ tone: 'warning', text: `Has results for ${n} of ${count(most, 'case')}.` });
    return { id, name: nameOf(id), detail: count(n, 'case'), cases: n, checks };
  });
}

/** The chosen models that are still on offer. */
function chosen(d: SetupDraft, options: readonly ModelOption[]): ModelOption[] {
  return d.models.map((id) => options.find((o) => o.id === id)).filter((o): o is ModelOption => !!o);
}

/** "A vs B", "A, B and C". */
export function suggestedName(names: readonly string[]): string {
  if (names.length <= 2) return names.join(' vs ');
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** The draft's name: the typed one, or one made from the chosen models. */
export function draftName(d: SetupDraft, ctx: SetupContext): string {
  if (d.nameEdited) return d.name;
  if (d.type === 'readers') {
    const t = chosenReads(d, ctx);
    return t && d.models.includes(READS_AI) ? `Readers vs ${t.ai.name}` : '';
  }
  return suggestedName(chosen(d, modelOptions(d, ctx)).map((o) => o.name));
}

// ---------------------------------------------------------------- what each step needs

/** What stops a step from being done, in words; empty when it is done. */
export function stepIssues(step: SetupStep, d: SetupDraft, ctx: SetupContext): string[] {
  switch (step) {
    case 'type':
      if (!d.type) return ['Choose what you are comparing.'];
      return isAvailable(d.type) ? [] : ['That comparison is not available yet. Choose another.'];
    case 'cases': {
      if (!d.source) return ['Choose where the cases come from.'];
      if (d.type === 'segmentation' && d.source === 'images') {
        if (ctx.files.images === 0) {
          return [
            d.images
              ? 'Choose the images again. The browser does not keep files after a reload.'
              : 'Choose the images to run on.',
          ];
        }
        if (ctx.files.paired === 0) return ['Add reference masks with the same file names as the images.'];
        return [];
      }
      if (d.type === 'agent-workups') return ctx.traces.length ? [] : ['Import trace files, or use the example.'];
      if (d.type === 'readers') {
        if (!ctx.reads?.length) return ['Import a table of reads.'];
        return chosenReads(d, ctx) ? [] : ['Choose the reads to compare.'];
      }
      if (d.source === 'dataset') {
        if (!ctx.datasets?.length) return ['Add a dataset in Library first.'];
        if (!chosenLibrary(d, ctx)) return ['Choose a dataset.'];
        if (casesByModel(d, ctx).size === 0) {
          return chosenLibrary(d, ctx)!.kind === 'dicom'
            ? ['Results must name each case by its series UID.']
            : ['No stored results cover these cases. Import results for them first.'];
        }
        return [];
      }
      const sets = datasetsFor(d.type, ctx.records);
      if (sets.length === 0) {
        return [d.type === 'foundation' ? 'Run the encoder benchmark first.' : 'Import a results file, or use the example.'];
      }
      if (!d.dataset || !sets.some((s) => s.key === d.dataset)) return ['Choose the results to compare.'];
      return [];
    }
    case 'models': {
      const options = modelOptions(d, ctx);
      const picked = chosen(d, options);
      if (d.type === 'readers') return picked.length === 1 ? [] : ['Choose the AI to set against the readers.'];
      if (d.type === 'segmentation' && d.source === 'images' && picked.length !== 2) {
        return ['Choose two models. Running on images compares two at a time.'];
      }
      if (picked.length < 2) return ['Choose two or more models.'];
      if (picked.some((o) => o.checks.some((c) => c.tone === 'danger'))) {
        return ['Fix the problems marked on the chosen models, or choose others.'];
      }
      if (d.source === 'import' || d.source === 'dataset' || d.type === 'agent-workups' || d.type === 'foundation') {
        if (shared(casesByModel(d, ctx), d.models) === 0) return ['The chosen models have no cases in common.'];
      }
      return [];
    }
    case 'review':
      return draftName(d, ctx).trim() ? [] : ['Give the comparison a name.'];
  }
}

/** The first step that still needs something, or Review when all are done. */
export function firstIncompleteStep(d: SetupDraft, ctx: SetupContext): SetupStep {
  return SETUP_STEPS.find((s) => stepIssues(s, d, ctx).length > 0) ?? 'review';
}

/**
 * The step an address may show: the one asked for, unless an earlier step
 * still needs something (then that one). A reload or an old link never
 * shows a step whose earlier choices are missing.
 */
export function reachableStep(requested: SetupStep, d: SetupDraft, ctx: SetupContext): SetupStep {
  const first = firstIncompleteStep(d, ctx);
  return SETUP_STEPS.indexOf(first) < SETUP_STEPS.indexOf(requested) ? first : requested;
}

/**
 * Why Next (Run comparison, on Review) cannot be pressed yet, or null when it
 * can. Until the stored results are read and the address's starting choices
 * applied, a press would be judged against a draft that is about to change,
 * and lost: on a slow machine Run did nothing (#106). The button stays
 * disabled and shows this instead.
 */
/** Why Next waits while a table of reads is being added, or is added but not read back yet. */
export const ADDING_READS_WAIT = 'Adding the reads…';

/**
 * Readers vs AI: a table of reads was just added but the setup's list of reads
 * (read back from storage) does not hold it yet. A Next pressed then would be
 * judged against a list about to change and say "Import a table of reads".
 */
export function readsArrivingWait(added: string | null, list: readonly { id: string }[] | undefined): string | null {
  return added && !(list ?? []).some((t) => t.id === added) ? ADDING_READS_WAIT : null;
}

export function nextWait(step: SetupStep, s: { ready: boolean; pendingQuery: boolean; busy: string | null }): string | null {
  if (s.busy) return s.busy;
  if (!s.ready || s.pendingQuery) return `${step === 'review' ? 'Run' : 'Next'} is available once your results are read.`;
  return null;
}

/** Notes for the review step: what is worth knowing but does not block the run. */
export function reviewNotes(d: SetupDraft, ctx: SetupContext): string[] {
  const out: string[] = [];
  if (d.type === 'agent-workups' || d.type === 'readers') return out;
  if (d.type === 'segmentation' && d.source === 'images') {
    if (ctx.files.paired < MIN_VERDICT_UNITS) {
      out.push(`${count(ctx.files.paired, 'case')} with a reference mask. A verdict needs at least ${MIN_VERDICT_UNITS}.`);
    }
    return out;
  }
  const n = shared(casesByModel(d, ctx), d.models);
  if (n > 0 && n < MIN_VERDICT_UNITS) out.push(`${count(n, 'shared case')}. A verdict needs at least ${MIN_VERDICT_UNITS}.`);
  return out;
}

// ---------------------------------------------------------------- preview and result

export interface SetupPreview {
  cases: number | null;
  /** With a reference (images), or shared by the chosen models. */
  casesNote: string | null;
  models: string[];
  dataset: string | null;
  /** A dataset's cases no chosen model has results for: "6 cases have no results and are left out." */
  leftOut?: string | null;
}

/** The live summary beside the steps. */
export function setupPreview(d: SetupDraft, ctx: SetupContext): SetupPreview {
  const options = modelOptions(d, ctx);
  const models = chosen(d, options).map((o) => o.name);
  if (d.type === 'readers') {
    const t = chosenReads(d, ctx);
    return {
      cases: t?.cases.length || null,
      casesNote: t ? count(t.readers.length, 'reader') : null,
      models,
      dataset: t ? readsLabel(t) : null,
    };
  }
  if (d.type === 'segmentation' && d.source === 'images') {
    return {
      cases: ctx.files.images || null,
      casesNote: ctx.files.images ? `${ctx.files.paired} with a reference mask` : null,
      models,
      dataset: null,
    };
  }
  const byModel = casesByModel(d, ctx);
  const both = d.models.length >= 2 ? shared(byModel, d.models) : null;
  const lib = d.source === 'dataset' ? chosenLibrary(d, ctx) : null;
  if (d.source === 'dataset') {
    const refs = lib ? lib.cases.filter((c) => c.reference).length : 0;
    // What a run saves: the chosen models' results in the chosen set, counted as the comparison counts them.
    const covered = new Set<string>();
    for (const [m, s] of byModel) if (d.models.length === 0 || d.models.includes(m)) for (const c of s) covered.add(c);
    const bound = d.models.length > 0 ? boundRecords(d, ctx.records, ctx) : [];
    const saved = bound.length > 0 ? caseCount(bound) : covered.size;
    const left = lib ? lib.cases.length - covered.size : 0;
    return {
      // Before any results cover it, the dataset's own size.
      cases: lib ? (covered.size > 0 ? saved : lib.cases.length) : null,
      casesNote: lib ? [`${refs} with a reference`, both === null ? null : `${both} shared`].filter(Boolean).join(' · ') : null,
      models,
      dataset: lib ? `${lib.name}, version ${shortVersion(lib.version)}` : null,
      leftOut: lib && covered.size > 0 && left > 0 ? `${count(left, 'case')} ${left === 1 ? 'has' : 'have'} no results and ${left === 1 ? 'is' : 'are'} left out.` : null,
    };
  }
  const all = new Set<string>();
  for (const s of byModel.values()) for (const c of s) all.add(c);
  return {
    cases: all.size || null,
    casesNote: both === null ? null : `${both} shared`,
    models,
    dataset:
      d.type === 'agent-workups' || !d.dataset ? null : (datasetsFor(d.type, ctx.records).find((s) => s.key === d.dataset)?.label ?? null),
  };
}

/** The cases table beside steps 2 to 4: which models have results for each case. */
export interface CasesTable {
  /** Column names: the chosen models, or every model in the results before two are chosen. */
  models: string[];
  rows: { caseId: string; has: boolean[] }[];
  /** All cases, of which `rows` are the first. */
  total: number;
  /** A dataset's cases with no results, left out of the rows. */
  uncovered?: number;
}

export function casesTable(d: SetupDraft, ctx: SetupContext, limit = 8): CasesTable {
  const byModel = casesByModel(d, ctx);
  const ids = d.models.length >= 2 ? d.models.filter((m) => byModel.has(m)) : [...byModel.keys()].sort();
  const nameOf = displayNames(ids);
  const all = new Set<string>();
  for (const id of ids) for (const c of byModel.get(id) ?? []) all.add(c);
  // A dataset lists its covered cases, under the id the results use; the rest are a count.
  const lib = d.source === 'dataset' ? chosenLibrary(d, ctx) : null;
  const shownAs = new Map<string, string>();
  if (lib) {
    const match = datasetMatcher(d, ctx)!;
    for (const r of ctx.records) {
      const k = match(r.case.caseId);
      if (k && !shownAs.has(k)) shownAs.set(k, r.case.caseId);
    }
  }
  const label = (k: string) => shownAs.get(k) ?? k;
  const cases = [...all].sort((a, b) => label(a).localeCompare(label(b), undefined, { numeric: true }));
  return {
    models: ids.map(nameOf),
    rows: cases.slice(0, limit).map((k) => ({ caseId: label(k), has: ids.map((m) => byModel.get(m)?.has(k) ?? false) })),
    total: cases.length,
    ...(lib ? { uncovered: lib.cases.length - cases.length } : {}),
  };
}

/**
 * The draft's records for a comparison made from results already stored: the
 * chosen import or run, or, for a Library dataset, every stored result of the
 * chosen models on its cases (the comparison counts each model's newest per
 * case, as the Leaderboard does).
 */
export function boundRecords(
  d: SetupDraft,
  records: readonly BenchmarkRecord[],
  ctx?: Pick<SetupContext, 'datasets' | 'caseKeys' | 'seriesKeys'>
): BenchmarkRecord[] {
  if (!d.type || !usesRecords(d.type)) return [];
  const models = new Set(d.models);
  const mine = ofType(d.type, records).filter((r) => models.has(recordModelKey(r)));
  if (d.source === 'dataset') {
    const full: SetupContext = { traces: [], registry: [], files: { images: 0, masks: 0, paired: 0 }, ...ctx, records };
    const match = ctx ? datasetMatcher(d, full) : null;
    const counted = new Set(match ? datasetCounted(d, full) : []);
    return match ? mine.filter((r) => counted.has(resultSetKey(r)) && match(r.case.caseId) !== null) : [];
  }
  return mine.filter((r) => resultSetKey(r) === d.dataset);
}


/**
 * The comparison a finished draft saves. `records` are the results it binds:
 * the stored ones for imported results (boundRecords), or a run's new records.
 */
export function comparisonFromDraft(
  d: SetupDraft,
  ctx: SetupContext,
  records: readonly BenchmarkRecord[]
): NewComparison {
  if (!d.type || !d.source) throw new Error('The comparison is not set up yet.');
  const name = draftName(d, ctx);
  if (d.type === 'readers') {
    const t = chosenReads(d, ctx);
    if (!t) throw new Error('The table of reads is no longer kept. Import it again.');
    return {
      name,
      type: d.type,
      source: d.source,
      // The AI first, then the readers, by "Reader N" only.
      models: [{ id: READS_AI, name: t.ai.name }, ...t.readers.map((r, i) => ({ id: `reader-${i + 1}`, name: r }))],
      cases: t.cases.length,
      dataset: readsSourceLabel(t),
      results: { store: 'reads', readsId: t.id },
    };
  }
  if (d.type === 'agent-workups') {
    const models = new Set(d.models);
    const traces = ctx.traces.filter((t) => models.has(t.modelId));
    const files = [...new Set(traces.map((t) => t.file))];
    return {
      name,
      type: d.type,
      source: d.source,
      models: d.models.map((id) => ({ id, name: id })),
      cases: new Set(traces.map((t) => t.caseId)).size,
      // The file keys bind its traces; they hold file names, so the label is a count.
      dataset: count(files.length, 'trace file'),
      results: { store: 'traces', traceFiles: files },
    };
  }
  // In the order they were chosen (the name reads the same way). A run's
  // records name the models differently from the registry ids chosen, and
  // come in the run's order: A, then B.
  const seen = [...new Set(records.map(recordModelKey))];
  const rank = (id: string) => (d.models.includes(id) ? d.models.indexOf(id) : d.models.length + seen.indexOf(id));
  const ids = [...seen].sort((a, b) => rank(a) - rank(b));
  const nameOf = displayNames(ids);
  const models: ComparisonModel[] = ids.map((id) => ({ id, name: nameOf(id) }));
  const lib = d.source === 'dataset' ? chosenLibrary(d, ctx) : null;
  if (d.source === 'dataset' && !lib) throw new Error('The dataset is no longer in Library. Choose another.');
  return {
    name,
    type: d.type,
    source: d.source,
    models,
    cases: caseCount(records),
    dataset: lib ? lib.name : (records[0]?.datasetName ?? ''),
    ...(lib ? { datasetRef: { id: lib.id, name: lib.name, version: lib.version, fingerprint: lib.fingerprint } } : {}),
    results: { store: 'benchmark-records', recordIds: records.map((r) => r.id) },
  };
}
