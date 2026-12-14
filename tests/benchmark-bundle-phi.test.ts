import { describe, expect, it } from 'vitest';
import { buildBenchmarkBundle, bundleZip, IdentifierConfirmationRequired } from '../src/lib/benchmark/bundle';
import { pseudonym, sanitizeForExport } from '../src/lib/benchmark/export-privacy';
import { modelCardAddendum } from '../src/lib/registry/model-card-addendum';
import { buildClaimChecklist, claimChecklistToMarkdown } from '../src/lib/benchmark/claim-checklist';
import type { BenchmarkRecord } from '../src/lib/benchmark/types';
import type { StoredDicomDataset } from '../src/lib/datasets/dicom-manifest';

const SALT_A = 'a'.repeat(64);
const SALT_B = 'b'.repeat(64);

/** Every identifier of the failing input, as a reviewer would grep for it. */
const PHI = ['MRN1234567', '1234567', 'DOE', 'JANE', '19650412', '/Users', 'Smith_John'];

const leaky: BenchmarkRecord = {
  schema: 'tamias.benchmark.v1',
  id: 'batch:A:/Users/dr/PACS/DOE^JANE_19650412_1234567.nii:wasm',
  profileId: 'local-default',
  datasetName: 'Smith_John_cohort',
  task: 'segmentation',
  model: { name: 'A', version: '1', sha256: 'A-hash' },
  case: {
    caseId: '/Users/dr/PACS/DOE^JANE_19650412_1234567.nii',
    imageName: '/Users/dr/PACS/DOE^JANE_19650412_1234567.nii',
    imageSha256: 'img-hash',
    referenceName: '/Users/dr/PACS/DOE^JANE_19650412_1234567_seg.nii',
    patientId: 'MRN1234567',
    meta: { modality: 'CT', studyDate: '20240311', stationName: 'CT_DOE_ROOM', ageYears: 95 },
  },
  runtime: { provider: 'wasm', inferMs: 5, totalMs: 9 },
  segmentation: [
    { label: 1, dice: 0.4, iou: 0.3, precision: 1, recall: 1, f1: 0.4, tp: 1, fp: 0, fn: 0, refVoxels: 1, predVoxels: 1, volumeDiffMl: 0, volumetricSimilarity: 1, hd95Mm: 2, assdMm: 1 },
  ],
  createdAt: '2026-12-07T00:00:00.000Z',
  appVersion: '0.15.0',
};

const leakyCls: BenchmarkRecord = {
  ...leaky,
  id: 'cls:Smith_John_cohort',
  task: 'classification',
  segmentation: undefined,
  classification: {
    threshold: 0.5, tp: 1, fp: 0, tn: 1, fn: 0, accuracy: 1, sensitivity: 1, specificity: 1, ppv: 1, npv: 1, f1: 1,
    auroc: 1, auprc: 1, brier: 0.05, ece: 0.05, n: 2, positives: 1,
  },
  classificationCases: [
    { caseId: 'DOE^JANE_19650412', label: 1, score: 0.9, patientId: 'MRN1234567' },
    { caseId: 'MRN1234567', label: 0, score: 0.2 },
  ],
};

const dataset: StoredDicomDataset = {
  schema: 'tamias.dicomdataset.v1',
  builtAt: '2026-12-07T00:00:00.000Z',
  manifest: {
    schema: 'tamias.dataset.v1',
    name: 'Smith_John_cohort',
    task: 'segmentation',
    cases: [
      {
        caseId: 's-0a1b2c3d4e5f',
        imageName: 's-0a1b2c3d4e5f',
        groundTruthAvailable: false,
        studyDate: '19650412',
        deidentification: { status: 'de-identified', method: 'Removed by DOE JANE at Smith_John hospital', identifyingFields: [] },
      },
    ],
  },
  derivedObjects: 0,
  skipped: { 'Could not parse /Users/dr/PACS/DOE^JANE_19650412_1234567.dcm': 1 },
};

function unzip(zip: Uint8Array): Map<string, string> {
  const v = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const out = new Map<string, string>();
  let p = 0;
  while (v.getUint32(p, true) === 0x04034b50) {
    const size = v.getUint32(p + 18, true);
    const n = v.getUint16(p + 26, true);
    const e = v.getUint16(p + 28, true);
    const name = new TextDecoder().decode(zip.subarray(p + 30, p + 30 + n));
    out.set(name, new TextDecoder().decode(zip.subarray(p + 30 + n + e, p + 30 + n + e + size)));
    p += 30 + n + e + size;
  }
  return out;
}

const input = {
  profileName: 'Smith_John',
  records: [leaky, leakyCls],
  entries: [],
  runtimeSamples: [
    {
      schema: 'tamias.runtime.v1' as const,
      id: 'r1',
      at: '2026-12-07T10:00:00.000Z',
      model: { name: 'A', version: '1', sha256: 'A-hash' },
      ok: false,
      error: 'Could not read /Users/dr/PACS/DOE^JANE_19650412_1234567.nii',
      provider: 'wasm',
      timings: { totalMs: 3 },
      env: { browser: 'Chrome', browserVersion: '131', os: 'Linux' },
    },
  ],
  dataset,
  environment: [['Browser', 'Chrome 131']] as Array<[string, string]>,
  appVersion: '0.15.0',
  generatedAt: '2026-12-07T12:00:00.000Z',
  definitionId: 'def-1',
  surface: true,
  salt: SALT_A,
};

