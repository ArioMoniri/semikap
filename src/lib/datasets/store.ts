/**
 * Library › Datasets (UX spec §3.5, §12 "Dataset manifest"): several datasets
 * per profile, kept in profile data (IndexedDB, `profileScope`), so deleting a
 * profile removes them.
 *
 * A dataset is a case list read on this device: from DICOM headers
 * (dicom-manifest.ts), from an imported `tamias.dataset.v1` manifest, or the
 * real chest CT that ships with the app as a one-case example. What is kept is the manifest,
 * the counts of skipped files by reason, and dates. No file or folder names:
 * DICOM case ids are salted pseudonyms of the series UID, and an imported
 * manifest's case ids and file names are replaced by salted pseudonyms of
 * this profile (export-privacy's `pseudonym`, so the same id maps to the same
 * pseudonym and results can still be matched), its free-text notes dropped.
 * The name is the one the person typed, never a folder name.
 *
 * Versions: a saved version never changes, so a comparison that used one can
 * rely on it. A version's id is the SHA-256 of its whole case list (every
 * stored field), so two versions never share one. Each version also keeps
 * its case list fingerprint (the v2 reference-set lock of lock.ts over case
 * ids and reference names). Neither hashes file contents. Reading the folder
 * again adds a version when the id changes; a rename changes only the name.
 *
 * Migration: the one DICOM manifest Evaluate › Analysis kept per profile
 * (localStorage, `tamias.dicomdataset.v1`) is moved into the list on first
 * read, unchanged, and stays where Evaluate reads it until that page moves
 * here. A manifest Evaluate builds again later becomes a new version of the
 * moved dataset, so nothing built there is lost. An old manifest that cannot
 * be read is left as it was, and `readDatasets` says so.
 */

import { pseudonym, sanitizeForExport } from '../benchmark/export-privacy';
import { profileDataKV, updateKey, type AsyncKV } from '../state/profile-data';
import { profileSalt, profileScope, type KVStore } from '../workspace/profiles';
import { AGE_CAP_YEARS, clearDicomDataset, dicomManifestToCsv, loadDicomDataset, type DicomManifestResult, type StoredDicomDataset } from './dicom-manifest';
import { computeDatasetLockV2 } from './lock';
import { count } from '../ui/format';
import { parseDatasetManifest, type CaseManifest, type DatasetManifest, type DeidentificationStatus } from './manifest';
import { catalogueCaseId, REFERENCE_LABELS, type CatalogueDataset } from '../catalogue/datasets';

const KEY = 'tamias.data.datasets.v1';

/** Fired on `globalThis` after a profile's datasets change. */
export const DATASETS_EVENT = 'tamias:datasets';

export type DatasetSource = 'dicom-folder' | 'manifest' | 'example' | 'catalogue';

export const SOURCE_LABELS: Record<DatasetSource, string> = {
  'dicom-folder': 'DICOM folder',
  manifest: 'Manifest file',
  example: 'Example',
  catalogue: 'Public dataset',
};

/** One saved state of a dataset. Never changed once saved. */
export interface DatasetVersion {
  /** SHA-256 of the case list, every stored field (`contentHash`); shown as the version. */
  id: string;
  /** Case list fingerprint: case ids and references (`computeDatasetLockV2(manifest, {}).fingerprint`). No file contents. */
  fingerprint: string;
  builtAt: string;
  manifest: DatasetManifest;
  /** SEG or RTSTRUCT objects read as references. */
  derivedObjects: number;
  /** Skipped files counted by reason (names are not kept). */
  skipped: Record<string, number>;
}

export interface DatasetEvent {
  at: string;
  what: 'added' | 'rebuilt' | 'renamed' | 'moved';
  /** The id of the version made, for `added` and `rebuilt`. */
  version?: string;
}

export interface DatasetEntry {
  id: string;
  name: string;
  source: DatasetSource;
  addedAt: string;
  updatedAt: string;
  /** Oldest first; the last is the current one. */
  versions: DatasetVersion[];
  history: DatasetEvent[];
  /** The dataset moved from Evaluate › Analysis. */
  fromEvaluate?: true;
  /** A public dataset of the catalogue (lib/catalogue/datasets.ts): its id there. */
  catalogue?: string;
}

interface DatasetsRecord {
  schema: 'tamias.datasets.v1';
  datasets: DatasetEntry[];
  /** `builtAt` of Evaluate's stored manifest when it was last moved here. */
  legacyBuiltAt?: string;
}

