import { describe, expect, it } from 'vitest';

import {
  escapeHtml,
  generateHtmlReport,
  type ReportInput,
  type ReportSummaryRow,
} from '../src/lib/benchmark/report';
import type { BenchmarkRecord } from '../src/lib/benchmark/types';

function makeRecord(id: string): BenchmarkRecord {
  return {
    schema: 'tamias.benchmark.v1',
    id,
    profileId: 'profile-1',
    datasetName: 'liver',
    task: 'segmentation',
    model: { name: 'UNet', version: '1.0.0', sha256: 'abc' },
    case: { caseId: `case-${id}`, imageName: `img-${id}.nii` },
    runtime: { provider: 'webgpu', inferMs: 120, totalMs: 200 },
    segmentation: [],
    createdAt: '2026-07-12T00:00:00.000Z',
    appVersion: '0.10.15',
  };
}

const baseRow: ReportSummaryRow = {
  modelName: 'LiverNet',
  modelVersion: '2.1.0',
  cases: 3,
  meanDice: 0.912,
  meanIou: 0.845,
  meanHd95Mm: 4.25,
  meanAssdMm: 1.1,
  meanInferMs: 137.4,
};

describe('escapeHtml', () => {
  it('escapes the five HTML-significant characters', () => {
    expect(escapeHtml('<script>')).toBe('&lt;script&gt;');
    expect(escapeHtml('a & b')).toBe('a &amp; b');
    expect(escapeHtml('"x"')).toBe('&quot;x&quot;');
    expect(escapeHtml("it's")).toBe('it&#39;s');
    expect(escapeHtml('5 > 3 < 4')).toBe('5 &gt; 3 &lt; 4');
  });

  it('escapes ampersand first so entities are not double-broken', () => {
    // '<' must become '&lt;', not '&amp;lt;'.
    expect(escapeHtml('<')).toBe('&lt;');
    expect(escapeHtml('&<')).toBe('&amp;&lt;');
  });

  it('leaves plain text untouched', () => {
    expect(escapeHtml('plain text 123')).toBe('plain text 123');
  });
});

describe('generateHtmlReport', () => {
  const input: ReportInput = {
    profileName: 'Radiology QA',
    generatedAt: '2026-07-12T10:30:00.000Z',
    records: [makeRecord('a'), makeRecord('b')],
    summary: [baseRow],
  };

  it('emits a standalone document with doctype and title', () => {
    const html = generateHtmlReport(input);
    expect(html).toContain('<!DOCTYPE html>');
    expect(html).toContain('</html>');
    // No external references.
    expect(html).not.toContain('http://');
    expect(html).not.toContain('https://');
    expect(html).not.toContain('src=');
  });

  it('includes the model name and a formatted dice value', () => {
    const html = generateHtmlReport(input);
    expect(html).toContain('LiverNet');
    expect(html).toContain('2.1.0');
    // meanDice 0.912 -> toFixed(3).
    expect(html).toContain('0.912');
    // meanHd95Mm 4.25 -> toFixed(2).
    expect(html).toContain('4.25');
  });

  it('reports the run count from records length', () => {
    const html = generateHtmlReport(input);
    expect(html).toContain('Runs: 2');
  });

  it('escapes a malicious profileName', () => {
    const evil = generateHtmlReport({ ...input, profileName: '<script>alert(1)</script>' });
    expect(evil).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(evil).not.toContain('<script>alert(1)</script>');
  });

  it('renders a placeholder row when there are no summary rows', () => {
    const html = generateHtmlReport({ ...input, summary: [] });
    expect(html).toContain('No summary rows.');
    expect(html).toContain('Runs: 2');
  });

  it('formats non-finite metrics as an em dash', () => {
    const nanRow: ReportSummaryRow = { ...baseRow, meanDice: NaN, meanHd95Mm: Infinity };
    const html = generateHtmlReport({ ...input, summary: [nanRow] });
    expect(html).toContain('—');
  });

  it('includes the RUO disclaimer footer', () => {
    const html = generateHtmlReport(input);
    expect(html).toContain('Research Use Only');
  });
});

