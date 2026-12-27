import type { BenchmarkRecord } from './types';
import { wilsonInterval } from '../stats/proportions';

/**
 * A single AI-vs-reference outcome pair for one case.
 */
export interface ConcordancePair {
  caseId: string;
  aiResult: string;
  referenceResult: string;
}

/**
 * Aggregate concordance statistics with a Wilson 95% confidence interval.
 */
export interface ConcordanceResult {
  total: number;
  concordant: number;
  discordant: number;
  rate: number;
  ciLow: number;
  ciHigh: number;
  discordantCaseIds: string[];
}

// The Wilson interval moved to the stats library (#258); re-exported so callers keep working.
export { wilsonInterval };

/**
 * computeConcordance — count case-sensitive (trimmed) AI/reference agreement
 * and return the concordance rate with a Wilson score 95% CI (zeros if empty).
 */
export function computeConcordance(pairs: ConcordancePair[]): ConcordanceResult {
  const total = pairs.length;
  const discordantCaseIds: string[] = [];
  let concordant = 0;
  for (let i = 0; i < total; i++) {
    const p = pairs[i]!;
    if (p.aiResult.trim() === p.referenceResult.trim()) {
      concordant += 1;
    } else {
      discordantCaseIds.push(p.caseId);
    }
  }
  const discordant = total - concordant;
  if (total === 0) {
    return { total: 0, concordant: 0, discordant: 0, rate: 0, ciLow: 0, ciHigh: 0, discordantCaseIds };
  }
  const rate = concordant / total;
  const ci = wilsonInterval(concordant, total);
  return { total, concordant, discordant, rate, ciLow: ci.low, ciHigh: ci.high, discordantCaseIds };
}

/**
 * concordanceFromRecords — derive concordance from benchmark records that carry
 * both a defined `case.aiResult` and `case.referenceResult`.
 */
export function concordanceFromRecords(records: BenchmarkRecord[]): ConcordanceResult {
  const pairs: ConcordancePair[] = [];
  for (let i = 0; i < records.length; i++) {
    const r = records[i]!;
    const ai = r.case.aiResult;
    const ref = r.case.referenceResult;
    if (ai !== undefined && ref !== undefined) {
      pairs.push({ caseId: r.case.caseId, aiResult: ai, referenceResult: ref });
    }
  }
  return computeConcordance(pairs);
}
