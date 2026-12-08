/**
 * "Try with example data" for results: the bundled segmentation results
 * (lib/benchmark/example-results.ts, two made-up models on 24 cases) go
 * through the normal import path into the profile's stored results. Record
 * ids are stable per row, so loading the example again adds nothing. Works
 * offline: the file is part of the app.
 */

import { exampleResultsFile } from './example-results';
import { parseSegResultsFile } from '../stats/results-import';
import { segRowsToRecords } from './import-records';
import { appendRecords, listRecords } from './store';
import type { BenchmarkRecord } from './types';
import { onlyNew } from '../ui/templates';
import { useBenchmarkStore } from '../state/benchmarkStore';
import { recordModelKey } from '../eval/compare-records';

export interface LoadedExample {
  /** The dataset name the results are stored under (the file's name). */
  dataset: string;
  /** Model ids (`name@version`), in the file's order. */
  models: string[];
  records: BenchmarkRecord[];
}

export async function addExampleResults(profileId: string | null): Promise<LoadedExample> {
  if (!profileId) throw new Error('No workspace profile is open. Choose one in the profile menu, then try again.');
  const f = exampleResultsFile('segmentation');
  const rows = await parseSegResultsFile(f.name, f.bytes);
  const recs = segRowsToRecords(rows, {
    profileId,
    appVersion: __APP_VERSION__,
    datasetName: f.name,
    createdAt: new Date().toISOString(),
  });
  // What is stored and what is on screen, so a slow first read cannot drop the example.
  const shown = useBenchmarkStore.getState().records;
  const stored = await listRecords(profileId);
  const fresh = onlyNew([...stored, ...shown], recs);
  await appendRecords(profileId, fresh);
  const byId = new Map([...stored, ...useBenchmarkStore.getState().records].map((r) => [r.id, r]));
  for (const r of fresh) byId.set(r.id, r);
  if (useBenchmarkStore.getState().currentProfileId === profileId) useBenchmarkStore.getState().setRecords([...byId.values()]);
  return { dataset: f.name, models: [...new Set(recs.map(recordModelKey))], records: recs };
}
