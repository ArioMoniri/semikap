/**
 * Counts of stored benchmark records per task, so every view describes the
 * same records the same way ("2 classification runs; no segmentation runs yet"
 * instead of "2 records" next to "No scored runs yet").
 *
 * A segmentation run is one model scored on one case; a classification run is
 * one model's scores over a dataset (its cases are in `classificationCases`).
 */

import type { BenchmarkRecord } from './types';

export interface TaskCounts {
  /** Records of this task. */
  runs: number;
  /** Distinct models (`name@version`). */
  models: number;
  /** Distinct case ids (for classification runs, the cases inside the runs). */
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

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

function phrase(c: TaskCounts, task: string): string {
  return `${plural(c.runs, `${task} run`)} (${plural(c.models, 'model')}, ${plural(c.cases, 'case')})`;
}

/** Per-task counts and a sentence describing them. */
export function summarizeByTask(records: readonly BenchmarkRecord[]): TaskSummary {
  const acc: Record<Bucket, { runs: number; models: Set<string>; cases: Set<string> }> = {
    segmentation: { runs: 0, models: new Set(), cases: new Set() },
    classification: { runs: 0, models: new Set(), cases: new Set() },
    foundation: { runs: 0, models: new Set(), cases: new Set() },
    other: { runs: 0, models: new Set(), cases: new Set() },
  };
  for (const r of records) {
    const b = acc[bucketOf(r)];
    b.runs++;
    b.models.add(`${r.model.name}@${r.model.version}`);
    if (r.classificationCases?.length) for (const c of r.classificationCases) b.cases.add(c.caseId);
    else b.cases.add(r.case.caseId);
  }
  const counts = (k: Bucket): TaskCounts => ({ runs: acc[k].runs, models: acc[k].models.size, cases: acc[k].cases.size });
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