describe('generateHtmlReport: plan sections', () => {
  const seg = (dice: number, hd95Mm: number) => ({
    label: 1, dice, iou: dice, precision: 1, recall: 1, f1: dice, tp: 1, fp: 0, fn: 0, refVoxels: 1, predVoxels: 1,
    volumeDiffMl: 0.25, volumetricSimilarity: 1, hd95Mm, assdMm: 1,
  });
  const segRecord: BenchmarkRecord = { ...makeRecord('s1'), segmentation: [seg(0.875, 3.5)] };
  const clsRecord: BenchmarkRecord = {
    ...makeRecord('c1'),
    task: 'classification',
    datasetName: 'cxr',
    classification: {
      threshold: 0.5, tp: 3, fp: 1, tn: 4, fn: 2, sensitivity: 0.6, specificity: 0.8, ppv: 0.75, npv: 0.667,
      accuracy: 0.7, f1: 0.667, auroc: 0.82, auprc: 0.79, brier: 0.18, ece: 0.07, n: 10, positives: 5,
    },
    classificationCases: [{ caseId: 'x<1>', label: 1, score: 0.91 }],
  };
  const full = (extra: Partial<ReportInput>) =>
    generateHtmlReport({
      profileName: 'p',
      generatedAt: '2026-12-07T00:00:00Z',
      records: [segRecord, clsRecord],
      summary: [baseRow],
      ...extra,
    });
  const stage = (totalMs: number) => ({
    readMs: NaN, preprocessMs: NaN, loadMs: 100, inferMs: 800, postprocessMs: NaN, renderMs: 30, totalMs,
  });

  it('adds model metadata, data summary, classification runs, case-level outputs and runtime', () => {
    const html = full({
      models: [
        {
          schema: 'tamias.modelrecord.v1', name: 'LiverNet', task: 'segmentation', version: '2.1.0', licence: 'MIT',
          modality: 'CT', sha256: 'f'.repeat(64), onnx: { opset: 17, opsets: [], inputs: [], outputs: [], structureOk: true },
          runtime: {
            wasm: 'ok', webgpu: 'warn', cpuFallbackOps: [], precision: 'inputs float32', quantized: false,
            volumePipelineFits: true, normalisation: '', notes: [],
          },
          addedAt: '', generatedAt: '', missing: [],
        },
      ],
      dataset: {
        schema: 'tamias.dicomdataset.v1', builtAt: '2026-12-07', derivedObjects: 1, skipped: {},
        manifest: {
          schema: 'tamias.dataset.v1', name: 'chest', task: 'segmentation',
          cases: [
            {
              caseId: 's-1', imageName: 's-1', groundTruthAvailable: true, modality: 'CT', studyDate: '20240101',
              sliceThicknessMm: 1, deidentification: { status: 'de-identified', identifyingFields: [] },
            },
            { caseId: 's-2', imageName: 's-2', groundTruthAvailable: false, modality: 'CT', studyDate: '20240301', sliceThicknessMm: 3 },
          ],
        },
      },
      runtime: [
        {
          model: 'LiverNet 2.1.0', environment: 'Chrome 131, Linux, wasm', runs: 4, failures: 1, failureRate: 0.25,
          median: stage(1000), p95: stage(1500), peakHeapMb: NaN, errors: [],
        },
      ],
      environment: [['Browser', 'Chrome 131']],
      caseLevel: true,
    });
    for (const heading of ['Models', 'Data', 'Classification runs', 'Case-level outputs', 'Runtime and environment']) {
      expect(html).toContain(`<h2>${heading}</h2>`);
    }
    expect(html).toContain('<td><code>ffffffffffffffff</code></td>');
    expect(html).toContain('<td>2024-01 to 2024-03</td>');
    expect(html).not.toContain('20240101');
    expect(html).toContain('<td>1 to 3</td>');
    expect(html).toContain('<td>0.820</td>');
    expect(html).toContain('<td>0.875</td><td>0.875</td><td>3.50</td>');
    expect(html).toContain('x&lt;1&gt;');
    expect(html).toContain('<td>1 (25%)</td>');
    expect(html).toContain('<td>Chrome 131</td>');
    expect(html).toContain('@media print');
  });

  it('shows full study dates only when asked to', () => {
    const dataset = {
      schema: 'tamias.dicomdataset.v1' as const, builtAt: '2026-12-07', derivedObjects: 0, skipped: {},
      manifest: {
        schema: 'tamias.dataset.v1' as const, name: 'chest', task: 'segmentation' as const,
        cases: [{ caseId: 's-1', imageName: 's-1', groundTruthAvailable: true, studyDate: '20240101' }],
      },
    };
    expect(full({ dataset })).toContain('<td>2024-01 to 2024-01</td>');
    expect(full({ dataset, fullStudyDates: true })).toContain('<td>20240101 to 20240101</td>');
  });

  it('leaves the sections out when not asked for', () => {
    const html = full({});
    expect(html).not.toContain('<h2>Models</h2>');
    expect(html).not.toContain('<h2>Case-level outputs</h2>');
    expect(html).not.toContain('<h2>Runtime and environment</h2>');
    expect(html).toContain('<h2>Classification runs</h2>');
  });
});