describe('reproducibility bundle: no identifiers leave in any file', () => {
  it('asks for confirmation before building when names look like PHI', async () => {
    await expect(buildBenchmarkBundle(input)).rejects.toBeInstanceOf(IdentifierConfirmationRequired);
  });

  it('pseudonymises every case, image, reference, dataset and profile name and drops patient ids', async () => {
    const bundle = await buildBenchmarkBundle({ ...input, identifiersConfirmed: true });
    const files = unzip(bundleZip(bundle, new Date('2026-12-07T12:00:00Z')));
    expect(files.has('records.json')).toBe(true);
    expect(files.has('scored-cases.json')).toBe(true);
    expect(files.has('case-level.csv')).toBe(true);
    expect(files.has('report.html')).toBe(true);
    expect(files.has('classification-cases.csv')).toBe(true);
    expect(files.has('dataset-manifest.json')).toBe(true);
    for (const [name, text] of files) {
      for (const phi of PHI) expect(text, `${name} carries ${phi}`).not.toContain(phi);
    }
    const scored = JSON.parse(files.get('scored-cases.json')!) as { fileHashes: Record<string, string> };
    expect(Object.keys(scored.fileHashes)).toHaveLength(1);
    expect(Object.keys(scored.fileHashes)[0]).toMatch(/^image-[0-9a-f]{16}$/);
    const records = JSON.parse(files.get('records.json')!) as BenchmarkRecord[];
    expect(records[0]!.case.patientId).toBeUndefined();
    expect(records[1]!.classificationCases!.every((c) => c.patientId === undefined)).toBe(true);
    expect(records[0]!.case.meta?.studyDate).toBe('2024-03');
    expect(records[0]!.case.meta?.ageYears).toBe(90);
    const ds = JSON.parse(files.get('dataset-manifest.json')!) as StoredDicomDataset;
    expect(ds.manifest.cases[0]!.studyDate).toBe('1965-04');
    expect(ds.manifest.cases[0]!.deidentification?.method).toBe('present');
  });

  it('keeps full study dates only when asked to', async () => {
    const { records, dataset: ds } = await sanitizeForExport([leaky], dataset, { salt: SALT_A, fullStudyDates: true });
    expect(records[0]!.case.meta?.studyDate).toBe('20240311');
    expect(ds!.manifest.cases[0]!.studyDate).toBe('19650412');
  });

  it('gives stable pseudonyms within a profile and different ones across profiles', async () => {
    const a1 = await sanitizeForExport([leaky], undefined, { salt: SALT_A });
    const a2 = await sanitizeForExport([leaky], undefined, { salt: SALT_A });
    const b = await sanitizeForExport([leaky], undefined, { salt: SALT_B });
    expect(a1.records[0]!.case.caseId).toBe(a2.records[0]!.case.caseId);
    expect(a1.records[0]!.datasetName).toBe(a2.records[0]!.datasetName);
    expect(a1.records[0]!.case.caseId).not.toBe(b.records[0]!.case.caseId);
    expect(a1.records[0]!.datasetName).not.toBe(b.records[0]!.datasetName);
    expect(await pseudonym(SALT_A, 'case', 'x')).toBe(await pseudonym(SALT_A, 'case', 'x'));
    expect(await pseudonym(SALT_A, 'case', 'x')).not.toBe(await pseudonym(SALT_B, 'case', 'x'));
  });

  it('is an HMAC-SHA-256 keyed by the salt', async () => {
    const { createHmac } = await import('node:crypto');
    const hex = createHmac('sha256', SALT_A).update('case\u0000x').digest('hex');
    expect(await pseudonym(SALT_A, 'case', 'x')).toBe(`case-${hex.slice(0, 16)}`);
  });

  it('refuses a short salt', async () => {
    await expect(pseudonym('short', 'case', 'x')).rejects.toThrow(/salt/);
  });
});

describe('addendum and CLAIM checklist from the sanitised view', () => {
  it('name the lowest-Dice cases and the data by pseudonym only', async () => {
    const { records, dataset: ds } = await sanitizeForExport([leaky, leakyCls], dataset, { salt: SALT_A });
    const md = modelCardAddendum({ model: leaky.model, records, dataset: ds!, generatedAt: 't' });
    expect(md).toMatch(/Lowest Dice: case-[0-9a-f]{16}/);
    const claim = claimChecklistToMarkdown(
      buildClaimChecklist({ models: [], records, runtime: [], dataset: ds!, environment: [], appVersion: 'x' }),
      't'
    );
    expect(claim).toMatch(/Lowest Dice: case-[0-9a-f]{16}/);
    for (const text of [md, claim]) for (const phi of PHI) expect(text).not.toContain(phi);
  });
});
