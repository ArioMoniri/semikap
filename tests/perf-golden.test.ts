/**
 * Issue #161: golden outputs, captured before the speed-ups, for every
 * function they touch. Each case hashes the full output (numbers by their
 * exact double, groups and rows in order, see tests/perf/golden.ts), so a
 * change in any result, in the order of a group, or in the random stream of
 * a seeded run fails here.
 *
 * - `PERF_GOLDEN_UPDATE=1 npx vitest run tests/perf-golden.test.ts` writes
 *   tests/fixtures/perf-golden.json (only done once, on the code before the
 *   change; never regenerate it to make a change pass).
 * - `PERF_GOLDEN_LARGE=1` adds the 50,000-row cases (slow before the change).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, describe, expect, it } from 'vitest';
import { canon, digest, diffs, monitorRecords, readerCasesFor, readsTable, runtimeSamples, segRecords, MODELS } from './perf/golden';
import { modelsAgainstReaders, readersVsAi } from '../src/lib/agreement/reader-band';
import { SUBGROUP_KEYS, subgroupByModel } from '../src/lib/benchmark/subgroup';
import { newestPerCase } from '../src/lib/benchmark/result-sets';
import { casePairing } from '../src/lib/eval/compare-records';
import { metricInfo, verdict, type MetricEvidence } from '../src/lib/benchmark/verdict';
import { batchDiceByModel, type BatchCaseOutcome } from '../src/lib/benchmark/batch-runner';
import { buildClaimChecklist } from '../src/lib/benchmark/claim-checklist';
import { DEFAULT_SETTINGS, freezeState, inputsCheck } from '../src/lib/benchmark/freeze';
import { summarizeRuntime } from '../src/lib/benchmark/runtime-log';
import { modelCardAddendum } from '../src/lib/registry/model-card-addendum';
import { monitorOverview, ruleRows, customRuleTriggers, type MetricRule } from '../src/lib/monitor/alert-rules';
import { stopRuleTriggers, stopRulesFromLog, type StopRuleEntry } from '../src/lib/monitor/stop-rules';
import { monitorDrift } from '../src/lib/monitor/drift';
import type { AuditRecord } from '../src/lib/monitor/audit-log';
import { pendingAlarmSummaries } from '../src/lib/ui/getting-started';
import { findDuplicateImages } from '../src/lib/foundation/dataset';
import { permutationTest } from '../src/lib/stats/paired-tests';
import { exampleResultsFile } from '../src/lib/benchmark/example-results';
import { parseSegResultsFile } from '../src/lib/stats/results-import';
import { segRowsToRecords } from '../src/lib/benchmark/import-records';
import { BenchmarkAnalysisPanel } from '../src/components/BenchmarkAnalysisPanel';
import { useComparisonAnswer, usePairedComparison } from '../src/components/usePairedComparison';
import type { Comparison } from '../src/lib/benchmark/comparisons';
import type { BenchmarkRecord } from '../src/lib/benchmark/types';

const FILE = 'tests/fixtures/perf-golden.json';
const UPDATE = process.env.PERF_GOLDEN_UPDATE === '1';
const LARGE = process.env.PERF_GOLDEN_LARGE === '1';
const stored: Record<string, string> = (() => {
  try {
    return JSON.parse(readFileSync(FILE, 'utf8')) as Record<string, string>;
  } catch {
    return {};
  }
})();
const captured: Record<string, string> = {};

/** Compare `value` with its golden hash (or record it when updating). */
function golden(name: string, value: unknown): void {
  const h = digest(value);
  captured[name] = h;
  if (UPDATE) return;
  expect(stored[name], `no golden for ${name}: capture it on the code before the change`).toBeDefined();
  expect(h, `${name} changed`).toBe(stored[name]);
}

afterAll(() => {
  if (!UPDATE) return;
  writeFileSync(FILE, JSON.stringify({ ...stored, ...captured }, Object.keys({ ...stored, ...captured }).sort(), 1) + '\n');
});

/** The sizes every table-driven case runs at; 50,000 only with PERF_GOLDEN_LARGE. */
const SIZES = LARGE ? [200, 5000, 50000] : [200, 5000];
const T = { timeout: 600_000 };

async function exampleRecords(): Promise<BenchmarkRecord[]> {
  const f = exampleResultsFile('segmentation');
  return segRowsToRecords(await parseSegResultsFile(f.name, f.bytes), {
    profileId: 'p',
    appVersion: 'test',
    datasetName: 'study.csv',
    createdAt: '2026-12-08T10:00:00.000Z',
    importId: 'aaaa1111',
  });
}

