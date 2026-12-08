/**
 * Counts of stored benchmark records per task, so every view describes the
 * same records the same way ("2 classification runs; no segmentation runs yet"
 * instead of "2 records" next to "No scored runs yet").
 *
 * A segmentation run is one model scored on one case; a classification run is
 * one model's scores over a dataset (its cases are in `classificationCases`).
 */

import type { BenchmarkRecord } from './types';
import { caseCount } from '../eval/compare-records';
import { count } from '../ui/format';

export interface TaskCounts {
  /** Records of this task. */
  runs: number;
  /** Distinct models (`name@version`). */
  models: number;
  /**
   * Distinct cases (for classification runs, the cases inside the runs),
   * counted as the paired tests key them: two files that share case ids
   * (siteA.csv and siteB.csv) count both (casePairing).
   */
  cases: number;
}

export interface TaskSummary {
  segmentation: TaskCounts;
  classification: TaskCounts;
  /** Foundation-model records (embedding, world-model, VLM). */
  foundation: TaskCounts;
  /** Other tasks (detection …). */
  other: TaskCounts;
  /** All records. */
  total: number;
  /** One sentence for the UI, e.g. "2 classification runs (2 models, 80 cases); no segmentation runs yet." */
  sentence: string;
}

type Bucket = keyof Omit<TaskSummary, 'total' | 'sentence'>;

function bucketOf(r: BenchmarkRecord): Bucket {
  if (r.foundation || r.task === 'embedding' || r.task === 'world-model' || r.task === 'vlm') return 'foundation';
  if (r.task === 'segmentation') return 'segmentation';
  if (r.task === 'classification') return 'classification';
  return 'other';
}

function phrase(c: TaskCounts, task: string): string {
  return `${count(c.runs, `${task} run`)} (${count(c.models, 'model')}, ${count(c.cases, 'case')})`;
}

/** Per-task counts and a sentence describing them. */
export function summarizeByTask(records: readonly BenchmarkRecord[]): TaskSummary {
  const acc: Record<Bucket, { records: BenchmarkRecord[]; models: Set<string> }> = {
    segmentation: { records: [], models: new Set() },
    classification: { records: [], models: new Set() },
    foundation: { records: [], models: new Set() },
    other: { records: [], models: new Set() },
  };
  for (const r of records) {
    const b = acc[bucketOf(r)];
    b.records.push(r);
    b.models.add(`${r.model.name}@${r.model.version}`);
  }
  const counts = (k: Bucket): TaskCounts => ({
    runs: acc[k].records.length,
    models: acc[k].models.size,
    cases: caseCount(acc[k].records),
  });
  const seg = counts('segmentation');
  const cls = counts('classification');
  const fnd = counts('foundation');
  const oth = counts('other');
  const parts: string[] = [];
  if (seg.runs > 0) parts.push(phrase(seg, 'segmentation'));
  if (cls.runs > 0) parts.push(phrase(cls, 'classification'));
  if (fnd.runs > 0) parts.push(phrase(fnd, 'foundation-model'));
  if (oth.runs > 0) parts.push(phrase(oth, 'other'));
  let sentence: string;
  if (parts.length === 0) sentence = 'No runs yet.';
  else {
    const missing = [seg.runs === 0 ? 'segmentation' : null, cls.runs === 0 ? 'classification' : null].filter(Boolean);
    sentence = `${parts.join('; ')}${missing.length ? `; no ${missing.join(' or ')} runs yet` : ''}.`;
  }
  return { segmentation: seg, classification: cls, foundation: fnd, other: oth, total: records.length, sentence };
}
