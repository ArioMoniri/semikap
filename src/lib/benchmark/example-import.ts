/**
 * "Try with example data" for results: the bundled segmentation results
 * (lib/benchmark/example-results.ts, two made-up models on 24 cases) go
 * through the normal import path into the profile's stored results. Record
 * ids are fixed per row (import id `example`), so loading the example again adds nothing. Works
 * offline: the file is part of the app. A model and case already stored from
 * the example (under any id, including ids from before they were unique) are
 * not added again.
 */

import { exampleResultsFile } from './example-results';
import { parseSegResultsFile } from '../stats/results-import';
import { segRowsToRecords } from './import-records';
import { appendRecords, listRecords } from './store';
import type { BenchmarkRecord } from './types';
import { onlyNew } from '../ui/templates';
import { useBenchmarkStore } from '../state/benchmarkStore';
import { recordModelKey } from '../eval/compare-records';
import { resultSetKey } from './result-sets';
import { EXAMPLE_DATASET_CASE } from '../datasets/store';

export interface LoadedExample {
  /** The example's result set (lib/benchmark/result-sets.ts), as step 2 chooses it. */
  dataset: string;
  /** Model ids (`name@version`), in the file's order. */
  models: string[];
  records: BenchmarkRecord[];
}

const EXAMPLE_IMPORT = 'example';
/** The 24-case example's result set key, as a fresh copy is stored (`resultSetKey`). */
export const EXAMPLE_RESULT_SET = `import:${EXAMPLE_IMPORT}`;

export async function addExampleResults(profileId: string | null): Promise<LoadedExample> {
  return importExample(profileId, exampleResultsFile('segmentation'), EXAMPLE_IMPORT);
}

/**
 * Example results for Library's example set (the real chest CT that ships
 * with the app, one case): the two example models' scores on that case, made up like the
 * rest. One case is too few for a verdict; it shows the steps end to end.
 */
export async function addExampleDatasetResults(profileId: string | null): Promise<LoadedExample> {
  const text = ['caseId,model,dice,iou,hd95,assd', `${EXAMPLE_DATASET_CASE},nnUNet-3d,0.871,0.771,7.90,1.10`, `${EXAMPLE_DATASET_CASE},UNet-baseline,0.842,0.727,9.40,1.40`, ''].join('\n');
  return importExample(profileId, { name: 'example-ct-results.csv', bytes: new TextEncoder().encode(text) }, 'example-ct');
}

async function importExample(profileId: string | null, f: { name: string; bytes: Uint8Array }, importId: string): Promise<LoadedExample> {
  if (!profileId) throw new Error('No workspace profile is open. Choose one in the profile menu, then try again.');
  const rows = await parseSegResultsFile(f.name, f.bytes);
  const recs = segRowsToRecords(rows, {
    profileId,
    appVersion: __APP_VERSION__,
    datasetName: f.name,
    createdAt: new Date().toISOString(),
    importId,
  });
  // What is stored and what is on screen, so a slow first read cannot drop the example.
  const shown = useBenchmarkStore.getState().records;
  const stored = await listRecords(profileId);
  const row = (r: BenchmarkRecord) => `${r.datasetName}\u0000${recordModelKey(r)}\u0000${r.case.caseId}`;
  const present = new Set([...stored, ...shown].filter((r) => r.datasetName === f.name).map(row));
  const fresh = onlyNew([...stored, ...shown], recs).filter((r) => !present.has(row(r)));
  await appendRecords(profileId, fresh);
  const byId = new Map([...stored, ...useBenchmarkStore.getState().records].map((r) => [r.id, r]));
  for (const r of fresh) byId.set(r.id, r);
  if (useBenchmarkStore.getState().currentProfileId === profileId) useBenchmarkStore.getState().setRecords([...byId.values()]);
  // The set the example is stored in: an earlier copy's (any id format), else this one.
  const first = recs[0]!;
  const held = [...stored, ...shown, ...fresh].find((r) => r.datasetName === f.name && row(r) === row(first)) ?? first;
  return { dataset: resultSetKey(held), models: [...new Set(recs.map(recordModelKey))], records: recs };
}
