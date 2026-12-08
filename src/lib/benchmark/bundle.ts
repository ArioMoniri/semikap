/**
 * Reproducibility bundle of a whole benchmark (plan §9): one ZIP with
 * everything needed to check or repeat it — the locked benchmark definition
 * bound to a reference-set lock, the scored case list, model records, the
 * dataset manifest, every result (JSON and case-level CSV), the runtime log,
 * the environment, the report, and a SHA256SUMS file over all of them
 * (`sha256sum -c SHA256SUMS` checks it).
 *
 * Names, hashes and metrics only: no image bytes. Built on the device, from
 * the sanitised view of ./export-privacy: case, image, reference, dataset,
 * record and profile names are salted pseudonyms, patient ids are dropped,
 * study dates keep the year and month. Names that look like PHI must be
 * confirmed before the bundle is built ({@link IdentifierConfirmationRequired}).
 */

import type { BenchmarkRecord } from './types';
import { recordsToCsv, recordsToJson, csvCell } from './export';
import { generateHtmlReport } from './report';
import { lockDefinition, type BenchmarkDefinition } from './definition';
import { runtimeSamplesToCsv, sanitizeErrorMessage, summarizeRuntime, type RuntimeSample } from './runtime-log';
import { summarizeSegmentation } from './types';
import { computeDatasetLockV2, type DatasetLockV2 } from '../datasets/lock';
import type { CaseManifest, DatasetManifest } from '../datasets/manifest';
import type { StoredDicomDataset } from '../datasets/dicom-manifest';
import type { RegistryEntry } from '../registry/registry';
import { buildModelRecord } from '../registry/model-record';
import { zipStored } from '../export/zip';
import { scanIdentifierText, type NetworkAudit, type PhiWarning } from './network-log';
import { pseudonym, sanitizeForExport } from './export-privacy';
import { answerReport, type Answer } from './answer';
import type { ComparisonSettings, FrozenState, PinnedLabelList } from './freeze';
import { count } from '../ui/format';
import type { Comparison } from './comparisons';
import { readZip } from '../export/zip';

/** The scored cases as a dataset manifest, with the image hashes the records carry. */
export function scoredCasesDataset(records: readonly BenchmarkRecord[]): {
  dataset: DatasetManifest;
  fileHashes: Record<string, string>;
} {
  const cases = new Map<string, CaseManifest>();
  const fileHashes: Record<string, string> = {};
  let segmentation = false;
  for (const r of records) {
    if (r.classificationCases?.length) {
      for (const c of r.classificationCases) {
        const id = `${r.datasetName}/${c.caseId}`;
        if (!cases.has(id)) {
          cases.set(id, { caseId: id, imageName: id, referenceClass: c.label === 1 ? 1 : 0, groundTruthAvailable: true });
        }
      }
      continue;
    }
    if (r.classification) continue; // a classification run without per-case labels has no case list
    segmentation = true;
    if (r.case.imageSha256) fileHashes[r.case.imageName] = r.case.imageSha256;
    if (cases.has(r.case.caseId)) continue;
    cases.set(r.case.caseId, {
      caseId: r.case.caseId,
      imageName: r.case.imageName,
      groundTruthAvailable: !!r.case.referenceName,
      ...(r.case.referenceName ? { referenceLabelName: r.case.referenceName } : {}),
    });
  }
  return {
    dataset: {
      schema: 'tamias.dataset.v1',
      name: 'scored-cases',
      task: segmentation || cases.size === 0 ? 'segmentation' : 'classification',
      cases: [...cases.values()],
    },
    fileHashes,
  };
}

