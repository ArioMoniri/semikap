/**
 * Build a case-level dataset manifest from DICOM headers, on the device.
 *
 * One case per image series (SeriesInstanceUID). For each case the manifest
 * records modality, anatomy, study date, vendor and scanner model, image size,
 * slice thickness, contrast, whether a SEG or RTSTRUCT in the folder refers to
 * the series (ground truth), and the de-identification status.
 *
 * Nothing identifying is copied: the case id is a salted pseudonym of the
 * series UID (HMAC-SHA-256 keyed by the profile's salt, so a known UID cannot
 * be hashed and looked up), file names are not kept, and for de-identification
 * only the NAMES of identifying attributes that carry a value are listed, never
 * their values. The free-text De-identification Method (0012,0063) is not kept:
 * only the coded methods of CID 7050 (0012,0064), else "present" or "absent".
 * Exports keep the study year and month unless full dates are asked for.
 * Pixel data is never read (headers stop at 7FE0,0010).
 */

import { csvCell } from '../benchmark/export';
import { hmacSha256Hex } from '../crypto/hmac';
import { profileScope, type KVStore } from '../workspace/profiles';
import { extractCaseMeta } from './dicom-meta';
import type { CaseDeidentification, CaseManifest, CaseMeta, DatasetManifest, DeidentificationStatus } from './manifest';

/** A picked file after its header was read: metadata, or why it was skipped. */
export interface DicomHeaderFile {
  name: string;
  meta?: Record<string, unknown>;
  error?: string;
}

export interface DicomManifestResult {
  manifest: DatasetManifest;
  /** Files that were not used, with the reason. */
  skipped: { name: string; reason: string }[];
  /** SEG / RTSTRUCT objects read for ground truth. */
  derivedObjects: number;
}

/** Attributes whose presence with a value makes a header identifiable. */
const IDENTIFYING = [
  'PatientName',
  'PatientID',
  'PatientBirthDate',
  'OtherPatientIDs',
  'OtherPatientNames',
  'PatientAddress',
  'PatientTelephoneNumbers',
  'AccessionNumber',
  'InstitutionName',
  'InstitutionAddress',
  'ReferringPhysicianName',
  'PerformingPhysicianName',
  'OperatorsName',
] as const;

const DERIVED = new Set(['SEG', 'RTSTRUCT']);
const NON_IMAGE = new Set(['SR', 'PR', 'KO', 'REG', 'RTPLAN', 'RTRECORD', 'RTDOSE', 'DOC']);

function text(v: unknown): string | undefined {
  const x = Array.isArray(v) ? v[0] : v;
  if (typeof x === 'number' && Number.isFinite(x)) return String(x);
  if (typeof x !== 'string') return undefined;
  const t = x.trim();
  return t.length > 0 ? t : undefined;
}

function num(v: unknown): number | undefined {
  const t = text(v);
  if (t === undefined) return undefined;
  const n = Number(t);
  return Number.isFinite(n) ? n : undefined;
}

function hasValue(v: unknown): boolean {
  if (Array.isArray(v)) return v.some(hasValue);
  if (v && typeof v === 'object') return Object.values(v).some(hasValue);
  return text(v) !== undefined;
}

/** Case id of a series: the first 12 hex characters of HMAC-SHA-256(salt, series UID). */
export async function seriesCaseId(uid: string, salt: string): Promise<string> {
  return `s-${(await hmacSha256Hex(salt, `series\u0000${uid}`)).slice(0, 12)}`;
}

/**
 * De-identification methods of DICOM CID 7050 (PS3.16), by code value (DCM).
 * Only these coded values are exported; the free-text method is not.
 */
const DEID_METHOD_CODES: Readonly<Record<string, string>> = {
  '113100': 'Basic Application Confidentiality Profile',
  '113101': 'Clean Pixel Data Option',
  '113102': 'Clean Recognizable Visual Features Option',
  '113103': 'Clean Graphics Option',
  '113104': 'Clean Structured Content Option',
  '113105': 'Clean Descriptors Option',
  '113106': 'Retain Longitudinal Temporal Information Full Dates Option',
  '113107': 'Retain Longitudinal Temporal Information Modified Dates Option',
  '113108': 'Retain Patient Characteristics Option',
  '113109': 'Retain Device Identity Option',
  '113110': 'Retain UIDs Option',
  '113111': 'Retain Safe Private Option',
  '113112': 'Retain Institution Identity Option',
};

function codedMethods(codes: Iterable<string>): string | undefined {
  const known = [...new Set(codes)].filter((c) => c in DEID_METHOD_CODES).sort();
  return known.length ? known.map((c) => `${c} ${DEID_METHOD_CODES[c]}`).join('; ') : undefined;
}

