/**
 * "Download a template" files and "Try with example data" loaders for empty
 * states (UX spec §8.1). A template carries the file format, so empty-state
 * copy never has to name a format id or a repository path. Each template is
 * read back by its importer in tests/templates.test.ts.
 *
 * The examples are the files under examples/, bundled with the app and
 * loaded on demand as same-origin chunks: no network host, works offline.
 */

import { monitorRecordsToCsv, parseMonitorFile } from '../monitor/schema';

export interface TemplateFile {
  name: string;
  text: string;
  /** MIME type for the download. */
  type: string;
}

const csv = (name: string, lines: string[]): TemplateFile => ({
  name,
  text: `${lines.join('\n')}\n`,
  type: 'text/csv',
});

/** Segmentation scores computed elsewhere: one row per case and model. */
export const RESULTS_TEMPLATE = csv('tamias-results-template.csv', [
  'caseId,model,dice,iou,hd95,assd',
  'case001,ModelA,0.91,0.83,3.4,0.9',
  'case001,ModelB,0.74,0.60,7.1,2.2',
  'case002,ModelA,0.88,0.79,4.1,1.1',
  'case002,ModelB,0.69,0.53,9.0,3.0',
]);

/** One classifier: label (0 or 1) and score per case. */
export const LABELS_TEMPLATE = csv('tamias-labels-template.csv', [
  'caseId,patientId,label,score',
  'case001,P001,1,0.91',
  'case002,P002,0,0.12',
  'case003,P003,1,0.67',
  'case004,P004,0,0.35',
]);

/** Two classifiers' probabilities on the same cases. */
export const PROBABILITIES_TEMPLATE = csv('tamias-probabilities-template.csv', [
  'caseId,patientId,label,scoreA,scoreB',
  'case001,P001,1,0.91,0.62',
  'case002,P002,0,0.12,0.40',
  'case003,P003,1,0.67,0.71',
  'case004,P004,0,0.35,0.22',
]);

/** Detection boxes; the same layout serves predictions (with score) and references. */
export const DETECTION_TEMPLATE: TemplateFile = {
  name: 'tamias-detection-template.json',
  text: `${JSON.stringify(
    [
      { caseId: 'case001', x: 120, y: 84, w: 32, h: 28, score: 0.93 },
      { caseId: 'case001', x: 300, y: 210, w: 18, h: 20, score: 0.41 },
      { caseId: 'case002', x: 64, y: 150, w: 40, h: 36, score: 0.77 },
    ],
    null,
    2
  )}\n`,
  type: 'application/json',
};

/** Foundation encoders: image file name (path inside the folder) and class. */
export const FOUNDATION_LABELS_TEMPLATE = csv('tamias-image-labels-template.csv', [
  'file,label',
  'image_001.png,normal',
  'image_002.png,abnormal',
  'image_003.png,normal',
]);

/** Foundation VLMs: a question set; options are separated by "|". */
export const FOUNDATION_QUESTIONS_TEMPLATE = csv('tamias-questions-template.csv', [
  'image,question,answer,options',
  'image_001.png,Is there a pleural effusion?,no,yes|no',
  'image_002.png,Which side is the effusion on?,left,left|right|both',
  'image_003.png,Describe the main finding.,consolidation,',
]);

/** The bundled monitoring sample (200 synthetic exams). */
export async function exampleMonitoringFile(): Promise<{ name: string; text: string }> {
  const m = await import('../../../examples/monitoring/sample.ndjson?raw');
  return { name: 'sample.ndjson', text: m.default };
}

/** The bundled agent work-up traces (one model, two cases, four conditions). */
export async function exampleTraceFile(): Promise<{ name: string; text: string }> {
  const m = await import('../../../examples/traces/pe-workup.json?raw');
  return { name: 'pe-workup.json', text: m.default };
}

/** Monitoring CSV with every column, filled from the first three sample exams. */
export async function monitoringTemplate(): Promise<TemplateFile> {
  const sample = await exampleMonitoringFile();
  const { records } = parseMonitorFile(sample.name, sample.text);
  return {
    name: 'tamias-monitoring-template.csv',
    text: monitorRecordsToCsv(records.slice(0, 3)),
    type: 'text/csv',
  };
}

/** One complete trace from the bundled example. */
export async function traceTemplate(): Promise<TemplateFile> {
  const example = JSON.parse((await exampleTraceFile()).text) as {
    schema: string;
    traces: unknown[];
  };
  return {
    name: 'tamias-trace-template.json',
    text: `${JSON.stringify({ schema: example.schema, traces: example.traces.slice(0, 1) }, null, 2)}\n`,
    type: 'application/json',
  };
}