export interface DatasetDeps {
  /** Profile data (IndexedDB by default). */
  data?: AsyncKV;
  /** Where Evaluate kept its one manifest (localStorage by default). */
  legacy?: KVStore | null;
  /** The profile's salt (`profileSalt(profileId)` by default). */
  salt?: string;
  now?: () => string;
}

const nowOf = (deps: DatasetDeps) => (deps.now ?? (() => new Date().toISOString()))();
const kv = (deps: DatasetDeps) => deps.data ?? profileDataKV();
const keyFor = (profileId: string) => profileScope(profileId).key(KEY);
const saltOf = (profileId: string, deps: DatasetDeps) => deps.salt ?? profileSalt(profileId);

function notify(): void {
  const g = globalThis as { dispatchEvent?: (e: Event) => boolean };
  if (typeof g.dispatchEvent === 'function' && typeof Event === 'function') g.dispatchEvent(new Event(DATASETS_EVENT));
}

function isEntry(v: unknown): v is DatasetEntry {
  const e = v as Partial<DatasetEntry> | null;
  return !!e && typeof e.id === 'string' && typeof e.name === 'string' && Array.isArray(e.versions) && e.versions.length > 0;
}

function asRecord(v: unknown): DatasetsRecord | null {
  const r = v as Partial<DatasetsRecord> | null;
  if (!r || r.schema !== 'tamias.datasets.v1' || !Array.isArray(r.datasets)) return null;
  return { ...r, schema: 'tamias.datasets.v1', datasets: r.datasets.filter(isEntry) };
}

const emptyRecord = (): DatasetsRecord => ({ schema: 'tamias.datasets.v1', datasets: [] });

/** The current version: the last one saved. */
export function currentVersion(e: DatasetEntry): DatasetVersion {
  return e.versions[e.versions.length - 1]!;
}

/** A saved version by its id; null when the dataset has no such version. */
export function findVersion(e: DatasetEntry, versionId: string): DatasetVersion | null {
  return e.versions.find((v) => v.id === versionId) ?? null;
}

/** A version id or fingerprint as people read it: "Version a1b2c3". */
export function shortVersion(hash: string): string {
  return hash.slice(0, 6);
}

