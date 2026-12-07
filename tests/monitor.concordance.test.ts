/**
 * Monitoring concordance. Reference values: statsmodels 0.15.0
 * (`cohens_kappa`, `proportion_confint(method="wilson")`), scratch ref1.py.
 */
import { describe, expect, it } from 'vitest';
import {
  binaryPairs,
  cohenKappa,
  concordanceSeries,
  monitorConcordance,
  ordinalAgreement,
  periodKey,
  weightedKappa,
} from '../src/lib/monitor/concordance';
import type { MonitorRecord } from '../src/lib/monitor/schema';

const AI = [1, 1, 0, 0, 1, 0, 1, 0, 0, 0, 1, 1, 0, 0, 0, 1, 0, 0, 0, 0];
const REP = [1, 1, 0, 0, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 0, 0, 0, 0, 0, 1];

function rec(i: number, ai: string, read: string | undefined, date = '2024-01-10', extra: Partial<MonitorRecord> = {}): MonitorRecord {
  return {
    schema: 'tamias.monitor.v1',
    examId: `exam-${String(i).padStart(6, '0')}`,
    examDateTime: date,
    ai: { modelId: 'm', modelVersion: '1', result: ai as MonitorRecord['ai']['result'] },
    ...(read !== undefined ? { read: { result: read as 'positive', source: 'report-rules' as const } } : {}),
    ...extra,
  };
}

const VEC = AI.map((a, i) => rec(i, a ? 'positive' : 'negative', REP[i] ? 'positive' : 'negative'));

describe('kappa family', () => {
  it("Cohen's kappa, its SE and 95% CI match statsmodels", () => {
    const k = cohenKappa([
      [5, 2],
      [2, 11],
    ]);
    expect(k.kappa).toBeCloseTo(0.5604395604395604, 12);
    expect(k.se).toBeCloseTo(0.19442921404802918, 10);
    expect(k.low).toBeCloseTo(0.17936530336299406, 8);
    expect(k.high).toBeCloseTo(0.9415138175161268, 8);
  });

  it('weighted kappa (linear and quadratic) matches statsmodels on a 4-level grade', () => {
    const r1 = [0, 1, 2, 3, 0, 1, 2, 3, 1, 2, 0, 3, 2, 1, 0, 2, 3, 3, 1, 0];
    const r2 = [0, 1, 1, 3, 0, 2, 2, 2, 1, 2, 1, 3, 3, 1, 0, 1, 3, 2, 1, 0];
    const t = Array.from({ length: 4 }, () => [0, 0, 0, 0]);
    r1.forEach((x, i) => t[x]![r2[i]!]!++);
    const lin = weightedKappa(t, 'linear');
    expect(lin.kappa).toBeCloseTo(0.7083333333333334, 12);
    expect(lin.se).toBeCloseTo(0.09838175719377029, 10);
    const quad = weightedKappa(t, 'quadratic');
    expect(quad.kappa).toBeCloseTo(0.8478260869565217, 12);
    expect(quad.se).toBeCloseTo(0.058872341051695296, 10);
    expect(cohenKappa(t).kappa).toBeCloseTo(0.5333333333333333, 12);
    expect(cohenKappa(t).se).toBeCloseTo(0.14173005117972481, 10);
  });

  it('ordinal agreement uses ai.ordinal and read.ordinal over the grades observed', () => {
    const r1 = [0, 1, 2, 3, 0, 1, 2, 3, 1, 2, 0, 3, 2, 1, 0, 2, 3, 3, 1, 0];
    const r2 = [0, 1, 1, 3, 0, 2, 2, 2, 1, 2, 1, 3, 3, 1, 0, 1, 3, 2, 1, 0];
    const recs = r1.map((g, i) => {
      const r = rec(i, 'positive', 'positive');
      return { ...r, ai: { ...r.ai, ordinal: g }, read: { ...r.read!, ordinal: r2[i]! } };
    });
    const o = ordinalAgreement(recs);
    expect(o.n).toBe(20);
    expect(o.grades).toEqual([0, 1, 2, 3]);
    expect(o.linear.kappa).toBeCloseTo(0.7083333333333334, 12);
    expect(o.quadratic.kappa).toBeCloseTo(0.8478260869565217, 12);
  });
});

