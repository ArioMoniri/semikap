/**
 * The example results files in examples/results/, bundled with the app so a
 * "Load example" button works offline. They go through the same import path as
 * a user's file (`parseSegResultsFile` / `parseClsResultsFile`).
 *
 * Both are synthetic (seed 42): 24 CT cases from 18 patients scored by two
 * segmentation models, and 80 cases from 64 patients with two classifiers'
 * scores. Reference statistics for them are in docs/EVALUATION.md.
 */

import segmentationCsv from '../../../examples/results/segmentation-results.csv?raw';
import classificationCsv from '../../../examples/results/classification-results.csv?raw';

export type ExampleResultsKind = 'segmentation' | 'classification';

const FILES: Record<ExampleResultsKind, { name: string; text: string }> = {
  segmentation: { name: 'segmentation-results.csv', text: segmentationCsv },
  classification: { name: 'classification-results.csv', text: classificationCsv },
};

/** The example file as name + bytes, ready for the importers. */
export function exampleResultsFile(kind: ExampleResultsKind): { name: string; bytes: Uint8Array } {
  const f = FILES[kind];
  return { name: f.name, bytes: new TextEncoder().encode(f.text) };
}
