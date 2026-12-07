import { describe, expect, it } from 'vitest';
import { buildClaimChecklist, claimChecklistToMarkdown, type ClaimContext } from '../src/lib/benchmark/claim-checklist';
import type { BenchmarkRecord } from '../src/lib/benchmark/types';
import type { StoredDicomDataset } from '../src/lib/datasets/dicom-manifest';

const rec = (caseId: string, dice: number): BenchmarkRecord => ({
  schema: 'tamias.benchmark.v1',
  id: caseId,
  profileId: 'p',
  datasetName: 'chest',
  task: 'segmentation',
  model: { name: 'Seg', version: '1', sha256: 'h' },
  case: { caseId, imageName: caseId },
  runtime: { provider: 'wasm', inferMs: 1, totalMs: 1 },
  segmentation: [
    { label: 1, dice, iou: dice, precision: 1, recall: 1, f1: dice, tp: 1, fp: 0, fn: 0, refVoxels: 1, predVoxels: 1, volumeDiffMl: 0, volumetricSimilarity: 1, hd95Mm: 1, assdMm: 1 },
  ],
  createdAt: '',
  appVersion: '',
});

const dataset: StoredDicomDataset = {
  schema: 'tamias.dicomdataset.v1',
  builtAt: '',
  derivedObjects: 1,
  skipped: { 'Not a readable DICOM Part-10 file': 2 },
  manifest: {
    schema: 'tamias.dataset.v1',
    name: 'chest',
    task: 'segmentation',
    cases: [
      {
        caseId: 's-1', imageName: 's-1', groundTruthAvailable: true, referenceLabelName: 's-1-SEG', modality: 'CT', studyDate: '20240101',
        manufacturer: 'Siemens', modelName: 'Force', sliceThicknessMm: 1, contrast: true, sex: 'F', ageYears: 90,
        deidentification: { status: 'de-identified', method: 'Basic Profile', identifyingFields: [] },
      },
      {
        caseId: 's-2', imageName: 's-2', groundTruthAvailable: false, modality: 'CT', studyDate: '20240305',
        manufacturer: 'GE', sliceThicknessMm: 2.5, sex: 'M', ageYears: 40,
        deidentification: { status: 'identifiable', identifyingFields: ['PatientName'] },
      },
    ],
  },
};

const ctx: ClaimContext = {
  models: [],
  records: [rec('s-1', 0.9), rec('s-2', 0.6)],
  runtime: [],
  dataset,
  environment: [['Browser', 'Chrome 131']],
  appVersion: '0.15.0',
};

describe('buildClaimChecklist', () => {
  const items = buildClaimChecklist(ctx);
  const byTopic = (t: RegExp) => items.find((i) => t.test(i.topic))!;

  it('covers every section and leaves author-only items blank', () => {
    expect(new Set(items.map((i) => i.section)).size).toBeGreaterThanOrEqual(12);
    const funding = byTopic(/funding/);
    expect(funding).toMatchObject({ status: 'authors', text: '' });
  });

  it('pre-fills data, de-identification, acquisition and demographics from the DICOM manifest', () => {
    expect(byTopic(/^Data sources/).text).toContain('Study dates 2024-01 to 2024-03');
    expect(JSON.stringify(items)).not.toMatch(/20240101|20240305/);
    expect(byTopic(/^De-identification/)).toMatchObject({ status: 'partial' });
    expect(byTopic(/^De-identification/).text).toContain('1 of 2 series; identifiable attributes present: 1');
    // Free text is not repeated: only CID 7050 codes, else "present".
    expect(byTopic(/^De-identification/).text).toContain('Method recorded: present.');
    expect(JSON.stringify(items)).not.toContain('Basic Profile');
    expect(byTopic(/acquisition/).text).toContain('Slice thickness 1 to 2.5 mm. Contrast recorded in 1 of 2 series.');
    expect(byTopic(/Demographic/).text).toContain('Age: 40 to 90 years (ages over 89 shown as 90)');
    expect(byTopic(/missing data/).text).toContain('1 of 2 series have no ground truth');
    expect(byTopic(/missing data/).text).toContain('2 files could not be read');
    expect(byTopic(/^Definition of the reference standard/).text).toContain('SEG 1');
  });

  it('pre-fills software, metrics, performance and failures from the results', () => {
    expect(byTopic(/Software/)).toMatchObject({ status: 'filled' });
    expect(byTopic(/Software/).text).toContain('TAMIAS 0.15.0');
    expect(byTopic(/^Performance metrics/).text).toContain('Dice, IoU, HD95');
    expect(byTopic(/Performance on every/).text).toContain('Seg 1: mean Dice 0.750 over 2 cases');
    expect(byTopic(/Failure analysis/).text).toContain('Lowest Dice: s-2 (Seg, 0.600)');
  });

  it('renders Markdown that says the wording is paraphrased', () => {
    const md = claimChecklistToMarkdown(items, '2026-12-07');
    expect(md).toContain('# CLAIM 2024 checklist: draft from TAMIAS');
    expect(md).toContain('not numbered as in the published checklist');
    expect(md).toContain('| [x] | Software libraries, frameworks and versions | Filled by TAMIAS |');
    expect(md.match(/^## /gm)!.length).toBe(new Set(items.map((i) => i.section)).size);
  });

  it('gives full study dates and coded methods when asked to', () => {
    const coded = {
      ...dataset,
      manifest: {
        ...dataset.manifest,
        cases: dataset.manifest.cases.map((c) => ({
          ...c,
          deidentification: { status: 'de-identified' as const, method: '113100 Basic Application Confidentiality Profile', identifyingFields: [] },
        })),
      },
    };
    const it2 = buildClaimChecklist({ ...ctx, dataset: coded, fullStudyDates: true });
    expect(it2.find((i) => /^Data sources/.test(i.topic))!.text).toContain('Study dates 20240101 to 20240305');
    expect(it2.find((i) => /^De-identification/.test(i.topic))!.text).toContain(
      'Method recorded: 113100 Basic Application Confidentiality Profile.'
    );
  });

  it('without a dataset, the data items are for the authors', () => {
    const bare = buildClaimChecklist({ ...ctx, dataset: undefined });
    expect(bare.find((i) => /^Data sources/.test(i.topic))!.status).toBe('authors');
  });
});