/**
 * The De-identification Method as exported: the CID 7050 codes it names, each
 * with its standard meaning (never the free text around them), else "present"
 * when some method was recorded, else "absent". Also cleans manifests stored
 * before the free text was dropped.
 */
export function exportDeidentificationMethod(method: string | undefined): string {
  if (!method || method === 'absent') return 'absent';
  return codedMethods(method.match(/\b1131\d\d\b/g) ?? []) ?? 'present';
}

/**
 * A study date as exported: `YYYY-MM` by default, or as stored (YYYYMMDD) when
 * `full` is set. Dates in another form are left out.
 */
export function exportStudyDate(date: string | undefined, full = false): string | undefined {
  if (!date) return undefined;
  if (full) return date;
  const m = /^(\d{4})-?(\d{2})/.exec(date);
  return m ? `${m[1]}-${m[2]}` : undefined;
}

/** Series UIDs (and frames of reference) a SEG or RTSTRUCT points at. */
function references(meta: Record<string, unknown>): { series: Set<string>; frames: Set<string> } {
  const series = new Set<string>();
  const frames = new Set<string>();
  const walk = (v: unknown, inSeriesSeq: boolean): void => {
    if (Array.isArray(v)) {
      for (const item of v) walk(item, inSeriesSeq);
      return;
    }
    if (!v || typeof v !== 'object') return;
    for (const [k, child] of Object.entries(v as Record<string, unknown>)) {
      if (inSeriesSeq && k === 'SeriesInstanceUID') {
        const uid = text(child);
        if (uid) series.add(uid);
      } else if (k === 'FrameOfReferenceUID' && v !== meta) {
        const uid = text(child);
        if (uid) frames.add(uid);
      } else if (k.endsWith('Sequence')) {
        walk(child, inSeriesSeq || k === 'ReferencedSeriesSequence' || k === 'RTReferencedSeriesSequence');
      }
    }
  };
  walk(meta, false);
  const own = text(meta.FrameOfReferenceUID);
  if (own && series.size === 0) frames.add(own);
  return { series, frames };
}

function deidentification(instances: Record<string, unknown>[]): CaseDeidentification {
  const present = new Set<string>();
  for (const m of instances) for (const k of IDENTIFYING) if (hasValue(m[k])) present.add(k);
  const identifyingFields = IDENTIFYING.filter((k) => present.has(k));
  const removed = instances.every((m) => text(m.PatientIdentityRemoved)?.toUpperCase() === 'YES');
  const status: DeidentificationStatus = removed ? 'de-identified' : identifyingFields.length > 0 ? 'identifiable' : 'unknown';
  const codes: string[] = [];
  for (const m of instances) {
    const seq = m.DeidentificationMethodCodeSequence;
    for (const item of Array.isArray(seq) ? seq : seq ? [seq] : []) {
      const code = text((item as Record<string, unknown>)?.CodeValue);
      if (code) codes.push(code);
    }
  }
  const freeText = instances.some((m) => hasValue(m.DeidentificationMethod));
  const method = codedMethods(codes) ?? (freeText || codes.length ? 'present' : 'absent');
  return { status, method, identifyingFields };
}

/** Tags {@link extractCaseMeta} reads, by the keyword dcmjs names them with. */
const META_TAGS: Record<string, string> = {
  Modality: '00080060',
  BodyPartExamined: '00180015',
  Manufacturer: '00080070',
  ManufacturerModelName: '00081090',
  SoftwareVersions: '00181020',
  SliceThickness: '00180050',
  StudyDate: '00080020',
  PatientSex: '00100040',
  PatientAge: '00101010',
  ContrastBolusAgent: '00180010',
};

/** Ages above this are reported as this value (HIPAA Safe Harbor: "90 or older"). */
export const AGE_CAP_YEARS = 90;

/**
 * Assess-AI case metadata from one naturalized DICOM header, through
 * {@link extractCaseMeta}. Only non-identifying fields are passed in: no
 * names, ids, birth date, institution or station name (PS3.15 Basic Profile
 * removes Station Name), and an age over 89 is reported as 90.
 */
export function caseMetaFromDicom(meta: Record<string, unknown>): CaseMeta {
  const tags: Record<string, unknown> = {};
  for (const [keyword, tag] of Object.entries(META_TAGS)) {
    const v = meta[keyword];
    tags[tag] = Array.isArray(v) ? v.join('\\') : v;
  }
  const out = extractCaseMeta(tags);
  if (out.ageYears !== undefined && out.ageYears > AGE_CAP_YEARS) out.ageYears = AGE_CAP_YEARS;
  if (out.contrast === undefined && hasValue(meta.ContrastBolusAgentSequence)) out.contrast = true;
  return out;
}

