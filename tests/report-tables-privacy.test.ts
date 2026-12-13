import { describe, expect, it } from 'vitest';
import { buildReportFiles, reportZip } from '../src/lib/benchmark/report-tables';
import { readZip } from '../src/lib/export/zip';
import type { BenchmarkRecord } from '../src/lib/benchmark/types';

// The report tables are an export: identifiers in case ids, file names, dataset names, patient
// ids and station names must never reach a file or a file name (../src/lib/benchmark/export-privacy).
// Made-up identifiers, shaped like the ones real file and folder names carry.

const SALT = 'p'.repeat(64);

/** Every identifier of the input below, as a reviewer would search for it. */
const IDENTIFIERS = [
  'MRN0048213',
  '0048213',
  'DOE',
  'Doe',
  'JANE',
  'Jane',
  '19650412',
  '/Users',
  'PACS',
  'Smith_John',
  'Smith',
  'St_Elsewhere',
  'Elsewhere',
  'CT_DOE_ROOM',
  'PID-778899',
  '778899',
  'jane.doe',
  '_seg.nii',
];

function leaky(model: string, i: number, dice: number): BenchmarkRecord {
  const name = `DOE^JANE_19650412_MRN0048213_${i}`;
  return {
    schema: 'tamias.benchmark.v1',
    id: `batch:${model}:/Users/dr/PACS/${name}.nii.gz`,
    profileId: 'jane.doe',
    datasetName: i % 2 ? 'Smith_John_cohort St_Elsewhere' : 'St_Elsewhere Smith_John_cohort',
    task: 'segmentation',
    model: { name: model, version: '1', sha256: `${model}-hash` },
    case: {
      caseId: `/Users/dr/PACS/${name}.nii.gz`,
      imageName: `/Users/dr/PACS/${name}.nii.gz`,
      referenceName: `/Users/dr/PACS/${name}_seg.nii.gz`,
      patientId: 'PID-778899',
      meta: { modality: 'CT', studyDate: '19650412', stationName: 'CT_DOE_ROOM', ageYears: 95 },
    },
    runtime: { provider: 'wasm', inferMs: 5, totalMs: 9 },
    segmentation: [
      { label: 1, dice, iou: dice, precision: 1, recall: 1, f1: dice, tp: 1, fp: 0, fn: 0, refVoxels: 1000, predVoxels: 1100, volumeDiffMl: 100, volumetricSimilarity: 1, hd95Mm: 3 - dice, assdMm: 1, nsd2Mm: dice, nsd5Mm: 1 },
      { label: 2, dice: dice / 2, iou: dice / 3, precision: 1, recall: 1, f1: dice, tp: 1, fp: 0, fn: 0, refVoxels: 10, predVoxels: 12, volumeDiffMl: 2, volumetricSimilarity: 1, hd95Mm: 4, assdMm: 2 },
    ],
    postprocess: ['lcc', 'Jane Doe 19650412'],
    lesions: { minVolumeMl: 0.5, refLesions: 2, tp: 1, fn: 1, fpComponents: 0, refComponents: [{ volumeMl: 1, detected: true }] },
    createdAt: '2026-12-07T00:00:00.000Z',
    appVersion: '0.16.0',
  };
}

const records = [0, 1, 2, 3, 4, 5].flatMap((i) => [leaky('A', i, 0.9 - i / 100), leaky('B', i, 0.8 + i / 200), leaky('C', i, 0.85)]);

function leaksIn(text: string): string[] {
  return IDENTIFIERS.filter((id) => text.includes(id));
}

describe('report tables: no identifier reaches a file or a file name', () => {
  it('the input does carry every identifier (the check below is not vacuous)', () => {
    const raw = JSON.stringify(records);
    expect(leaksIn(raw)).toEqual(IDENTIFIERS);
  });

  it('no file content and no file name contains an identifier', async () => {
    const files = await buildReportFiles(records, { salt: SALT, methodsNotes: [] });
    // The report is real: tables for both structures, lesions and volumes were written.
    expect(Object.keys(files)).toEqual(expect.arrayContaining(['per_case.csv', 'summary.csv', 'friedman.csv', 'lesion_detection.csv', 'volume_agreement.csv', 'REPORT.md']));
    expect(Object.keys(files).some((n) => n.startsWith('pairwise_'))).toBe(true);
    expect(files['REPORT.md']).toMatch(/3 models × 3 complete cases\. Friedman χ²\(2\)/);
    expect(files['per_case.csv']).toMatch(/case-[0-9a-f]{16}/);
    for (const [name, text] of Object.entries(files)) {
      expect(leaksIn(name), `file name ${name}`).toEqual([]);
      expect(leaksIn(text), `content of ${name}`).toEqual([]);
    }
  });

  it('nor does the ZIP, byte for byte', async () => {
    const files = await buildReportFiles(records, { salt: SALT });
    const zip = reportZip(files, new Date(2026, 0, 1));
    const asText = new TextDecoder('latin1').decode(zip);
    expect(leaksIn(asText)).toEqual([]);
    const back = await readZip(zip);
    expect([...back.keys()].sort()).toEqual(Object.keys(files).sort());
    expect(new TextDecoder().decode(back.get('REPORT.md'))).toBe(files['REPORT.md']);
  });

  it('the same input gives the same pseudonyms, and another profile gives others', async () => {
    const a = await buildReportFiles(records, { salt: SALT });
    const b = await buildReportFiles(records, { salt: SALT });
    const c = await buildReportFiles(records, { salt: 'q'.repeat(64) });
    expect(a['per_case.csv']).toBe(b['per_case.csv']);
    expect(c['per_case.csv']).not.toBe(a['per_case.csv']);
  });
});

describe('report tables: free text goes through one sanitiser (review of #196, M7)', () => {
  it('a note, a model name, the provider, the environment and label names lose paths and DICOM names', async () => {
    const free = records.map((r) => ({
      ...r,
      model: { ...r.model, name: `${r.model.name} DOE^JANE`, version: '/Users/dr/PACS/v1' },
      runtime: { ...r.runtime, provider: 'wasm (/Users/dr/PACS/ort.wasm)' },
      env: { provider: 'wasm', appVersion: 'x', cpuModel: 'DOE^JANE^M workstation', os: 'Linux /Users/dr/PACS', ortVersion: 'Smith_John.ort' },
      labelNames: { 1: '/Users/dr/PACS/DOE^JANE', 2: 'DOE^JANE' },
    }));
    const files = await buildReportFiles(free, { salt: SALT, methodsNotes: ['Exported from /Users/dr/PACS/DOE^JANE for the paper.', 'Reader: DOE^JANE.'] });
    // The report is real, the notes are printed and the models are still told apart.
    expect(files['REPORT.md']).toContain('### Datasets and models');
    expect(files['REPORT.md']).toContain('- Exported from <path> for the paper.');
    expect(files['REPORT.md']).toContain('- Reader: <name>.');
    expect(files['REPORT.md']).toMatch(/3 models × 3 complete cases/);
    for (const [name, text] of Object.entries(files)) {
      expect(leaksIn(name), `file name ${name}`).toEqual([]);
      expect(leaksIn(text), `content of ${name}`).toEqual([]);
      // No caret name survives (the report's own "2/2^n" has a digit after the caret).
      expect(text, `content of ${name}`).not.toMatch(/[A-Za-z]\^|\^[A-Za-z]/);
    }
  });
});
