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
import { runtimeSamplesToCsv, summarizeRuntime, type RuntimeSample } from './runtime-log';
import { summarizeSegmentation } from './types';
import { computeDatasetLockV2, type DatasetLockV2 } from '../datasets/lock';
import type { CaseManifest, DatasetManifest } from '../datasets/manifest';
import type { StoredDicomDataset } from '../datasets/dicom-manifest';
import type { RegistryEntry } from '../registry/registry';
import { buildModelRecord } from '../registry/model-record';
import { zipStored } from '../export/zip';
import { scanForPhi, type NetworkAudit, type PhiWarning } from './network-log';
import { pseudonym, sanitizeForExport } from './export-privacy';
import { sanitizeErrorMessage } from './runtime-log';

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
  // File names separate words with underscores, which regex word boundaries do not.
  return scanForPhi([...names].map((n) => n.replace(/_/g, ' ')).join('\n')).map((w) => ({ ...w, field: 'case, image or dataset name' }));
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
      modelHashes: [...new Set(records.map((r) => r.model.sha256 || `${r.model.name}@${r.model.version}`))],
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