/** Record sets: the bundled example results file, then seeded tables. */
async function recordSets(sizes = SIZES): Promise<Array<[string, BenchmarkRecord[]]>> {
  return [['example', await exampleRecords()], ...sizes.map((n): [string, BenchmarkRecord[]] => [`seg${n}`, segRecords(n, n + 1)])];
}

describe('group-bys (13 sites)', () => {
  it('modelsAgainstReaders (reader-band.ts)', T, async () => {
    for (const [name, recs] of await recordSets()) golden(`modelsAgainstReaders/${name}`, modelsAgainstReaders(recs, readerCasesFor(recs, 3)));
  });

  it('subgroupByModel for every key and metric (subgroup.ts)', T, async () => {
    for (const [name, recs] of await recordSets()) {
      const counted = newestPerCase(recs).records;
      const caseKey = casePairing(counted);
      for (const key of SUBGROUP_KEYS)
        for (const metric of ['dice', 'iou', 'hd95Mm'] as const) golden(`subgroupByModel/${name}/${key}/${metric}`, subgroupByModel(counted, key, metric, { caseKey }));
    }
  });

  it('verdict with mixed outcomes (verdict.ts)', () => {
    const r = (seed: number) => {
      let a = seed;
      return () => ((a = (a * 1103515245 + 12345) % 2 ** 31), a / 2 ** 31);
    };
    const metrics = [metricInfo('dice', 'Dice', true), metricInfo('iou', 'IoU', true), metricInfo('hd95', 'HD95 (mm)', false), metricInfo('assd', 'ASSD (mm)', false)];
    for (let trial = 0; trial < 60; trial++) {
      const rand = r(trial + 1);
      const evidence = metrics.map((metric): MetricEvidence => {
        const d = (rand() - 0.5) * 0.2;
        const sig = rand() < 0.5;
        return {
          metric, a: 'Model A', b: 'Model B', aId: 'Model A', bId: 'Model B', n: 50, unit: 'case', units: 50,
          meanA: 0.8 + d, meanB: 0.8, meanDiff: d, ciLow: sig ? d - Math.abs(d) / 2 : d - 0.2, ciHigh: sig ? d + Math.abs(d) / 2 : d + 0.2,
          ciLevel: 0.95, simultaneous: false, significant: sig, p: sig ? 0.001 : 0.4, pRaw: sig ? 0.001 : 0.4, alpha: 0.05,
          correction: 'holm', family: 1, maxAbsDiff: 0.3, ...(rand() < 0.3 ? { equivalence: { margin: 0.05 } } : {}),
          dropped: { onlyA: 0, onlyB: 0, failed: 0, failedA: 0, failedB: 0, both: 0 },
        } as MetricEvidence;
      });
      golden(`verdict/${trial}`, verdict(evidence));
    }
  });

  it('batchDiceByModel (batch-runner.ts)', T, async () => {
    for (const [name, recs] of await recordSets()) {
      const byCase = new Map<string, BenchmarkRecord[]>();
      for (const x of recs) {
        const g = byCase.get(x.case.caseId);
        if (g) g.push(x);
        else byCase.set(x.case.caseId, [x]);
      }
      const outcomes: BatchCaseOutcome[] = [...byCase].map(([caseId, records]) => ({ caseId, imageName: `${caseId}.nii.gz`, records, scored: true }));
      golden(`batchDiceByModel/${name}`, batchDiceByModel(outcomes));
    }
  });

  it('buildClaimChecklist (claim-checklist.ts)', T, async () => {
    for (const [name, recs] of await recordSets())
      golden(`claimChecklist/${name}`, buildClaimChecklist({ models: [], records: recs, runtime: [], environment: [['Browser', 'Chrome 131']], appVersion: '0.15.0' }));
  });

  it('freezeState and inputsCheck (freeze.ts filesOf)', T, async () => {
    for (const [name, recs] of await recordSets([200, 5000])) {
      const comparison: Comparison = {
        schema: 'tamias.comparison.v1',
        id: 'cmp-0011223344556677',
        name: 'golden',
        type: 'segmentation',
        source: 'import',
        models: MODELS.map((m) => ({ id: `${m.name}@imported`, name: m.name })),
        cases: 1,
        dataset: 'study.csv',
        results: { store: 'benchmark-records', recordIds: recs.map((r) => r.id) },
        createdAt: '2026-12-08T10:00:00.000Z',
        updatedAt: '2026-12-08T10:00:00.000Z',
      } as Comparison;
      const f = await freezeState({ comparison, records: recs, settings: { ...DEFAULT_SETTINGS, metric: 'dice' }, salt: 'a'.repeat(64), now: '2026-12-08T10:00:00.000Z', definitionId: 'def-0001' });
      golden(`freezeState/${name}`, f);
      golden(`inputsCheck/${name}`, await inputsCheck(f, recs.slice(0, recs.length - 7)));
    }
  });

  it('summarizeRuntime (runtime-log.ts)', T, () => {
    for (const n of SIZES) golden(`summarizeRuntime/${n}`, summarizeRuntime(runtimeSamples(n, n + 5)));
  });

  it('modelCardAddendum (model-card-addendum.ts)', T, async () => {
    for (const [name, recs] of await recordSets()) for (const m of MODELS.slice(0, 2)) golden(`modelCardAddendum/${name}/${m.name}`, modelCardAddendum({ model: recs[0]!.model.name === m.name ? recs[0]!.model : m, records: recs, generatedAt: '2026-12-07' }));
  });

  describe('monitoring (alert-rules.ts, getting-started.ts)', () => {
    const agreementRule: MetricRule = { id: 'r1', kind: 'metric', name: 'Agreement below 0.85 for 2 months', metric: 'agreement', direction: 'below', threshold: 0.85, periods: 2, unit: 'month', minN: 10 };
    /** An audit log of `n` firings cycling through the sample's real triggers; every third decided. */
    function logOf(n: number): AuditRecord[] {
      const sample = monitorRecords(500, 1);
      const drift = monitorDrift(sample, { stratifyBy: 'modelName' });
      const triggers = [...stopRuleTriggers(sample, drift), ...customRuleTriggers([agreementRule], { records: sample, reference: 'read', drift: null })];
      const log: AuditRecord[] = [];
      let seq = 0;
      for (let i = 0; i < n; i++) {
        const t = triggers[i % triggers.length]!;
        const at = new Date(Date.UTC(2026, 0, 1) + i * 60_000).toISOString();
        const raised = ++seq;
        log.push({ seq: raised, ts: at, actor: 'Local', kind: 'alarm.raised', data: { key: `${t.key}|${i}`, trigger: t }, prev: '0', hash: String(raised) } as unknown as AuditRecord);
        if (i % 3 === 0) {
          ++seq;
          log.push({ seq, ts: at, actor: 'Local', kind: 'alarm.acknowledged', data: { stopRuleSeq: raised, decision: i % 2 ? 'continue' : 'pause', reason: 'ok', decidedBy: 'Dr A' }, prev: '0', hash: String(seq) } as unknown as AuditRecord);
        }
      }
      return log;
    }

    it('ruleRows', T, () => {
      for (const n of SIZES) {
        const records = monitorRecords(Math.min(n, 5000), n);
        const entries: StopRuleEntry[] = stopRulesFromLog(logOf(n));
        golden(`ruleRows/${n}`, ruleRows([agreementRule, { ...agreementRule, id: 'r2', threshold: 0.9 }], entries, { cusumH: 4, psiAlarm: 0.25, alpha: 0.01 }, 'read', { records, drift: true, imageCheck: true }));
      }
    });

    it('monitorOverview', T, () => {
      for (const n of SIZES) {
        const records = monitorRecords(n, n + 2);
        const entries = stopRulesFromLog(logOf(300));
        golden(`monitorOverview/${n}`, monitorOverview({ records, entries, driftAlarms: [{ severity: 'warning' }, { severity: 'alarm' }], reference: 'read' }));
        golden(`monitorOverview/${n}/no-alarms`, monitorOverview({ records, entries: [], driftAlarms: [], reference: 'read' }));
      }
    });

    it('pendingAlarmSummaries', T, () => {
      for (const n of SIZES) {
        golden(`pendingAlarmSummaries/${n}`, pendingAlarmSummaries(logOf(n), Number.MAX_SAFE_INTEGER));
        golden(`pendingAlarmSummaries/${n}/3`, pendingAlarmSummaries(logOf(n)));
      }
    });
  });

  it('findDuplicateImages (foundation/dataset.ts)', T, async () => {
    const f = (path: string, body: string) => {
      const file = new File([body], path.split('/').pop()!);
      Object.defineProperty(file, 'webkitRelativePath', { value: path });
      return file;
    };
    for (const n of [200, 2000]) {
      const files = Array.from({ length: n }, (_, i) => f(`set/${i % 7}/img${i}.png`, `content-${(i * 7919) % (n / 4)}`));
      golden(`findDuplicateImages/${n}`, await findDuplicateImages(files as never));
    }
  });
});