describe('monitorConcordance', () => {
  it('reproduces the report vector: 2x2, agreement, kappa, PABAK, PPA/NPA with Wilson CIs', () => {
    const s = monitorConcordance(VEC);
    expect(s.table).toEqual({ a: 5, b: 2, c: 2, d: 11 });
    expect(s.n).toBe(20);
    expect(s.agreement.estimate).toBeCloseTo(0.8, 12);
    expect(s.agreement.low).toBeCloseTo(0.5839825677481064, 6);
    expect(s.agreement.high).toBeCloseTo(0.919342337420202, 6);
    expect(s.kappa.kappa).toBeCloseTo(0.5604395604395604, 12);
    expect(s.pabak).toBeCloseTo(0.6, 12);
    expect(s.ppa.estimate).toBeCloseTo(0.714286, 6);
    expect(s.ppa.low).toBeCloseTo(0.3589344518326191, 6);
    expect(s.ppa.high).toBeCloseTo(0.9177810759959432, 6);
    expect(s.npa.estimate).toBeCloseTo(0.846154, 6);
    expect(s.npa.low).toBeCloseTo(0.5776536898051745, 6);
    expect(s.npa.high).toBeCloseTo(0.9567418216419188, 6);
    expect(s.aiPositiveRate.estimate).toBeCloseTo(0.35, 12);
    expect(s.referencePositiveRate.estimate).toBeCloseTo(0.35, 12);
  });

  it('lists discordant exams in both directions', () => {
    const s = monitorConcordance(VEC);
    expect(s.aiPositiveReferenceNegative).toEqual(['exam-000004', 'exam-000015']);
    expect(s.aiNegativeReferencePositive).toEqual(['exam-000007', 'exam-000019']);
  });

  it('excludes indeterminate AI, failed AI, uncertain and missing reads, and counts them', () => {
    const recs = [
      ...VEC,
      rec(100, 'indeterminate', 'positive'),
      rec(101, 'failed', 'negative'),
      rec(102, 'positive', 'uncertain'),
      rec(103, 'negative', undefined),
    ];
    const { pairs, excluded } = binaryPairs(recs, 'read');
    expect(pairs).toHaveLength(20);
    expect(excluded).toEqual({ aiIndeterminate: 1, aiFailed: 1, referenceUncertain: 1, referenceMissing: 1 });
  });

  it('can compare against adjudicated truth instead of the read', () => {
    const recs = VEC.map((r, i) => ({ ...r, truth: { result: (AI[i] ? 'positive' : 'negative') as 'positive', source: 'adjudication' as const } }));
    const s = monitorConcordance(recs, { reference: 'truth' });
    expect(s.agreement.estimate).toBe(1);
    expect(s.kappa.kappa).toBeCloseTo(1, 12);
  });

  it('returns NaN estimates, not zeros, when there is nothing to compare', () => {
    const s = monitorConcordance([]);
    expect(s.n).toBe(0);
    expect(Number.isNaN(s.agreement.estimate)).toBe(true);
    expect(Number.isNaN(s.kappa.kappa)).toBe(true);
  });
});

describe('periods', () => {
  it('derives month and ISO-week keys in UTC', () => {
    expect(periodKey('2024-03-05', 'month')).toBe('2024-03');
    expect(periodKey('2024-03-31T23:30:00-02:00', 'month')).toBe('2024-04');
    expect(periodKey('2024-01-01', 'week')).toBe('2024-W01');
    expect(periodKey('2023-01-01', 'week')).toBe('2022-W52');
    expect(periodKey('2020-12-31', 'week')).toBe('2020-W53');
  });

  it('builds a time series ordered by period with per-period CIs', () => {
    const jan = VEC.slice(0, 10).map((r) => ({ ...r, examDateTime: '2024-01-15' }));
    const feb = VEC.slice(10).map((r) => ({ ...r, examDateTime: '2024-02-15' }));
    const series = concordanceSeries([...feb, ...jan], { period: 'month' });
    expect(series.map((p) => p.period)).toEqual(['2024-01', '2024-02']);
    expect(series[0]!.n).toBe(10);
    // Jan: 8 of 10 agree; Feb: 8 of 10 agree.
    expect(series[0]!.agreement.estimate).toBeCloseTo(0.8, 12);
    expect(series[1]!.agreement.estimate).toBeCloseTo(0.8, 12);
    expect(series[0]!.agreement.low).toBeLessThan(0.8);
  });
});
