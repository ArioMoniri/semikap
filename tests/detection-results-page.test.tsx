/** @jsxRuntime automatic */
/** @jsxImportSource react */
/*
 * The detection metrics on the results page (#258 H1 on S3's page): each
 * number with its unit, its interval and method, and its n, worded from
 * the engine's numbers on the made-up fixture of tests/detection-metrics.test.ts
 * (whose values are pinned there against scripts/stats_refs_h1.py).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { VersionResults } from '../src/components/evaluate/results/VersionResults';
import { buildDataFingerprint } from '../src/lib/plan/fingerprint';
import { resultsView } from '../src/lib/plan/gate';
import { draftPlan, type AnalysisPlan } from '../src/lib/plan/plan';
import { createStudy, lockStudy, openResults, type StudyContext } from '../src/lib/plan/study';
import { computeResults } from '../src/lib/results/engine';
import { pageVersion } from '../src/lib/results/page';
import { STATS_MODULE_VERSION } from '../src/lib/stats/version';
import type { EvalUnit } from '../src/lib/study/eval-unit';

const UNITS = JSON.parse(readFileSync(join(__dirname, 'fixtures', 'detection-metrics', 'units.json'), 'utf8')) as EvalUnit[];
const h = (c: string) => c.repeat(64);
const ctx: StudyContext = { actor: 'Dr A', now: '2026-12-01T10:00:00.000Z', appVersion: '0.22.0', statsVersion: STATS_MODULE_VERSION };
const fp = (role: 'cases' | 'reference' | 'output', c: string, productId: string | null = null) => ({ role, productId, format: 'csv' as const, size: 100, bytesSha256: h(c), contentSha256: h(c) });

async function page(detection: AnalysisPlan['detection']) {
  const base = draftPlan({
    title: 'Mitosis detection, 2026 cohort',
    domain: 'pathology',
    intendedUse: 'Mark mitotic figures on H&E slides for the pathologist to review.',
    population: { description: 'Consecutive resections', sites: ['site-1'] },
    products: [{ id: 'A', name: 'Product A', version: '1' }],
    productUnderTest: 'A',
  });
  const plan: AnalysisPlan = {
    ...base,
    thresholds: [{ productId: 'A', threshold: 0.5, positiveWhen: 'score>=threshold' }],
    matching: {
      criterion: 'centre-distance',
      threshold: 10,
      unit: 'um',
      assignment: 'greedy-score',
      tieBreak: 'score-desc-then-iou-desc-then-id',
      duplicates: 'ignore',
      mpp: { x: 0.5, y: 0.25, source: 'file' },
      ignoreLabels: ['uncertain'],
      region: 'whole-image',
      unitFromFindings: null,
    },
    detection,
    bootstrap: { resamples: 400, seed: 20261227, cluster: 'patient' },
  };
  const data = buildDataFingerprint([fp('cases', 'a'), fp('reference', 'b'), fp('output', 'c', 'A')]);
  const opened = await openResults(await lockStudy(await createStudy(plan, { ...ctx, id: 'study_h1_page' }), data, ctx), ctx);
  const results = computeResults(opened.analysis, UNITS);
  return pageVersion(results, plan, resultsView(opened.study).order[0]!, 1);
}

const DETECTION: AnalysisPlan['detection'] = {
  tissue: { source: 'tissue-model', modelSha256: h('b'), modelThreshold: 0.5 },
  areaMm2: 2,
  froc: { fpAxis: 'per-slide', rates: [0.25, 0.5, 1, 2, 4, 8], reader: 'linear' },
  counts: { scale: 'linear', normalise: 'count' },
};

describe('detection metrics on the results page (#258 H1)', () => {
  it('words every detection number with its unit, interval and method, and n', async () => {
    const p = await page(DETECTION);
    expect(p.detection).toHaveLength(1);
    const d = p.detection[0]!;
    expect(d.heading).toBe('Product A 1: detection metrics');
    expect(d.analyses.map((a) => a.role)).toEqual(['primary', 'sensitivity-analysis']);
    const m = Object.fromEntries(d.analyses[0]!.measures.map((x) => [x.id.split(':')[2], x]));
    expect(Object.keys(m)).toEqual(['finding-sensitivity', 'false-positives-per-slide', 'false-positives-per-area', 'froc', 'count-bias', 'count-loa-low', 'count-loa-high', 'count-ccc']);
    for (const x of Object.values(m)) {
      for (const part of ['value', 'interval', 'n', 'unit'] as const) expect(x.shown[part], `${x.id} ${part}`).not.toBe('');
      expect(x.shown.interval, x.id).toMatch(/\(patient bootstrap, B = 400, seed 20261227\)$/);
    }
    // Hand: 17 of 45 reference objects found = 37.8%; 19 false positives on 21 slides; 19 in 96.65 mm² = 0.393 per 2 mm².
    expect(m['finding-sensitivity']!.shown).toMatchObject({ value: '37.8%', n: '17 of 45 reference objects, on 21 slides' });
    expect(m['false-positives-per-slide']!.shown.value).toBe('0.905 false positives per slide');
    expect(m['false-positives-per-area']!.shown.value).toBe('0.393 false positives per 2 mm² of tissue');
    expect(m['false-positives-per-area']!.shown.n).toBe('19 false positives in 96.65 mm² of tissue (tissue model bbbbbbbbbbbb…, threshold 0.5), on 21 slides');
    expect(m['false-positives-per-area']!.shown.other).toMatch(/^95% CI 0\.237 to 0\.614 \(Garwood exact Poisson, a check\); per-slide median 0\.000$/);
    expect(m['froc']!.shown.value).toBe('0.467 (mean sensitivity at 0.25, 0.5, 1, 2, 4, 8 false positives per slide, linear reader)');
    expect(m['count-bias']!.shown.value).toBe('\u22120.38 objects per slide');
    expect(m['count-bias']!.shown.other).toMatch(/\(Student t\)$/);
    expect(m['count-loa-low']!.shown.other).toMatch(/\(Bland & Altman 1999\)$/);
    expect(m['count-ccc']!.shown.value).toBe('0.470');
    expect(m['count-ccc']!.shown.other).toMatch(/\(Fisher z, Lin’s SE\)$/);
  });

  it('renders the detection block with the measures, and nothing for a plan without detection settings', async () => {
    const html = renderToStaticMarkup(<VersionResults page={await page(DETECTION)} digest={null} />);
    expect(html).toContain('data-product="detection-A"');
    expect(html).toContain('data-measure="A:intention-to-diagnose:false-positives-per-area"');
    expect(html).toContain('0.393 false positives per 2 mm² of tissue');
    const none = await page(null);
    expect(none.detection).toEqual([]);
    expect(renderToStaticMarkup(<VersionResults page={none} digest={null} />)).not.toContain('detection-A');
  });
});