/** JSON with object keys sorted, so the same content always gives the same text. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(v) ?? 'null';
}

/** SHA-256 (hex) of the task and the canonical case list: a version's id. */
async function contentHash(manifest: DatasetManifest): Promise<string> {
  const bytes = new TextEncoder().encode(canonical({ task: manifest.task, cases: manifest.cases }));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

async function versionOf(
  manifest: DatasetManifest,
  builtAt: string,
  extra: { derivedObjects?: number; skipped?: Record<string, number> } = {}
): Promise<DatasetVersion> {
  const lock = await computeDatasetLockV2(manifest, {}, builtAt);
  return {
    id: await contentHash(manifest),
    fingerprint: lock.fingerprint,
    builtAt,
    manifest,
    derivedObjects: extra.derivedObjects ?? 0,
    skipped: extra.skipped ?? {},
  };
}

/** Same cases, references and properties: the same version id. */
const sameContent = (a: DatasetVersion, b: DatasetVersion) => a.id === b.id;

function checkName(name: string, others: readonly DatasetEntry[], self?: string): string {
  const n = name.trim().replace(/\s+/g, ' ');
  if (!n) throw new Error('Type a name for the dataset.');
  if (n.length > 80) throw new Error('Use a name of at most 80 characters.');
  const taken = others.find((e) => e.id !== self && e.name.toLowerCase() === n.toLowerCase());
  if (taken) throw new Error(`A dataset called ${taken.name} already exists. Choose another name.`);
  return n;
}

function newId(): string {
  return `ds-${crypto.randomUUID()}`;
}

/** The name the dataset moved from Evaluate gets: the manifest there was named after its folder. */
const MOVED_NAME = 'Dataset from Evaluate';

/**
 * Move Evaluate's stored manifest in. False when there is one that cannot be
 * read (no cases, duplicate case ids, a broken record): it is left as it is.
 */
async function migrateLegacy(profileId: string, deps: DatasetDeps): Promise<boolean> {
  const legacy: StoredDicomDataset | null = loadDicomDataset(profileId, deps.legacy);
  if (!legacy) return true;
  // Already moved: read only, write nothing.
  const record = asRecord(await kv(deps).get(keyFor(profileId)));
  // Nothing reads the old key once its dataset is in Library.
  const done = () => {
    clearDicomDataset(profileId, deps.legacy);
    return true;
  };
  if (record?.legacyBuiltAt === legacy.builtAt) return done();
  let version: DatasetVersion;
  try {
    if (!Array.isArray(legacy.manifest?.cases) || legacy.manifest.cases.length === 0) return false;
    version = await versionOf(legacy.manifest, legacy.builtAt, { derivedObjects: legacy.derivedObjects, skipped: legacy.skipped });
  } catch {
    return false;
  }
  const at = nowOf(deps);
  await updateKey(kv(deps), keyFor(profileId), (cur) => {
    const r = asRecord(cur) ?? emptyRecord();
    // Another read (or tab) moved it in the meantime; it may since have been deleted.
    if (r.legacyBuiltAt === legacy.builtAt) return cur;
    const moved = r.datasets.find((e) => e.fromEvaluate);
    let datasets: DatasetEntry[];
    if (moved) {
      // Built again in Evaluate after the move: a new version of the moved dataset.
      const next: DatasetEntry = sameContent(currentVersion(moved), version)
        ? moved
        : {
            ...moved,
            updatedAt: at,
            versions: [...moved.versions, named(version, moved.name)],
            history: [...moved.history, { at, what: 'rebuilt', version: version.id }],
          };
      datasets = r.datasets.map((e) => (e === moved ? next : e));
    } else {
      // First read, or the moved one was deleted here and Evaluate built a new manifest since.
      datasets = [...r.datasets, movedEntry(version, at, r.datasets)];
    }
    return { ...r, datasets, legacyBuiltAt: legacy.builtAt } satisfies DatasetsRecord;
  });
  return done();
}

/** The manifest under the dataset's name (Evaluate named it after the folder; that name is not copied). */
const named = (v: DatasetVersion, name: string): DatasetVersion => ({ ...v, manifest: { ...v.manifest, name } });

function movedEntry(version: DatasetVersion, at: string, others: readonly DatasetEntry[]): DatasetEntry {
  let name = MOVED_NAME;
  for (let i = 2; others.some((e) => e.name.toLowerCase() === name.toLowerCase()); i++) name = `${MOVED_NAME} ${i}`;
  return {
    id: newId(),
    name,
    source: 'dicom-folder',
    addedAt: version.builtAt,
    updatedAt: at,
    versions: [named(version, name)],
    history: [
      { at: version.builtAt, what: 'added', version: version.id },
      { at, what: 'moved' },
    ],
    fromEvaluate: true,
  };
}

/**
 * The profile's datasets, oldest first, moving Evaluate's stored manifest in
 * on first read. `unreadableLegacy`: that manifest could not be read and was
 * left as it is.
 */
export async function readDatasets(profileId: string, deps: DatasetDeps = {}): Promise<{ datasets: DatasetEntry[]; unreadableLegacy: boolean }> {
  const ok = await migrateLegacy(profileId, deps);
  return { datasets: asRecord(await kv(deps).get(keyFor(profileId)))?.datasets ?? [], unreadableLegacy: !ok };
}

/** The profile's datasets, oldest first (`readDatasets`). */
export async function listDatasets(profileId: string, deps: DatasetDeps = {}): Promise<DatasetEntry[]> {
  return (await readDatasets(profileId, deps)).datasets;
}

async function change(profileId: string, deps: DatasetDeps, fn: (list: DatasetEntry[]) => DatasetEntry[]): Promise<void> {
  // Move Evaluate's manifest first, so a write here never hides it.
  await migrateLegacy(profileId, deps);
  let failure: unknown = null;
  await updateKey(kv(deps), keyFor(profileId), (cur) => {
    const r = asRecord(cur) ?? emptyRecord();
    try {
      return { ...r, datasets: fn(r.datasets) } satisfies DatasetsRecord;
    } catch (e) {
      failure = e;
      return cur ?? undefined;
    }
  });
  if (failure) throw failure;
  notify();
}

async function addEntry(
  profileId: string,
  name: string,
  source: DatasetSource,
  version: DatasetVersion,
  deps: DatasetDeps,
  extra: Pick<DatasetEntry, 'catalogue'> = {}
): Promise<DatasetEntry> {
  let added: DatasetEntry | null = null;
  await change(profileId, deps, (list) => {
    const n = checkName(name, list);
    const at = version.builtAt;
    added = {
      id: newId(),
      name: n,
      source,
      addedAt: at,
      updatedAt: at,
      versions: [named(version, n)],
      history: [{ at, what: 'added', version: version.id }],
      ...extra,
    };
    return [...list, added];
  });
  return added!;
}

/** Save a case list read from DICOM headers under the typed name. */
export async function addDicomDataset(
  profileId: string,
  name: string,
  result: DicomManifestResult,
  deps: DatasetDeps = {}
): Promise<DatasetEntry> {
  return addEntry(profileId, name, 'dicom-folder', await dicomVersion(result, name, nowOf(deps)), deps);
}

/** A version from headers, before it is saved (the Add dataset sheet's preview). */
export async function dicomVersion(result: DicomManifestResult, name: string, builtAt: string): Promise<DatasetVersion> {
  const skipped: Record<string, number> = {};
  for (const s of result.skipped) skipped[s.reason] = (skipped[s.reason] ?? 0) + 1;
  return versionOf({ ...result.manifest, name }, builtAt, { derivedObjects: result.derivedObjects, skipped });
}

/**
 * A `tamias.dataset.v1` manifest as kept: checked by the strict parser, case
 * ids and file names replaced by salted pseudonyms, notes and label names
 * (free text) dropped, and an age over 89 kept as 90, as from DICOM headers.
 */
export async function manifestVersion(raw: unknown, name: string, salt: string, builtAt: string): Promise<DatasetVersion> {
  const m = parseDatasetManifest(raw);
  const cases: CaseManifest[] = await Promise.all(
    m.cases.map(async ({ notes: _notes, caseId, imageName, referenceLabelName, ...rest }) => ({
      ...rest,
      caseId: await pseudonym(salt, 'case', caseId),
      imageName: await pseudonym(salt, 'image', imageName),
      ...(referenceLabelName !== undefined ? { referenceLabelName: await pseudonym(salt, 'ref', referenceLabelName) } : {}),
      ...(rest.ageYears !== undefined && rest.ageYears > AGE_CAP_YEARS ? { ageYears: AGE_CAP_YEARS } : {}),
    }))
  );
  const { labels: _labels, ...kept } = m;
  return versionOf({ ...kept, name, cases }, builtAt);
}

/** Import a `tamias.dataset.v1` manifest under the typed name. */
export async function importDatasetManifest(
  profileId: string,
  name: string,
  raw: unknown,
  deps: DatasetDeps = {}
): Promise<DatasetEntry> {
  return addEntry(profileId, name, 'manifest', await manifestVersion(raw, name, saltOf(profileId, deps), nowOf(deps)), deps);
}

/** The example set's one case, as results name it (its id in the set is the profile's pseudonym of this). */
export const EXAMPLE_DATASET_CASE = 'example:chest-ct';

/** What the example set is called. */
const EXAMPLE_DATASET_NAME = 'Example: chest CT';

/**
 * The real chest CT that ships with the app (examples/real/chest_ct.nii.gz,
 * public and de-identified, CC BY 4.0; examples/real/README.md) as a one-case
 * set: no reference. Nothing is downloaded. Adding it again keeps the one
 * already there.
 */
export async function addExampleDataset(profileId: string, deps: DatasetDeps = {}): Promise<DatasetEntry> {
  const existing = (await listDatasets(profileId, deps)).find((e) => e.source === 'example');
  if (existing) return existing;
  const caseId = await pseudonym(saltOf(profileId, deps), 'case', EXAMPLE_DATASET_CASE);
  const manifest: DatasetManifest = {
    schema: 'tamias.dataset.v1',
    name: EXAMPLE_DATASET_NAME,
    task: 'segmentation',
    cases: [
      {
        caseId,
        imageName: caseId,
        groundTruthAvailable: false,
        modality: 'CT',
        bodyPart: 'CHEST',
        // The grid of examples/real/chest_ct.nii.gz (e2e/fixtures/example-ct.ts).
        dims: [256, 196, 41],
        instanceCount: 1,
        deidentification: { status: 'de-identified', method: 'absent', identifyingFields: [] },
      },
    ],
  };
  return addEntry(profileId, EXAMPLE_DATASET_NAME, 'example', await versionOf(manifest, nowOf(deps)), deps);
}

/**
 * A public dataset of the catalogue (lib/catalogue/datasets.ts) as a Library
 * dataset: its numbered cases, each with its reference (1 liver, 2 liver
 * tumour). Nothing is downloaded until models run on it. Its case ids are the
 * catalogue's, not pseudonyms: they name no patient, and a run's records
 * carry the same ones. Adding it again keeps the one already there; a name
 * taken by another dataset gets a number.
 */
export async function addCatalogueDataset(
  profileId: string,
  d: Pick<CatalogueDataset, 'id' | 'name' | 'modality' | 'cases'>,
  deps: DatasetDeps = {}
): Promise<DatasetEntry> {
  const list = await listDatasets(profileId, deps);
  const existing = list.find((e) => e.source === 'catalogue' && e.catalogue === d.id);
  if (existing) return existing;
  let name = d.name;
  for (let i = 2; list.some((e) => e.name.toLowerCase() === name.toLowerCase()); i++) name = `${d.name} ${i}`;
  const manifest: DatasetManifest = {
    schema: 'tamias.dataset.v1',
    name,
    task: 'segmentation',
    labels: { ...REFERENCE_LABELS },
    cases: d.cases.map((c) => {
      const caseId = catalogueCaseId(d, c.index);
      return {
        caseId,
        imageName: caseId,
        referenceLabelName: `${caseId} reference`,
        groundTruthAvailable: true,
        modality: d.modality,
        bodyPart: 'ABDOMEN',
        deidentification: { status: 'de-identified', method: 'TCIA', identifyingFields: [] },
      };
    }),
  };
  return addEntry(profileId, name, 'catalogue', await versionOf(manifest, nowOf(deps)), deps, { catalogue: d.id });
}

export async function renameDataset(profileId: string, id: string, name: string, deps: DatasetDeps = {}): Promise<void> {
  const at = nowOf(deps);
  await change(profileId, deps, (list) =>
    list.map((e) => {
      if (e.id !== id) return e;
      const n = checkName(name, list, id);
      if (n === e.name) return e;
      return { ...e, name: n, updatedAt: at, history: [...e.history, { at, what: 'renamed' }] };
    })
  );
}

/**
 * The folder read again. A new version is added when the cases differ; the
 * saved versions stay as they were. `changed` is false when nothing differed.
 */
export async function rebuildDataset(
  profileId: string,
  id: string,
  result: DicomManifestResult,
  deps: DatasetDeps = {}
): Promise<{ entry: DatasetEntry; changed: boolean }> {
  const at = nowOf(deps);
  let out: { entry: DatasetEntry; changed: boolean } | null = null;
  const entry = (await listDatasets(profileId, deps)).find((e) => e.id === id);
  if (!entry) throw new Error('That dataset is no longer in Library.');
  const version = await dicomVersion(result, entry.name, at);
  await change(profileId, deps, (list) =>
    list.map((e) => {
      if (e.id !== id) return e;
      if (sameContent(currentVersion(e), version)) {
        out = { entry: e, changed: false };
        return e;
      }
      const next: DatasetEntry = {
        ...e,
        updatedAt: at,
        versions: [...e.versions, version],
        history: [...e.history, { at, what: 'rebuilt', version: version.id }],
      };
      out = { entry: next, changed: true };
      return next;
    })
  );
  if (!out) throw new Error('That dataset is no longer in Library.');
  return out;
}

export async function deleteDataset(profileId: string, id: string, deps: DatasetDeps = {}): Promise<void> {
  await change(profileId, deps, (list) => list.filter((e) => e.id !== id));
}

/** What Details and the list show about the current version. */
export interface DatasetFacts {
  cases: number;
  withReference: number;
  modalities: Record<string, number>;
  bodyParts: Record<string, number>;
  scanners: Record<string, number>;
  /** First and last study month (YYYY-MM), when dates are known. */
  studyMonths: { first: string; last: string } | null;
  deidentification: Record<DeidentificationStatus, number>;
}

export function manifestFacts(m: DatasetManifest): DatasetFacts {
  const tally = (rec: Record<string, number>, k: string) => void (rec[k] = (rec[k] ?? 0) + 1);
  const out: DatasetFacts = {
    cases: m.cases.length,
    withReference: m.cases.filter((c) => c.groundTruthAvailable).length,
    modalities: {},
    bodyParts: {},
    scanners: {},
    studyMonths: null,
    deidentification: { 'de-identified': 0, identifiable: 0, unknown: 0 },
  };
  const months: string[] = [];
  for (const c of m.cases) {
    tally(out.modalities, c.modality ?? 'Not stated');
    tally(out.bodyParts, c.bodyPart ?? 'Not stated');
    tally(out.scanners, [c.manufacturer, c.modelName].filter(Boolean).join(' ') || 'Not stated');
    out.deidentification[c.deidentification?.status ?? 'unknown'] += 1;
    const d = /^(\d{4})-?(\d{2})/.exec(c.studyDate ?? '');
    if (d) months.push(`${d[1]}-${d[2]}`);
  }
  months.sort();
  if (months.length) out.studyMonths = { first: months[0]!, last: months[months.length - 1]! };
  return out;
}

export function datasetFacts(e: DatasetEntry): DatasetFacts {
  return manifestFacts(currentVersion(e).manifest);
}

/** A tally as "CT 3, MR 1", most first; one value alone is just named. */
export function tally(rec: Record<string, number>): string {
  const entries = Object.entries(rec);
  if (entries.length === 1) return entries[0]![0];
  return entries
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([k, n]) => `${k} ${n}`)
    .join(', ');
}

