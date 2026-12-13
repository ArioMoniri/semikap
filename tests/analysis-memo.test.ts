/**
 * Issue #161: Evaluate's analysis is kept until its inputs change.
 * - The Analysis page's parts (lib/benchmark/analysis.ts) give what the page
 *   computed inline before, for every grouping key and sort column.
 * - The Leaderboard's answer is reused when the page is shown again with the
 *   same inputs, and worked out again (never the old one) when any changes.
 * Made-up seeded records (tests/perf/golden.ts): only outputs are compared.
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { canon, segRecords } from './perf/golden';
import { analysisBase, analysisSubgroups } from '../src/lib/benchmark/analysis';
import { SUBGROUP_KEYS, subgroupByModel, type SubgroupKey } from '../src/lib/benchmark/subgroup';
import { caseReviewRows, sortRows, type SortKey } from '../src/lib/benchmark/case-review';
import { newestPerCase } from '../src/lib/benchmark/result-sets';
import { casePairing, recordModelKey } from '../src/lib/eval/compare-records';
import { displayNames } from '../src/lib/benchmark/verdict';
import { forestFromGroups } from '../src/lib/plots/distributions';
import type { BenchmarkRecord } from '../src/lib/benchmark/types';
import type * as AnswerModule from '../src/lib/benchmark/answer';

const calls = vi.hoisted(() => ({ answer: 0 }));
vi.mock('../src/lib/benchmark/answer', async (orig) => {
  const real = await orig<typeof AnswerModule>();
  return {
    ...real,
    comparisonAnswer: (...args: Parameters<typeof real.comparisonAnswer>) => {
      calls.answer++;
      return real.comparisonAnswer(...args);
    },
  };
});

const { useComparisonAnswer, usePairedComparison } = await import('../src/components/usePairedComparison');
type Paired = ReturnType<typeof usePairedComparison>;

const records = newestPerCase(segRecords(400, 21)).records;

/** The page's subgroup tables and forest as BenchmarkAnalysisPanel computed them before #161 (copied). */
function before(recs: BenchmarkRecord[], subKey: SubgroupKey) {
  const keyOf = (r: BenchmarkRecord, key: SubgroupKey): string => {
    const m = r.case.meta;
    if (key === 'contrast') return m?.contrast === undefined ? 'unknown' : m.contrast ? 'contrast' : 'non-contrast';
    if (key === 'ageBand') {
      const a = m?.ageYears;
      if (a === undefined) return 'unknown';
      return a < 30 ? '<30' : a < 50 ? '30-49' : a < 70 ? '50-69' : '70+';
    }
    const v = m?.[key];
    return v === undefined || v === null ? 'unknown' : String(v);
  };
  const macroDice = (r: BenchmarkRecord) => {
    const vals = (r.segmentation ?? []).map((s) => s.dice).filter((n) => Number.isFinite(n));
    return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : NaN;
  };
  const caseKey = casePairing(recs);
  const nameOf = displayNames([...new Set(recs.map(recordModelKey))]);
  const severalModels = new Set(recs.map(recordModelKey)).size > 1;
  const byMetric = {
    dice: subgroupByModel(recs, subKey, 'dice', { caseKey }),
    iou: subgroupByModel(recs, subKey, 'iou', { caseKey }),
    hd95: subgroupByModel(recs, subKey, 'hd95Mm', { caseKey }),
  };
  const cell = (m: keyof typeof byMetric, model: string, key: string) => byMetric[m].find((g) => g.model === model)?.rows.find((r) => r.key === key);
  const subgroupRows = byMetric.dice.flatMap((g) => g.rows.map((r) => ({ model: g.model, key: r.key, dice: r, iou: cell('iou', g.model, r.key), hd95: cell('hd95', g.model, r.key) })));
  const groupMap = new Map<string, number[]>();
  for (const r of recs) {
    if (r.task !== 'segmentation' || !r.segmentation) continue;
    const d = macroDice(r);
    if (!Number.isFinite(d)) continue;
    const k = severalModels ? `${nameOf(recordModelKey(r))}: ${keyOf(r, subKey)}` : keyOf(r, subKey);
    groupMap.set(k, [...(groupMap.get(k) ?? []), d]);
  }
  return { subgroupRows, forestRows: forestFromGroups([...groupMap].map(([label, values]) => ({ label, values }))) };
}