/**
 * The markup with the one element whose opening tag carries `marker` cut out,
 * children and all. Throws unless the marker is there exactly once.
 */
function cutElement(html: string, marker: RegExp): string {
  const found = [...html.matchAll(new RegExp(marker.source, 'g'))];
  if (found.length !== 1) throw new Error(`expected the marker ${marker} once, found it ${found.length} times`);
  const start = html.lastIndexOf('<', found[0]!.index);
  const tag = /^<([a-zA-Z][\w-]*)/.exec(html.slice(start))![1]!;
  const tags = new RegExp(`<(/?)${tag}(?=[\\s>/])[^>]*>`, 'g');
  tags.lastIndex = start;
  let depth = 0;
  for (let m = tags.exec(html); m; m = tags.exec(html)) {
    depth += m[1] ? -1 : 1;
    if (depth === 0) return html.slice(0, start) + html.slice(tags.lastIndex);
  }
  throw new Error(`the element with ${marker} is not closed`);
}

/**
 * A large scatter's one-path-per-colour dots (#184), written back as the one circle per point the
 * scatter drew before: the path holds each dot's centre as an absolute move, in the points' order.
 * The Analysis page's scatter has one colour, so the order is the points' own.
 */
function scatterPathAsCircles(html: string): string {
  return html.replace(/<path data-testid="scatter-dots" d="([^"]*)" fill-opacity="0.75" style="([^"]*)"><\/path>/g, (_m, d: string, style: string) => {
    // Every dot is an absolute move to its centre and then exactly the radius-2.5 dot the circles
    // drew; anything else (another radius, a missing dot) is left over and fails here.
    const dots = [...d.matchAll(DOT_IN_PATH)];
    if (dots.map((m) => m[0]).join('') !== d) throw new Error('the scatter path holds something other than radius-2.5 dots');
    return dots.map(([, cx, cy]) => `<circle cx="${cx}" cy="${cy}" r="2.5" opacity="0.75" style="${style}"></circle>`).join('');
  });
}
/** One dot of the large scatter's path: the centre, then a circle of radius 2.5 drawn as two arcs. */
const DOT_IN_PATH = /M(-?[\d.e+-]+),(-?[\d.e+-]+)m-2\.5,0a2\.5,2\.5 0 1,0 5,0a2\.5,2\.5 0 1,0 -5,0/g;