/** One sentence on de-identification, from the header flags. */
export function deidSentence(f: DatasetFacts): string {
  const d = f.deidentification;
  if (d['de-identified'] === f.cases) return 'Every case is flagged as de-identified.';
  const parts: string[] = [];
  if (d.identifiable) parts.push(`${count(d.identifiable, 'case')} not flagged as de-identified and with identifying attributes`);
  if (d.unknown) parts.push(`${count(d.unknown, 'case')} with no de-identification flag`);
  return `${parts.join('; ')}.`;
}

/** De-identification and references, as one chip. */
export function datasetCheck(f: DatasetFacts): { status: 'success' | 'warning' | 'neutral'; word: string } {
  if (f.deidentification.identifiable > 0) return { status: 'warning', word: 'Identifying attributes' };
  if (f.withReference < f.cases)
    return { status: f.withReference === 0 ? 'neutral' : 'warning', word: f.withReference === 0 ? 'No references' : `${f.cases - f.withReference} without a reference` };
  if (f.deidentification.unknown > 0) return { status: 'neutral', word: 'De-identification not stated' };
  return { status: 'success', word: 'De-identified, complete' };
}

/** The dataset and version a comparison used (comparisons.ts `DatasetRef`), without importing it here. */
export interface UsedDataset {
  id: string;
  name: string;
  version: string;
}