export interface BundleInput {
  profileName: string;
  records: BenchmarkRecord[];
  /** Registered models; those that produced a record go in models.json. */
  entries: readonly RegistryEntry[];
  runtimeSamples: readonly RuntimeSample[];
  dataset?: StoredDicomDataset;
  environment: Array<[string, string]>;
  appVersion: string;
  generatedAt: string;
  definitionId: string;
  /** Whether surface distances (HD95, ASSD) were computed. */
  surface: boolean;
  /** Network audit of this session (requests the page made), for the privacy check. */
  network?: NetworkAudit;
  /** The profile's salt (`profileSalt(profileId)`): keys the pseudonyms. */
  salt: string;
  /**
   * The user saw the identifier warnings of {@link scanIdentifiers} and chose to
   * continue. Without it a bundle whose names look like PHI is not built.
   */
  identifiersConfirmed?: boolean;
  /** Keep full study dates (YYYYMMDD) instead of the year and month. */
  fullStudyDates?: boolean;
  /**
   * A frozen comparison's bundle: its freeze (pinned inputs' hashes), the
   * settings and statistics behind its verdict, and the method notes. The
   * definition takes the freeze's id and models.
   */
  comparison?: { id: string; frozen: FrozenState; statistics: ComparisonStatistics };
}

/** The statistics a frozen comparison's verdict came from: no case or patient ids. */
export interface ComparisonStatistics {
  settings: ComparisonSettings;
  verdict: ReturnType<typeof answerReport> | null;
  /** Each headline measure for the verdict's pair: means, difference, interval and p. */
  measures: Array<{
    metric: string;
    role: 'primary' | 'context';
    chip: string;
    a: string;
    b: string;
    n: number;
    unit: 'case' | 'patient';
    units: number;
    meanA: number;
    meanB: number;
    meanDiff: number;
    ciLow: number;
    ciHigh: number;
    ciLevel: number;
    p: number;
    pRaw: number;
    correction: string;
    family: number;
    significant: boolean;
  }>;
}

/** The statistics of a comparison's answer, as the bundle's statistics.json holds them. */
export function comparisonStatistics(answer: Answer | null, settings: ComparisonSettings): ComparisonStatistics {
  return {
    settings,
    verdict: answer ? answerReport(answer) : null,
    measures: (answer?.verdict.perMetric ?? []).map((m) => {
      const e = m.evidence;
      return {
        metric: m.metric.key,
        role: m.role,
        chip: m.chip,
        a: e.aId,
        b: e.bId,
        n: e.n,
        unit: e.unit,
        units: e.units,
        meanA: e.meanA,
        meanB: e.meanB,
        meanDiff: e.meanDiff,
        ciLow: e.ciLow,
        ciHigh: e.ciHigh,
        ciLevel: e.ciLevel,
        p: e.p,
        pRaw: e.pRaw,
        correction: e.correction,
        family: e.family,
        significant: e.significant,
      };
    }),
  };
}

/** Thrown when names look like PHI and the user has not confirmed: nothing is built. */
export class IdentifierConfirmationRequired extends Error {
  constructor(readonly warnings: PhiWarning[]) {
    super('Some case, image or dataset names look like identifiers; confirm before building the bundle.');
    this.name = 'IdentifierConfirmationRequired';
  }
}

export interface BenchmarkBundle {
  files: { name: string; data: Uint8Array }[];
  definition: BenchmarkDefinition;
  lock: DatasetLockV2;
  /**
   * Case, image, reference and dataset names that look like PHI (dates, record
   * numbers, names). They come from file names, so they are checked before sharing.
   */
  identifierWarnings: PhiWarning[];
}

/** PHI-like strings among the names a bundle carries (redacted samples). */
export function scanIdentifiers(records: readonly BenchmarkRecord[]): PhiWarning[] {
  const names = new Set<string>();
  for (const r of records) {
    names.add(r.datasetName);
    names.add(r.case.caseId);
    names.add(r.case.imageName);
    if (r.case.referenceName) names.add(r.case.referenceName);
    if (r.case.patientId) names.add(r.case.patientId);
    for (const c of r.classificationCases ?? []) names.add(c.caseId);
  }
  return scanIdentifierText(names, 'case, image or dataset name');
}