it('scatterPathAsCircles gives back the circles the scatter drew one by one', async () => {
  const { Scatter } = await import('../src/components/plots/Plots');
  const pts = Array.from({ length: 2000 }, (_, i) => ({ x: i / 7, y: Math.sin(i) }));
  // 2,000 points draw circles; the same points and a copy of the first draw the path, on the same axes.
  const circles = renderToStaticMarkup(createElement(Scatter, { points: pts, xLabel: 'x', yLabel: 'y' }));
  const asPath = renderToStaticMarkup(createElement(Scatter, { points: [...pts, pts[0]!], xLabel: 'x', yLabel: 'y' }));
  expect(asPath).not.toContain('<circle');
  const first = /<circle [^>]*><\/circle>/.exec(circles)![0];
  const end = circles.lastIndexOf('</circle>') + '</circle>'.length;
  expect(scatterPathAsCircles(asPath)).toBe(circles.slice(0, end) + first + circles.slice(end));
  // A dot of another size is not taken for the circles.
  expect(() => scatterPathAsCircles(asPath.replace('m-2.5,0a2.5,2.5 0 1,0 5,0a2.5,2.5 0 1,0 -5,0', 'm-5,0a5,5 0 1,0 10,0a5,5 0 1,0 -10,0'))).toThrow(
    'something other than radius-2.5 dots'
  );
});

/** The root of the "Labels in this set" section (#134), on either mount. */
const LABEL_INSIGHTS = /data-testid="label-insights-(analysis|comparison)"/;