/**
 * How a comparison names the dataset it used: "Liver set, version a1b2c3",
 * under its name today, with a note when the dataset has a newer version or
 * was deleted from Library.
 */
export function datasetRefText(
  ref: UsedDataset,
  list: readonly DatasetEntry[]
): { text: string; note: string | null; flag: string | null } {
  const e = list.find((x) => x.id === ref.id);
  const text = `${e?.name ?? ref.name}, version ${shortVersion(ref.version)}`;
  if (!e) {
    return { text, note: 'The dataset was deleted from Library. This comparison keeps its results.', flag: 'Dataset deleted from Library' };
  }
  const now = currentVersion(e).id;
  if (now !== ref.version) {
    return {
      text,
      note: `The dataset has a newer version (${shortVersion(now)}). This comparison keeps the one it used.`,
      flag: 'Newer dataset version in Library',
    };
  }
  return { text, note: null, flag: null };
}

/** A version in the shape reports and bundles read (`StoredDicomDataset`). */
function asStored(v: DatasetVersion): StoredDicomDataset {
  return {
    schema: 'tamias.dicomdataset.v1',
    builtAt: v.builtAt,
    manifest: v.manifest,
    derivedObjects: v.derivedObjects,
    skipped: v.skipped,
  };
}

/**
 * The dataset a report or reproducibility bundle includes: a comparison's own
 * dataset at the version it used; otherwise, as before Library had datasets,
 * the one moved from Evaluate › Analysis. Never another dataset: which one
 * would be a guess.
 */
export function reportDataset(list: readonly DatasetEntry[], ref?: UsedDataset): StoredDicomDataset | null {
  if (ref) {
    const e = list.find((x) => x.id === ref.id);
    const v = e ? findVersion(e, ref.version) : null;
    return v ? asStored(v) : null;
  }
  const moved = list.find((x) => x.fromEvaluate);
  return moved ? asStored(currentVersion(moved)) : null;
}

/**
 * The current version as a CSV file to share: one row per case, study year
 * and month only, coded de-identification methods, and no dataset name.
 */
export async function datasetCsv(e: DatasetEntry, salt: string): Promise<string> {
  const stored = asStored(currentVersion(e));
  const view = (await sanitizeForExport([], stored, { salt })).dataset!;
  return dicomManifestToCsv(view.manifest);
}