async function caseFor(
  instances: Record<string, unknown>[],
  uid: string,
  gt: string | undefined,
  salt: string
): Promise<CaseManifest> {
  const first = instances[0]!;
  // First value per field across the series' instances.
  const meta: CaseMeta = {};
  for (const m of instances) {
    for (const [k, v] of Object.entries(caseMetaFromDicom(m))) {
      if ((meta as Record<string, unknown>)[k] === undefined) (meta as Record<string, unknown>)[k] = v;
    }
  }
  const caseId = await seriesCaseId(uid, salt);
  const out: CaseManifest = { caseId, imageName: caseId, groundTruthAvailable: gt !== undefined };
  if (gt) out.referenceLabelName = `${caseId}-${gt}`;
  for (const k of ['modality', 'bodyPart', 'studyDate', 'contrast', 'manufacturer', 'modelName', 'sliceThicknessMm', 'sex', 'ageYears'] as const) {
    if (meta[k] !== undefined) (out as unknown as Record<string, unknown>)[k] = meta[k];
  }

  const cols = num(first.Columns);
  const rows = num(first.Rows);
  const frames = instances.reduce((n, m) => n + Math.max(1, num(m.NumberOfFrames) ?? 1), 0);
  if (cols !== undefined && rows !== undefined) out.dims = [cols, rows, frames];
  out.instanceCount = instances.length;

  out.deidentification = deidentification(instances);
  return out;
}

/**
 * Group headers into image series and build a `tamias.dataset.v1` manifest
 * (task `segmentation`: DICOM ground truth is a SEG or RTSTRUCT object).
 * `salt` is the profile's salt (`profileSalt(profileId)`): case ids are stable
 * within a profile and differ across profiles.
 */
export async function buildDicomManifest(
  files: readonly DicomHeaderFile[],
  name: string,
  salt: string
): Promise<DicomManifestResult> {
  const skipped: DicomManifestResult['skipped'] = [];
  const series = new Map<string, { frame?: string; instances: Record<string, unknown>[] }>();
  const derived: { modality: string; series: Set<string>; frames: Set<string> }[] = [];

  for (const f of files) {
    if (!f.meta) {
      skipped.push({ name: f.name, reason: f.error ?? 'No DICOM header' });
      continue;
    }
    const modality = text(f.meta.Modality)?.toUpperCase() ?? '';
    if (DERIVED.has(modality)) {
      derived.push({ modality, ...references(f.meta) });
      continue;
    }
    if (NON_IMAGE.has(modality)) {
      skipped.push({ name: f.name, reason: `Not an image series (${modality})` });
      continue;
    }
    const uid = text(f.meta.SeriesInstanceUID);
    if (!uid) {
      skipped.push({ name: f.name, reason: 'No Series Instance UID' });
      continue;
    }
    const entry = series.get(uid) ?? { instances: [] };
    entry.frame ??= text(f.meta.FrameOfReferenceUID);
    entry.instances.push(f.meta);
    series.set(uid, entry);
  }
  if (series.size === 0) throw new Error('No image series found in the picked files.');

  const cases = await Promise.all(
    [...series.entries()].map(([uid, s]) => {
      const byUid = derived.find((d) => d.series.has(uid));
      const byFrame = byUid ?? (s.frame ? derived.find((d) => d.series.size === 0 && d.frames.has(s.frame!)) : undefined);
      return caseFor(s.instances, uid, byFrame?.modality, salt);
    })
  );
  const key = (c: CaseManifest): string => `${c.studyDate ?? '99999999'}|${c.modality ?? ''}|${c.caseId}`;
  cases.sort((a, b) => key(a).localeCompare(key(b)));

  return {
    manifest: { schema: 'tamias.dataset.v1', name, task: 'segmentation', cases },
    skipped,
    derivedObjects: derived.length,
  };
}

export interface DicomManifestSummary {
  cases: number;
  withGroundTruth: number;
  byModality: Record<string, number>;
  byManufacturer: Record<string, number>;
  deidentification: Record<DeidentificationStatus, number>;
}

export function summarizeDicomManifest(m: DatasetManifest): DicomManifestSummary {
  const count = (rec: Record<string, number>, k: string): void => {
    rec[k] = (rec[k] ?? 0) + 1;
  };
  const out: DicomManifestSummary = {
    cases: m.cases.length,
    withGroundTruth: m.cases.filter((c) => c.groundTruthAvailable).length,
    byModality: {},
    byManufacturer: {},
    deidentification: { 'de-identified': 0, identifiable: 0, unknown: 0 },
  };
  for (const c of m.cases) {
    count(out.byModality, c.modality ?? 'Unknown');
    count(out.byManufacturer, c.manufacturer ?? 'Unknown');
    out.deidentification[c.deidentification?.status ?? 'unknown'] += 1;
  }
  return out;
}