describe('Evaluate analysis', () => {
  it('the Analysis page as rendered (BenchmarkAnalysisPanel.tsx)', T, async () => {
    // The "Labels in this set" section (#134) came after these hashes were taken: it is cut out of
    // the markup (exactly once, or cutElement throws) so the rest of the page is held to the same
    // hashes. The section has its own tests: tests/label-insights.test.tsx, tests/label-stats.test.ts
    // and e2e/label-insights.spec.ts.
    // Above 2,000 points the Bland-Altman scatter draws its dots as paths of 500 (#184) instead of one
    // circle each; scatterPathAsCircles writes those paths back as the circles, so the page is held to
    // the same hashes and every dot to the same centre and radius, in the same order.
    const page = (props: Parameters<typeof BenchmarkAnalysisPanel>[0]) =>
      scatterPathAsCircles(cutElement(renderToStaticMarkup(createElement(BenchmarkAnalysisPanel, props)), LABEL_INSIGHTS));
    for (const [name, recs] of await recordSets()) {
      golden(`analysisPanel/${name}`, page({ records: recs, profileId: null }));
      golden(`analysisPanel/${name}/no-subgroups`, page({ records: recs, profileId: null, subgroups: false }));
    }
  });

  it('cutElement removes exactly the marked element, once', () => {
    const html = '<p>a</p><div x="1" data-testid="label-insights-analysis"><div><div>in</div></div>b</div><div>c</div>';
    expect(cutElement(html, LABEL_INSIGHTS)).toBe('<p>a</p><div>c</div>');
    expect(() => cutElement('<div></div>', LABEL_INSIGHTS)).toThrow('found it 0 times');
    expect(() => cutElement(html + html, LABEL_INSIGHTS)).toThrow('found it 2 times');
  });

  it('the paired comparison and its answer (usePairedComparison.ts)', T, async () => {
    for (const [name, recs] of await recordSets()) {
      const counted = newestPerCase(recs).records;
      let seen: unknown = null;
      function Harness() {
        const paired = usePairedComparison(counted);
        const answer = useComparisonAnswer(paired, true);
        seen = { lb: paired.lb, error: paired.error, metric: paired.metric, models: paired.models, answer };
        return null;
      }
      renderToStaticMarkup(createElement(Harness));
      golden(`pairedComparison/${name}`, seen);
    }
  });
});

describe('Readers vs AI bootstrap (reader-band.ts)', () => {
  it('random small tables, BCa and percentile', T, () => {
    for (let trial = 0; trial < 120; trial++) {
      const n = 2 + ((trial * 37) % 140);
      const k = 2 + (trial % 5);
      const input = readsTable(n, k, trial + 11, { cats: trial % 3 ? ['present', 'absent'] : ['a', 'b', 'c', 'd'], missing: trial % 5 ? 0.05 : 0.4, reference: trial % 7 === 0 });
      golden(`readersVsAi/small/${trial}/bca`, readersVsAi(input));
      golden(`readersVsAi/small/${trial}/percentile`, readersVsAi(input, { interval: 'percentile' }));
      if (trial % 10 === 0) golden(`readersVsAi/small/${trial}/seed`, readersVsAi(input, { seed: trial, samples: 500 }));
    }
  });

  it('large tables', T, () => {
    for (const n of LARGE ? [200, 5000, 20000, 50000] : [200, 5000]) golden(`readersVsAi/${n}`, readersVsAi(readsTable(n, 4, n + 9)));
  });
});

describe('permutation test (paired-tests.ts)', () => {
  it('exact and Monte Carlo, seeded', T, () => {
    for (const n of [5, 12, 18]) golden(`permutationTest/exact/${n}`, permutationTest(diffs(n, n)));
    for (const n of SIZES) {
      golden(`permutationTest/${n}`, permutationTest(diffs(n, n + 3)));
      golden(`permutationTest/${n}/seed`, permutationTest(diffs(n, n + 4), 0.01, { seed: 99, mcSamples: 2000 }));
    }
  });
});

it('the canonical text tells doubles, -0, NaN and order apart', () => {
  expect(canon([0.1 + 0.2])).not.toBe(canon([0.3]));
  expect(canon(-0)).not.toBe(canon(0));
  expect(canon(new Map([['a', 1], ['b', 2]]))).not.toBe(canon(new Map([['b', 2], ['a', 1]])));
  expect(canon({ x: NaN })).toBe('{"x":NaN}');
});