describe('the Analysis page, in parts', () => {
  const base = analysisBase(records);

  it.each(SUBGROUP_KEYS)('subgroups by %s are what the page computed before', (key) => {
    expect(canon(analysisSubgroups(records, key, base))).toBe(canon(before(records, key)));
  });

  it.each(['dice', 'iou', 'hd95Mm', 'auroc', 'inferMs', 'caseId'] as SortKey[])('review rows sorted by %s are the same rows in the same order', (key) => {
    expect(canon(sortRows(base.reviewRows, key))).toBe(canon(sortRows(caseReviewRows(records), key)));
  });

  it('one model alone: groups are not prefixed with the model', () => {
    const one = records.filter((r) => r.model.name === 'nnUNet-3d');
    const b = analysisBase(one);
    expect(b.severalModels).toBe(false);
    expect(canon(analysisSubgroups(one, 'sex', b))).toBe(canon(before(one, 'sex')));
  });
});

describe('the Leaderboard answer is kept while its inputs stay the same', () => {
  /** The paired comparison of `recs`, as the page builds it. */
  function pairedOf(recs: BenchmarkRecord[]): Paired {
    let out: Paired | null = null;
    function Harness() {
      out = usePairedComparison(recs);
      return null;
    }
    renderToStaticMarkup(createElement(Harness));
    return out!;
  }
  /** One render of the answer (a fresh mount each time, like the page shown again). */
  function answerOf(paired: Paired, active: boolean) {
    let out: unknown = undefined;
    function Harness() {
      out = useComparisonAnswer(paired, active);
      return null;
    }
    renderToStaticMarkup(createElement(Harness));
    return out;
  }

  it('shown again: not worked out again', () => {
    const paired = pairedOf(records);
    calls.answer = 0;
    const first = answerOf(paired, true);
    expect(calls.answer).toBe(1);
    expect(answerOf(paired, false)).toBeNull();
    expect(answerOf(paired, true)).toBe(first);
    expect(calls.answer).toBe(1);
  });

  it('a changed input is worked out again, never the older answer', () => {
    const paired = pairedOf(records);
    const first = answerOf(paired, true);
    calls.answer = 0;
    const stricter = { ...paired, alpha: 0.01 };
    const second = answerOf(stricter, true);
    expect(calls.answer).toBe(1);
    expect(second).not.toBe(first);
    // Fewer records: a new leaderboard, a new answer equal to one worked out from scratch.
    const fewer = records.slice(0, 300);
    const p2 = pairedOf(fewer);
    const third = answerOf(p2, true);
    expect(calls.answer).toBe(2);
    expect(canon(third)).toBe(canon(answerOf(pairedOf(fewer), true)));
    expect(canon(third)).not.toBe(canon(first));
  });

  it('each input on its own, with the same leaderboard, is worked out again', async () => {
    const { comparisonAnswer } = await import('../src/lib/benchmark/answer');
    const paired = pairedOf(records);
    expect(paired.lb).not.toBeNull();
    expect(paired.models.length).toBeGreaterThan(1);
    const otherMetric = paired.metricOptions.find((m) => m.key !== paired.metric && m.perCase);
    expect(otherMetric).toBeDefined();
    // One changed value per input of the answer; everything else, the leaderboard included, is the same object.
    const changes: { [K in keyof Paired]?: Paired[K] } = {
      records: records.slice(0, 300),
      metric: otherMetric!.key,
      metricOptions: [...paired.metricOptions],
      models: [...paired.models].reverse(),
      mode: 'vs-baseline',
      base: paired.models[1]!,
      adjust: 'bh',
      alpha: 0.01,
      margin: 0.05,
      clusterOf: (caseId: string) => `cluster of ${caseId}`,
    };
    expect(Object.keys(changes).sort()).toEqual(
      ['adjust', 'alpha', 'base', 'clusterOf', 'margin', 'metric', 'metricOptions', 'mode', 'models', 'records'],
    );
    const first = answerOf(paired, true);
    for (const [key, value] of Object.entries(changes)) {
      // The original inputs again first, so the cache holds them before one input changes.
      expect(canon(answerOf(paired, true)), key).toBe(canon(first));
      calls.answer = 0;
      const changed = { ...paired, [key]: value } as Paired;
      const got = answerOf(changed, true);
      expect(calls.answer, `${key}: worked out again`).toBe(1);
      const scratch = comparisonAnswer({
        records: changed.records,
        lb: changed.lb!,
        metric: changed.metric,
        metricOptions: changed.metricOptions,
        models: changed.models,
        mode: changed.mode,
        baseline: changed.base,
        adjust: changed.adjust,
        alpha: changed.alpha,
        margin: changed.margin,
        clusterOf: changed.clusterOf,
      });
      expect(canon(got), `${key}: same as from scratch`).toBe(canon(scratch));
    }
  });
});