/** CSV of the manifest, one row per series; study dates are year and month unless `fullStudyDates`. */
export function dicomManifestToCsv(m: DatasetManifest, opts: { fullStudyDates?: boolean } = {}): string {
  const header = [
    'caseId', 'modality', 'bodyPart', 'studyDate', 'manufacturer', 'modelName', 'dims', 'sliceThicknessMm',
    'contrast', 'groundTruthAvailable', 'deidentification', 'identifyingFields',
  ];
  const rows = m.cases.map((c) =>
    [
      c.caseId, c.modality, c.bodyPart, exportStudyDate(c.studyDate, opts.fullStudyDates), c.manufacturer, c.modelName, c.dims?.join('x'), c.sliceThicknessMm,
      c.contrast === undefined ? '' : c.contrast ? 'yes' : 'no', c.groundTruthAvailable ? 'yes' : 'no',
      c.deidentification?.status, c.deidentification?.identifyingFields.join(';'),
    ]
      .map(csvCell)
      .join(',')
  );
  return [header.join(','), ...rows].join('\n') + '\n';
}

/** Anything with a size and byte slices (a `File`, or a test double). */
export interface SliceableFile {
  name: string;
  size: number;
  slice(start: number, end: number): Blob;
}

/** Headers almost always fit here; a file that needs more is read whole. */
const HEAD_BYTES = 256 * 1024;

/** Read a file's DICOM header locally; never throws, reports the reason instead. */
export async function readDicomHeader(file: SliceableFile): Promise<DicomHeaderFile> {
  const read = async (end: number): Promise<Record<string, unknown>> => {
    // The DICOM reader (dcmjs) loads on first use, not with the shell (#160).
    const { parseDicomPart10 } = await import('../ohif/dicom-json');
    return parseDicomPart10(new Uint8Array(await file.slice(0, end).arrayBuffer())) as Record<string, unknown>;
  };
  try {
    return { name: file.name, meta: await read(Math.min(file.size, HEAD_BYTES)) };
  } catch (e) {
    if (file.size > HEAD_BYTES) {
      try {
        return { name: file.name, meta: await read(file.size) };
      } catch (e2) {
        return { name: file.name, error: (e2 as Error).message };
      }
    }
    return { name: file.name, error: (e as Error).message };
  }
}

/** What is kept per profile: the manifest and counts, never file names. */
export interface StoredDicomDataset {
  schema: 'tamias.dicomdataset.v1';
  builtAt: string;
  manifest: DatasetManifest;
  derivedObjects: number;
  /** Skipped files counted by reason (names are not kept: they can identify). */
  skipped: Record<string, number>;
}

const DATASET_KEY = 'tamias.dicomdataset.v1';
/** Fired on `globalThis` after the stored dataset changes (the one Evaluate kept, before Library had datasets). */
const DICOM_DATASET_EVENT = 'tamias:dicom-dataset';

function defaultStore(): KVStore | null {
  try {
    if (typeof localStorage !== 'undefined') return localStorage;
  } catch {
    /* sandboxed */
  }
  return null;
}

function notify(): void {
  const g = globalThis as { dispatchEvent?: (e: Event) => boolean };
  if (typeof g.dispatchEvent === 'function' && typeof Event === 'function') g.dispatchEvent(new Event(DICOM_DATASET_EVENT));
}

export function toStoredDicomDataset(r: DicomManifestResult, builtAt: string): StoredDicomDataset {
  const skipped: Record<string, number> = {};
  for (const s of r.skipped) skipped[s.reason] = (skipped[s.reason] ?? 0) + 1;
  return { schema: 'tamias.dicomdataset.v1', builtAt, manifest: r.manifest, derivedObjects: r.derivedObjects, skipped };
}

export function loadDicomDataset(profileId: string, store: KVStore | null = defaultStore()): StoredDicomDataset | null {
  try {
    const raw = store?.getItem(profileScope(profileId).key(DATASET_KEY));
    if (!raw) return null;
    const v = JSON.parse(raw) as StoredDicomDataset;
    return v && v.schema === 'tamias.dicomdataset.v1' ? v : null;
  } catch {
    return null;
  }
}

export function saveDicomDataset(profileId: string, d: StoredDicomDataset, store: KVStore | null = defaultStore()): void {
  try {
    store?.setItem(profileScope(profileId).key(DATASET_KEY), JSON.stringify(d));
  } catch {
    return;
  }
  notify();
}

export function clearDicomDataset(profileId: string, store: KVStore | null = defaultStore()): void {
  store?.removeItem(profileScope(profileId).key(DATASET_KEY));
  notify();
}