async function sha256Hex(data: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', data as Uint8Array<ArrayBuffer>);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

const json = (v: unknown): string => JSON.stringify(v, null, 2) + '\n';

export async function buildBenchmarkBundle(raw: BundleInput): Promise<BenchmarkBundle> {
  // The PHI check runs on the names as they are, before anything is built.
  const identifierWarnings = scanIdentifiers(raw.records);
  if (identifierWarnings.length > 0 && !raw.identifiersConfirmed) throw new IdentifierConfirmationRequired(identifierWarnings);
  const clean = await sanitizeForExport(raw.records, raw.dataset, {
    salt: raw.salt,
    ...(raw.fullStudyDates ? { fullStudyDates: true } : {}),
  });
  const { dataset: _rawDataset, ...rest } = raw;
  const input: BundleInput = {
    ...rest,
    profileName: await pseudonym(raw.salt, 'profile', raw.profileName),
    records: clean.records,
    ...(clean.dataset ? { dataset: clean.dataset } : {}),
    runtimeSamples: raw.runtimeSamples.map((s) => (s.error === undefined ? s : { ...s, error: sanitizeErrorMessage(s.error) })),
  };
  const { records } = input;
  const { dataset, fileHashes } = scoredCasesDataset(records);
  const lock = await computeDatasetLockV2(dataset, fileHashes, input.generatedAt);
  const used = new Set(records.map((r) => r.model.sha256));
  const models = input.entries.filter((e) => used.has(e.hash)).map((e) => buildModelRecord(e, input.generatedAt));
  const definition = lockDefinition(
    {
      schema: 'tamias.benchmarkdef.v1',
      id: input.definitionId,
      name: `${input.profileName} benchmark`,
      version: '1',
      task: dataset.task,
      datasetName: dataset.name,
      modelHashes: input.comparison
        ? input.comparison.frozen.modelHashes
        : [...new Set(records.map((r) => r.model.sha256 || `${r.model.name}@${r.model.version}`))],
      metricConfig: { surface: input.surface },
      locked: false,
      createdAt: input.generatedAt,
    },
    lock
  );
  const runtime = summarizeRuntime(input.runtimeSamples);
  const text: Array<[string, string]> = [
    ['benchmark-definition.json', json(definition)],
    ['reference-lock.json', json(lock)],
    ['scored-cases.json', json({ dataset, fileHashes })],
    ['models.json', json(models)],
    ['records.json', recordsToJson(records)],
    ['case-level.csv', recordsToCsv(records)],
  ];
  const clsRows = records.flatMap((r) =>
    (r.classificationCases ?? []).map((c) =>
      [r.model.name, r.model.version, r.datasetName, c.caseId, c.label, c.score].map(csvCell).join(',')
    )
  );
  if (clsRows.length) {
    text.push(['classification-cases.csv', ['model,version,dataset,caseId,label,score', ...clsRows].join('\n') + '\n']);
  }
  if (input.dataset) text.push(['dataset-manifest.json', json(input.dataset)]);
  if (input.runtimeSamples.length) {
    text.push(['runtime-log.json', json(input.runtimeSamples)], ['runtime-log.csv', runtimeSamplesToCsv(input.runtimeSamples)]);
  }
  text.push([
    'privacy-check.json',
    json({
      imagesIncluded: false,
      pseudonymised: ['case ids', 'image names', 'reference names', 'dataset names', 'record ids', 'profile', 'station names'],
      pseudonymMethod: 'HMAC-SHA-256 keyed by a per-profile salt kept on the device (first 64 bits, hex)',
      dropped: ['patient ids', 'free-text de-identification method'],
      studyDates: raw.fullStudyDates ? 'full (YYYYMMDD), as chosen when the bundle was made' : 'year and month only',
      identifierWarnings,
      identifierWarningsConfirmed: identifierWarnings.length > 0,
      ...(input.network
        ? {
            network: {
              requests: input.network.total,
              externalHosts: input.network.externalHosts,
              uploadedExternally: input.network.uploadedExternally,
            },
          }
        : {}),
    }),
  ]);
  if (input.comparison) {
    const { id, frozen, statistics } = input.comparison;
    // Case and patient ids that any text below might carry become pseudonyms (or go).
    const scrub = await idScrubber(raw.records, raw.salt);
    text.push(
      [
        'freeze.json',
        json({
          comparisonId: id,
          definitionId: frozen.definitionId,
          frozenAt: frozen.at,
          results: frozen.recordIds.length,
          inputsSha256: frozen.inputsSha256,
          files: frozen.files,
          modelHashes: frozen.modelHashes,
          ...(frozen.reference ? { referenceSet: frozen.reference } : {}),
          labelLists: frozen.labelLists,
          unstampedResults: frozen.unstampedRecords,
          labelStampsSha256: frozen.labelStampsSha256,
          settingsSha256: frozen.settingsSha256,
        }),
      ],
      ['settings.json', json({ ...frozen.settings, bootstrapSeed: BOOTSTRAP_SEED_NOTE })],
      ['statistics.json', scrub(json(statistics))],
      ['METHODS.txt', scrub(methods(frozen.settings, labelListText(frozen)))]
    );
  }
  text.push([
    'environment.json',
    json({ appVersion: input.appVersion, generatedAt: input.generatedAt, ...Object.fromEntries(input.environment) }),
  ]);
  text.push([
    'report.html',
    generateHtmlReport({
      profileName: input.profileName,
      generatedAt: input.generatedAt,
      records,
      summary: summarizeSegmentation(records),
      models,
      ...(input.dataset ? { dataset: input.dataset } : {}),
      runtime,
      environment: input.environment,
      caseLevel: true,
    }),
  ]);
  text.push(['README.txt', readme(input, definition, lock, text.map(([n]) => n))]);

  const enc = new TextEncoder();
  const files = text.map(([name, s]) => ({ name, data: enc.encode(s) }));
  const sums = await Promise.all(files.map(async (f) => `${await sha256Hex(f.data)}  ${f.name}`));
  files.push({ name: 'SHA256SUMS', data: enc.encode(sums.join('\n') + '\n') });
  return { files, definition, lock, identifierWarnings };
}

/** The paired comparison's bootstrap seed, so its intervals repeat (lib/benchmark/comparison-verdict.ts). */
const BOOTSTRAP_SEED_NOTE = 20240501;

const ADJUST: Record<string, string> = {
  holm: 'Holm (family-wise error)',
  bh: 'Benjamini-Hochberg (false discovery rate)',
  none: 'none',
};

/** "Liver CT (version 1a2b3c4d)", or each list with its count when there are several. */
export function labelListText(f: Pick<FrozenState, 'labelLists' | 'unstampedRecords'>): string {
  const one = (g: PinnedLabelList) =>
    `${g.name ?? (g.labelListId === null ? 'No label list' : 'A list no longer kept')}${g.labelSchemaHash ? ` (version ${g.labelSchemaHash})` : ''}`;
  if (f.labelLists.length === 0) return 'Not recorded on these results';
  if (f.labelLists.length === 1 && f.unstampedRecords === 0) return one(f.labelLists[0]!);
  return [
    ...f.labelLists.map((g) => `${one(g)}: ${count(g.records, 'result')}`),
    ...(f.unstampedRecords ? [`not recorded: ${count(f.unstampedRecords, 'result')}`] : []),
  ].join('; ');
}

/** The method notes: how the statistics in statistics.json were computed. */
function methods(s: ComparisonSettings, labelLists: string): string {
  return [
    'How the comparison was computed',
    '',
    `Measure: ${s.metric}, one value per case and model (segmentation: the mean over labels).`,
    `Comparisons: ${s.mode === 'vs-baseline' ? `each model against the baseline ${s.baseline}` : 'all pairs of models'}.`,
    'Pairing: by case id. Where a patient has several cases, the test runs on each patient\'s mean difference,',
    'so each patient counts once.',
    `Test: two-sided paired t-test, alpha ${s.alpha}. Multiplicity correction: ${ADJUST[s.adjust] ?? s.adjust}.`,
    s.margin > 0
      ? `Equivalence margin: ${s.margin} (two one-sided tests${s.mode === 'vs-baseline' ? '; non-inferiority against the baseline' : ''}).`
      : 'Equivalence margin: off.',
    s.excluded.length ? `Models left out: ${s.excluded.join(', ')}.` : 'No model left out.',
    'Counted results: each model\'s newest result per case.',
    `Label list the results were scored with: ${labelLists}.`,
    `Bootstrap intervals (detail only) use seed ${BOOTSTRAP_SEED_NOTE}.`,
    '',
    'settings.json holds these settings; statistics.json the results; freeze.json the SHA-256 of every input.',
    '',
  ].join('\n');
}

/**
 * Replace raw case ids with their pseudonyms and drop patient ids in a text
 * (the statistics and method notes), as sanitizeForExport does for the records.
 */
async function idScrubber(records: readonly BenchmarkRecord[], salt: string): Promise<(text: string) => string> {
  const cases = new Set<string>();
  const patients = new Set<string>();
  for (const r of records) {
    cases.add(r.case.caseId);
    for (const c of r.classificationCases ?? []) cases.add(c.caseId);
    if (r.case.patientId) patients.add(r.case.patientId);
  }
  const map = new Map<string, string>();
  for (const c of cases) map.set(c, await pseudonym(salt, 'case', c));
  for (const p of patients) map.set(p, 'patient');
  const ids = [...map.keys()].filter((k) => k.length > 0).sort((a, b) => b.length - a.length);
  if (ids.length === 0) return (t) => t;
  const re = new RegExp(`(?<![\\w-])(${ids.map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?![\\w-])`, 'g');
  return (t) => t.replace(re, (m) => map.get(m) ?? m);
}

/** What each file of a bundle is, for the download sheet. */
export const bundleFileNotes: Record<string, string> = {
  'benchmark-definition.json': 'The frozen definition: task, models and metric settings, bound to the reference set.',
  'reference-lock.json': 'Hashes of the scored case list and labels.',
  'scored-cases.json': 'The scored cases (pseudonyms) and their image hashes.',
  'models.json': 'Model records: names, versions and weights hashes.',
  'records.json': 'Every counted result, with pseudonymised case names.',
  'case-level.csv': 'The same results, one row per case, model and label.',
  'classification-cases.csv': 'Classification scores per case (pseudonyms).',
  'dataset-manifest.json': 'The dataset manifest from DICOM headers, with pseudonyms.',
  'runtime-log.json': 'Run times and providers.',
  'runtime-log.csv': 'The same run times, as a table.',
  'freeze.json': 'What the comparison was frozen with: SHA-256 of every input file, models, reference set and settings.',
  'settings.json': 'The analysis settings behind the verdict: measure, α, correction, margin.',
  'statistics.json': 'The verdict, means, differences, intervals and p-values.',
  'METHODS.txt': 'How the statistics were computed.',
  'privacy-check.json': 'What was pseudonymised or left out, and the identifier check.',
  'environment.json': 'App version, browser and device.',
  'report.html': 'The report, readable in a browser.',
  'README.txt': 'What the bundle holds and how to check it.',
  SHA256SUMS: 'Checksums of every file: sha256sum -c SHA256SUMS.',
};

/** What Check a bundle found. */
export interface BundleCheck {
  /** The file is a ZIP with a SHA256SUMS. */
  readable: boolean;
  files: number;
  /** Listed files whose contents no longer match their checksum. */
  changed: string[];
  /** Listed files not in the ZIP. */
  missing: string[];
  /** Files in the ZIP that SHA256SUMS does not list. */
  unlisted: string[];
  /** freeze.json is this comparison's current freeze. */
  sameFreeze: boolean;
  ok: boolean;
}

/** Re-hash a bundle against its SHA256SUMS and this comparison's freeze, on the device. */
export async function checkBundle(zip: Uint8Array, c: Comparison): Promise<BundleCheck> {
  const none: BundleCheck = { readable: false, files: 0, changed: [], missing: [], unlisted: [], sameFreeze: false, ok: false };
  let files: Map<string, Uint8Array>;
  try {
    files = await readZip(zip);
  } catch {
    return none;
  }
  const sums = files.get('SHA256SUMS');
  if (!sums) return none;
  const listed = new Map<string, string>();
  for (const line of new TextDecoder().decode(sums).split('\n')) {
    const m = /^([0-9a-f]{64}) [ *](.+)$/.exec(line.trim());
    if (m) listed.set(m[2]!, m[1]!);
  }
  if (listed.size === 0) return none;
  const changed: string[] = [];
  const missing: string[] = [];
  for (const [name, hex] of listed) {
    const data = files.get(name);
    if (!data) missing.push(name);
    else if ((await sha256Hex(data)) !== hex) changed.push(name);
  }
  const unlisted = [...files.keys()].filter((n) => n !== 'SHA256SUMS' && !listed.has(n));
  let sameFreeze = false;
  try {
    const f = JSON.parse(new TextDecoder().decode(files.get('freeze.json'))) as Record<string, unknown>;
    sameFreeze =
      !!c.frozen &&
      f['comparisonId'] === c.id &&
      f['definitionId'] === c.frozen.definitionId &&
      f['inputsSha256'] === c.frozen.inputsSha256 &&
      f['labelStampsSha256'] === c.frozen.labelStampsSha256 &&
      f['settingsSha256'] === c.frozen.settingsSha256;
  } catch {
    sameFreeze = false;
  }
  const ok = changed.length === 0 && missing.length === 0 && unlisted.length === 0 && sameFreeze;
  return { readable: true, files: listed.size, changed, missing, unlisted, sameFreeze, ok };
}

const names = (xs: readonly string[]) => xs.join(', ');

/** What Check a bundle says. */
export function checkText(r: BundleCheck): string {
  if (!r.readable) return 'This file is not a bundle made by TAMIAS.';
  const out: string[] = [];
  if (r.changed.length === 0 && r.missing.length === 0 && r.unlisted.length === 0)
    out.push(`All ${r.files} files match their checksums`);
  else {
    if (r.changed.length) out.push(`Changed since it was made: ${names(r.changed)}`);
    if (r.missing.length) out.push(`Missing: ${names(r.missing)}`);
    if (r.unlisted.length) out.push(`Not in SHA256SUMS: ${names(r.unlisted)}`);
  }
  const files = out.join('. ');
  return r.sameFreeze ? `${files}, and the bundle is this comparison's freeze.` : `${files}. The bundle is not this comparison's freeze.`;
}

function readme(input: BundleInput, def: BenchmarkDefinition, lock: DatasetLockV2, names: string[]): string {
  const models = new Set(input.records.map((r) => `${r.model.name} ${r.model.version}`));
  return [
    'TAMIAS benchmark reproducibility bundle',
    '',
    `Generated ${input.generatedAt} by TAMIAS ${input.appVersion} on this device.`,
    `${input.records.length} scored runs, ${models.size} models, ${lock.caseCount} cases (${lock.task}).`,
    '',
    `Benchmark definition ${def.id}, version ${def.version}, locked to reference set ${lock.fingerprint}.`,
    `  case list SHA-256: ${lock.caseListSha256}`,
    `  labels SHA-256:    ${lock.labelsSha256}`,
    '',
    'Files:',
    ...names.map((n) => `  ${n}`),
    '  SHA256SUMS',
    '',
    'Check the files with: sha256sum -c SHA256SUMS',
    'Case, image, reference and dataset names are salted pseudonyms; patient ids are not included.',
    'privacy-check.json says what was pseudonymised and which original names looked like identifiers (redacted).',
    'No image data is included: cases are named and hashed, never copied.',
    'For research use only. Not for diagnostic or clinical use.',
    '',
  ].join('\n');
}

export function bundleZip(bundle: BenchmarkBundle, when: Date): Uint8Array {
  return zipStored(bundle.files, when);
}
