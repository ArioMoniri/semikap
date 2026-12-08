import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { buildBenchmarkBundle, bundleZip, scanIdentifiers, scoredCasesDataset } from '../src/lib/benchmark/bundle';
import { parseBenchmarkDefinition, definitionMatchesLock } from '../src/lib/benchmark/definition';
import { verifyDatasetLock } from '../src/lib/datasets/lock';
import type { BenchmarkRecord } from '../src/lib/benchmark/types';
import type { RegistryEntry } from '../src/lib/registry/registry';

function seg(id: string, model: string, dice: number): BenchmarkRecord {
  return {
    schema: 'tamias.benchmark.v1',
    id,
    profileId: 'p',
    datasetName: 'liver',
    task: 'segmentation',
    model: { name: model, version: '1', sha256: `${model}-hash` },
    case: { caseId: id.split(':')[1]!, imageName: `${id.split(':')[1]}.nii`, imageSha256: `img-${id.split(':')[1]}`, referenceName: 'ref.nii' },
    runtime: { provider: 'wasm', inferMs: 5, totalMs: 9 },
    segmentation: [
      { label: 1, dice, iou: dice, precision: 1, recall: 1, f1: dice, tp: 1, fp: 0, fn: 0, refVoxels: 1, predVoxels: 1, volumeDiffMl: 0, volumetricSimilarity: 1, hd95Mm: 2, assdMm: 1 },
    ],
    createdAt: '',
    appVersion: '0.15.0',
  };
}

const cls: BenchmarkRecord = {
  ...seg('C:none', 'Cls', 0),
  task: 'classification',
  datasetName: 'cxr',
  segmentation: undefined,
  classification: {
    threshold: 0.5, tp: 1, fp: 0, tn: 1, fn: 0, accuracy: 1, sensitivity: 1, specificity: 1, ppv: 1, npv: 1, f1: 1,
    auroc: 1, auprc: 1, brier: 0.05, ece: 0.05, n: 2, positives: 1,
  },
  classificationCases: [
    { caseId: 'x', label: 1, score: 0.9 },
    { caseId: 'y', label: 0, score: 0.2 },
  ],
};

const records = [seg('A:c1', 'A', 0.9), seg('A:c2', 'A', 0.7), seg('B:c1', 'B', 0.8), cls];

const entry = {
  hash: 'A-hash', name: 'A', version: '1', license: 'MIT', modality: 'CT', addedAt: '',
  validation: { ok: true, opsets: [{ domain: '', version: 17 }], inputs: ['x'], outputs: ['y'], errorCount: 0, warningCount: 0 },
} as unknown as RegistryEntry;

/** Read a ZIP of stored (uncompressed) entries. */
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

describe('scoredCasesDataset', () => {
  it('lists each scored case once, classification cases with their labels', () => {
    const { dataset, fileHashes } = scoredCasesDataset(records);
    expect(dataset.cases.map((c) => c.caseId)).toEqual(['c1', 'c2', 'cxr/x', 'cxr/y']);
    expect(dataset.cases.find((c) => c.caseId === 'cxr/x')?.referenceClass).toBe(1);
    expect(dataset.task).toBe('segmentation');
    expect(fileHashes).toEqual({ 'c1.nii': 'img-c1', 'c2.nii': 'img-c2' });
    expect(scoredCasesDataset([cls]).dataset.task).toBe('classification');
  });
});

describe('buildBenchmarkBundle', () => {
  const input = {
    profileName: 'local',
    records,
    entries: [entry],
    runtimeSamples: [],
    environment: [['Browser', 'Chrome 131']] as Array<[string, string]>,
    appVersion: '0.15.0',
    generatedAt: '2026-12-07T12:00:00.000Z',
    definitionId: 'def-1',
    surface: true,
    salt: 's'.repeat(64),
  };

  it('writes every part, with checksums that verify', async () => {
    const bundle = await buildBenchmarkBundle(input);
    const files = unzip(bundleZip(bundle, new Date('2026-12-07T12:00:00Z')));
    expect([...files.keys()].sort()).toEqual(
      [
        'README.txt', 'SHA256SUMS', 'benchmark-definition.json', 'case-level.csv', 'classification-cases.csv',
        'environment.json', 'models.json', 'privacy-check.json', 'records.json', 'reference-lock.json', 'report.html', 'scored-cases.json',
      ].sort()
    );
    const sums = files.get('SHA256SUMS')!.trim().split('\n');
    expect(sums).toHaveLength(files.size - 1);
    for (const line of sums) {
      const [hex, name] = line.split('  ') as [string, string];
      expect(createHash('sha256').update(files.get(name)!).digest('hex')).toBe(hex);
    }
    expect(JSON.parse(files.get('models.json')!)).toHaveLength(1);
    expect(files.get('classification-cases.csv')).toMatch(/^Cls,1,dataset-[0-9a-f]{16},case-[0-9a-f]{16},1,0\.9$/m);
    expect(JSON.parse(files.get('environment.json')!)).toMatchObject({ appVersion: '0.15.0', Browser: 'Chrome 131' });
    expect(files.get('README.txt')).toContain('4 scored runs, 3 models, 4 cases');
  });

  it('binds the definition to the reference lock, which verifies against the scored cases', async () => {
    const bundle = await buildBenchmarkBundle(input);
    const files = unzip(bundleZip(bundle, new Date()));
    const def = parseBenchmarkDefinition(JSON.parse(files.get('benchmark-definition.json')!));
    const lock = JSON.parse(files.get('reference-lock.json')!);
    expect(def.locked).toBe(true);
    expect(def.modelHashes).toEqual(['A-hash', 'B-hash', 'Cls-hash']);
    expect(definitionMatchesLock(def, lock)).toBe(true);
    const { dataset, fileHashes } = JSON.parse(files.get('scored-cases.json')!);
    expect(await verifyDatasetLock(dataset, fileHashes, lock)).toBe(true);
    dataset.cases[2].referenceClass = 0;
    expect(await verifyDatasetLock(dataset, fileHashes, lock)).toBe(false);
  });
});

describe('scanIdentifiers', () => {
  it('flags case names that look like a record number or a date, with redacted samples', () => {
    expect(scanIdentifiers(records)).toEqual([]);
    const leaky = { ...seg('A:c1', 'A', 0.9), case: { caseId: 'MRN_123456789', imageName: 'scan_20240311.nii' } };
    const w = scanIdentifiers([leaky]);
    expect(w.map((x) => x.kind).sort()).toEqual(['date', 'mrn']);
    expect(JSON.stringify(w)).not.toContain('123456789');
  });
});

describe('scanIdentifiers on ordinary report and model names', () => {
  it('does not flag capitalised words that are not names', () => {
    const names = ['Monitoring Alert', 'Holm Bonferroni', 'TotalSegmentator', 'nnU-Net v2', 'Liver Tumour CT', 'Model A', 'BraTS 2021'];
    const recs = names.map((n, i) => ({ ...seg(`A:c${i}`, 'A', 0.9), datasetName: n, case: { caseId: `case_${i}`, imageName: `${n}.nii` } }));
    expect(scanIdentifiers(recs)).toEqual([]);
  });

  it('flags the new identifier patterns in case and file names too', () => {
    const leaky = ['Mr Jones scan', 'NHS 943 476 5919', 'dob 03-04-1980', 'seen 3 Apr 1980', 'patient_0012'];
    for (const n of leaky) {
      const rec = { ...seg('A:x', 'A', 0.9), case: { caseId: n, imageName: 'img.nii' } };
      expect(scanIdentifiers([rec]), n).not.toEqual([]);
    }
  });
});
