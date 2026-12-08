/**
 * Every "Download a template" file goes through the importer it is for, so a
 * template can never drift from the format the app reads. The bundled example
 * loaders return the files under examples/ unchanged.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseClsResultsFile, parseSegResultsFile } from '../src/lib/stats/results-import';
import { parseLabelFile } from '../src/lib/datasets/labels';
import { parseBoxesJson } from '../src/lib/datasets/boxes';
import { parseImageLabels, parseObjectAnnotations, parseVqaCsv } from '../src/lib/foundation/dataset';
import { parseMonitorFile } from '../src/lib/monitor/schema';
import { parseTraceFile } from '../src/lib/eval/trace-schema';
import { parseDatasetManifest } from '../src/lib/datasets/manifest';
import {
  DATASET_MANIFEST_TEMPLATE,
  DETECTION_TEMPLATE,
  FOUNDATION_LABELS_TEMPLATE,
  FOUNDATION_QUESTIONS_TEMPLATE,
  LABELS_TEMPLATE,
  OBJECTS_TEMPLATE,
  PROBABILITIES_TEMPLATE,
  failureMessage,
  onlyNew,
  RESULTS_TEMPLATE,
  exampleMonitoringFile,
  exampleTraceFile,
  monitoringTemplate,
  traceTemplate,
} from '../src/lib/ui/templates';

const bytes = (t: string) => new TextEncoder().encode(t);

describe('templates parse with their importers', () => {
  it('segmentation results', async () => {
    const rows = await parseSegResultsFile(RESULTS_TEMPLATE.name, bytes(RESULTS_TEMPLATE.text));
    expect(rows.length).toBeGreaterThanOrEqual(4);
    expect(new Set(rows.map((r) => r.model)).size).toBe(2);
  });

  it('classification labels and scores', async () => {
    const rows = await parseLabelFile(LABELS_TEMPLATE.name, bytes(LABELS_TEMPLATE.text));
    expect(rows.length).toBeGreaterThanOrEqual(4);
    expect(new Set(rows.map((r) => r.label))).toEqual(new Set([0, 1]));
  });

  it('per-case probabilities of two models', async () => {
    const rows = await parseClsResultsFile(
      PROBABILITIES_TEMPLATE.name,
      bytes(PROBABILITIES_TEMPLATE.text)
    );
    expect(rows.length).toBeGreaterThanOrEqual(4);
    expect(
      rows.every((r) => r.scoreA >= 0 && r.scoreA <= 1 && r.scoreB >= 0 && r.scoreB <= 1)
    ).toBe(true);
  });

  it('detection boxes', () => {
    const boxes = parseBoxesJson(DETECTION_TEMPLATE.text);
    expect(boxes.length).toBeGreaterThanOrEqual(2);
    expect(DETECTION_TEMPLATE.name.endsWith('.json')).toBe(true);
  });

  it('a dataset manifest', () => {
    const m = parseDatasetManifest(JSON.parse(DATASET_MANIFEST_TEMPLATE.text));
    expect(m.cases).toHaveLength(2);
    expect(m.cases.filter((c) => c.groundTruthAvailable)).toHaveLength(1);
  });

  it('foundation labels and questions', () => {
    expect(parseImageLabels(FOUNDATION_LABELS_TEMPLATE.text).size).toBeGreaterThanOrEqual(2);
    expect(parseVqaCsv(FOUNDATION_QUESTIONS_TEMPLATE.text).length).toBeGreaterThanOrEqual(2);
  });

  it('objects per image for the hallucination benchmark', () => {
    const a = parseObjectAnnotations(OBJECTS_TEMPLATE.text, OBJECTS_TEMPLATE.name);
    expect(a.length).toBeGreaterThanOrEqual(2);
    expect(a.some((x) => x.objects.length >= 2)).toBe(true);
  });

  it('monitoring records, built from the bundled sample', async () => {
    const t = await monitoringTemplate();
    expect(t.name.endsWith('.csv')).toBe(true);
    const res = parseMonitorFile(t.name, t.text);
    expect(res.errors).toEqual([]);
    expect(res.records).toHaveLength(3);
  });

  it('agent traces, built from the bundled example', async () => {
    const t = await traceTemplate();
    const traces = parseTraceFile(t.text);
    expect(traces).toHaveLength(1);
  });

  it('templates name no repository path', async () => {
    const all = [
      RESULTS_TEMPLATE,
      LABELS_TEMPLATE,
      PROBABILITIES_TEMPLATE,
      DETECTION_TEMPLATE,
      FOUNDATION_LABELS_TEMPLATE,
      FOUNDATION_QUESTIONS_TEMPLATE,
      OBJECTS_TEMPLATE,
      await monitoringTemplate(),
      await traceTemplate(),
    ];
    for (const t of all) {
      expect(t.name).toMatch(/^tamias-[a-z-]+-template\.(csv|json)$/);
      expect(t.text).not.toContain('examples/');
    }
  });
});

describe('bundled examples', () => {
  it('monitoring sample is the file in examples/', async () => {
    const f = await exampleMonitoringFile();
    expect(f.text).toBe(readFileSync('examples/monitoring/sample.ndjson', 'utf8'));
    expect(parseMonitorFile(f.name, f.text).records).toHaveLength(200);
  });

  it('trace example is the file in examples/', async () => {
    const f = await exampleTraceFile();
    expect(f.text).toBe(readFileSync('examples/traces/pe-workup.json', 'utf8'));
    expect(parseTraceFile(f.text)).toHaveLength(8);
  });
});

describe('loading an example', () => {
  it('appends only what is not there yet, so a second load changes nothing', () => {
    const have = [{ id: 'a' }, { id: 'b' }];
    expect(onlyNew(have, [{ id: 'b' }, { id: 'c' }])).toEqual([{ id: 'c' }]);
    expect(onlyNew(have, have)).toEqual([]);
    // Duplicates inside the incoming list collapse too.
    expect(onlyNew([], [{ id: 'x' }, { id: 'x' }])).toEqual([{ id: 'x' }]);
  });

  it('says what failed and why, in one sentence', () => {
    expect(failureMessage('load the example', new Error('Storage is full.'))).toBe(
      'Could not load the example: Storage is full.'
    );
    expect(failureMessage('download the template', 'nope')).toBe(
      'Could not download the template: nope'
    );
    expect(failureMessage('load the example', new Error(''))).toBe('Could not load the example.');
  });
});
