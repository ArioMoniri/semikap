import type { BenchmarkRecord } from './types';
import { casePairing } from '../eval/compare-records';

/**
 * Per-case completeness flags: whether the record carries an AI result,
 * DICOM/exam metadata, and a reference/ground-truth, plus whether all three are present.
 */
export interface CaseCompleteness {
  caseId: string;
  hasAiResult: boolean;
  hasDicomMeta: boolean;
  hasReference: boolean;
  complete: boolean;
}

/**
 * Aggregate completeness counts over the distinct cases of a set of benchmark
 * records (a case scored by three models counts once; it has a flag when any of
 * its records has it), including the fraction of cases that are fully complete
 * (0 when there are no records).
 */
export interface CompletenessSummary {
  /** Distinct cases (same as `cases`). */
  total: number;
  /** Distinct cases. */
  cases: number;
  /** Records (one per model and case, or per classification run). */
  records: number;
  /** Distinct models. */
  models: number;
  withAiResult: number;
  withDicomMeta: number;
  withReference: number;
  complete: number;
  completeFraction: number;
}

/**
 * Assess a single benchmark record's AI-result / metadata / reference presence.
 * The per-case labels of a classification run are its reference.
 */
export function recordCompleteness(r: BenchmarkRecord): CaseCompleteness {
  const hasAiResult = !!(r.segmentation?.length || r.classification || r.foundation || r.case.aiResult);
  const hasDicomMeta = !!r.case.meta;
  const hasReference = !!(r.case.referenceName || r.case.referenceResult || r.classificationCases?.length);
  return {
    caseId: r.case.caseId,
    hasAiResult,
    hasDicomMeta,
    hasReference,
    complete: hasAiResult && hasDicomMeta && hasReference,
  };
}

/** Compute per-case completeness rows and an aggregate summary for a set of records. */
export function summarizeCompleteness(
  records: BenchmarkRecord[],
): { rows: CaseCompleteness[]; summary: CompletenessSummary } {
  const rows = records.map(recordCompleteness);
  // Merge flags per distinct case: a case is counted once whatever the number of
  // models (or runs) that scored it. Classification runs contribute their cases.
  const byCase = new Map<string, { ai: boolean; meta: boolean; ref: boolean }>();
  // Cases keyed as the paired tests key them: siteA's and siteB's case001 are two.
  const keyOf = casePairing(records);
  records.forEach((r, i) => {
    const row = rows[i]!;
    const ids = (r.classificationCases?.length ? r.classificationCases.map((c) => c.caseId) : [r.case.caseId]).map((id) => keyOf(r, id));
    for (const id of ids) {
      const prev = byCase.get(id) ?? { ai: false, meta: false, ref: false };
      byCase.set(id, {
        ai: prev.ai || row.hasAiResult,
        meta: prev.meta || row.hasDicomMeta,
        ref: prev.ref || row.hasReference,
      });
    }
  });
  const total = byCase.size;
  let withAiResult = 0;
  let withDicomMeta = 0;
  let withReference = 0;
  let complete = 0;
  for (const c of byCase.values()) {
    if (c.ai) withAiResult++;
    if (c.meta) withDicomMeta++;
    if (c.ref) withReference++;
    if (c.ai && c.meta && c.ref) complete++;
  }
  const summary: CompletenessSummary = {
    total,
    cases: total,
    records: records.length,
    models: new Set(records.map((r) => `${r.model.name}@${r.model.version}`)).size,
    withAiResult,
    withDicomMeta,
    withReference,
    complete,
    completeFraction: total === 0 ? 0 : complete / total,
  };
  return { rows, summary };
}

/** "80 have an AI result", "1 has …", "none have …". */
function haveCount(n: number, what: string): string {
  return `${n === 0 ? 'none' : n.toLocaleString('en')} ${n === 1 ? 'has' : 'have'} ${what}`;
}

/** How many cases carry each part: "80 have an AI result, 80 have a reference and none have DICOM metadata". */
export function completenessSentence(s: CompletenessSummary): string {
  return `${haveCount(s.withAiResult, 'an AI result')}, ${haveCount(s.withReference, 'a reference')} and ${haveCount(s.withDicomMeta, 'DICOM metadata')}`;
}
