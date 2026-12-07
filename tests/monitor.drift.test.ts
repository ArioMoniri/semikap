/**
 * Drift detection. SPC test vectors from the research brief (numpy); fixture
 * values from SciPy 1.18.1 / statsmodels 0.15.0 (scratch ref_fixture.py and
 * ref_drift.py) over examples/monitoring/sample.ndjson.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  DRIFT_DEFAULTS,
  bernoulliCusum,
  inputDrift,
  monitorDrift,
  outputDrift,
  pageHinkley,
  performanceDrift,
  splitWindows,
  tabularCusum,
} from '../src/lib/monitor/drift';
import { parseMonitorNdjson, type MonitorRecord } from '../src/lib/monitor/schema';

const sample = parseMonitorNdjson(readFileSync('examples/monitoring/sample.ndjson', 'utf8'));
const RECORDS: MonitorRecord[] = sample.records;

describe('SPC primitives (research brief vectors)', () => {
  const x = [0.1, 0.09, 0.11, 0.12, 0.08, 0.1, 0.14, 0.15, 0.16, 0.15, 0.17, 0.16, 0.18];

  it('tabular CUSUM, upper side', () => {
    const r = tabularCusum(x, { mu0: 0.1, k: 0.02, h: 0.08 });
    const want = [0, 0, 0, 0, 0, 0, 0.02, 0.05, 0.09, 0.12, 0.17, 0.21, 0.27];
    r.upper.forEach((v, i) => expect(v).toBeCloseTo(want[i]!, 12));
    expect(r.alarms).toEqual([{ index: 8, direction: 'up' }]);
  });

  it('tabular CUSUM detects a downward shift on the lower side', () => {
    const r = tabularCusum([0, 0, -1, -1, -1], { mu0: 0, k: 0.5, h: 1 });
    expect(r.lower).toEqual([0, 0, 0.5, 1, 1.5]);
    expect(r.alarms).toEqual([{ index: 4, direction: 'down' }]);
  });

  it('Bernoulli CUSUM p0=0.10 -> p1=0.20', () => {
    const seq = [0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0, 1, 1, 0, 1] as const;
    const r = bernoulliCusum([...seq], { p0: 0.1, p1: 0.2, h: 4 });
    const want = [
      0, 0, 0.6931471805599453, 0.5753641449035619, 0.45758110924717854, 0.33979807359079517, 1.0329452541507405,
      0.9151622184943571, 1.6083093990543023, 2.3014565796142477, 2.1836735439578643, 2.8768207245178097,
      3.569967905077755, 3.4521848694213717, 4.145332049981317,
    ];
    r.s.forEach((v, i) => expect(v).toBeCloseTo(want[i]!, 12));
    expect(r.alarms).toEqual([14]);
    expect(r.weights.positive).toBeCloseTo(0.693147, 6);
    expect(r.weights.negative).toBeCloseTo(-0.117783, 6);
  });

  it('Page-Hinkley with a running mean that includes the current sample', () => {
    const r = pageHinkley(x, { delta: 0.005, lambda: 0.1 });
    const want = [
      0, 0, 0.005000000000000008, 0.015000000000000006, 0, 0, 0.029285714285714293, 0.06303571428571428,
      0.10136904761904764, 0.12636904761904763, 0.16682359307359312, 0.19432359307359315, 0.23778513153513162,
    ];
    r.ph.forEach((v, i) => expect(v).toBeCloseTo(want[i]!, 12));
    expect(r.alarms).toEqual([8]);
  });

  it('alarms are reported at onset only (each excursion above the limit once)', () => {
    const r = bernoulliCusum([1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1], { p0: 0.1, p1: 0.5, h: 2 });
    expect(r.alarms.length).toBe(2);
  });
});

describe('windows', () => {
  it('defaults to the earliest third as baseline', () => {
    const w = splitWindows(RECORDS);
    expect(w.baseline).toHaveLength(66);
    expect(w.monitoring).toHaveLength(134);
    expect(w.baseline.at(-1)!.examDateTime).toBe('2024-02-22T18:23:42Z');
    expect(w.monitoring[0]!.examDateTime).toBe('2024-02-23T21:07:29Z');
    expect(w.config).toEqual({ baselineFraction: 1 / 3 });
  });

  it('accepts explicit date windows (from inclusive, to exclusive)', () => {
    const w = splitWindows(RECORDS, { baseline: { to: '2024-04-01' }, monitoring: { from: '2024-04-01' } });
    expect(w.baseline.every((r) => r.examDateTime < '2024-04-01')).toBe(true);
    expect(w.monitoring.every((r) => r.examDateTime >= '2024-04-01')).toBe(true);
    expect(w.baseline.length + w.monitoring.length).toBe(200);
  });
});

describe('input drift on the fixture', () => {
  const res = inputDrift(splitWindows(RECORDS));
  const by = (f: string) => res.fields.find((r) => r.field === f)!;

  it('flags the software update with chi-square, PSI and a new category', () => {
    const sw = by('softwareVersion');
    expect(sw.kind).toBe('categorical');
    expect(sw.chi2!.chi2).toBeCloseTo(31.643919440231993, 8);
    expect(sw.chi2!.df).toBe(3);
    expect(sw.chi2!.p).toBeCloseTo(6.220445385055504e-7, 12);
    expect(sw.psi).toBeCloseTo(2.578020864799721, 8);
    expect(sw.newCategories).toEqual(['revo_ct_23']);
    expect(by('convolutionKernel').newCategories).toEqual(['BONEPLUS']);
    expect(sw.alarm).toBe(true);
  });

  it('does not flag stable fields', () => {
    expect(by('site').chi2!.p).toBeCloseTo(0.2740827576766891, 8);
    expect(by('site').psi).toBeCloseTo(0.026368827109130532, 8);
    expect(by('site').alarm).toBe(false);
    expect(by('sex').chi2!.p).toBeCloseTo(0.056922113560682115, 8);
    expect(by('sex').alarm).toBe(false);
  });

  it('uses KS for numeric DICOM fields', () => {
    expect(by('sliceThicknessMm').kind).toBe('numeric');
    expect(by('sliceThicknessMm').ks!.d).toBeCloseTo(0.291044776119403, 10);
    expect(by('sliceThicknessMm').ks!.p).toBeCloseTo(0.0008367842429013613, 10);
    expect(by('sliceThicknessMm').alarm).toBe(true);
    expect(by('kvp').ks!.p).toBeCloseTo(0.9999998189206548, 8);
    expect(by('kvp').alarm).toBe(false);
  });

  it('marks too-small windows as not tested instead of guessing', () => {
    const tiny = inputDrift(splitWindows(RECORDS.slice(0, 12)));
    expect(tiny.fields.every((f) => f.status === 'insufficient-data')).toBe(true);
  });
});

describe('output drift on the fixture', () => {
  const res = outputDrift(splitWindows(RECORDS));

  it('Bernoulli CUSUM on the AI positive rate alarms in May 2024', () => {
    expect(res.baselineRate).toBeCloseTo(0.13636363636363635, 12);
    expect(res.cusumUp.alarms).toEqual([89, 92]);
    expect(res.cusumUp.s.at(-1)).toBeCloseTo(11.224981864178057, 9);
    expect(res.cusumDown.alarms).toEqual([]);
  });

  it('Page-Hinkley with the documented defaults alarms first, in mid-May', () => {
    expect(res.phLambda).toBeCloseTo(6.8634858502461356, 10);
    expect(res.phUp.alarms).toEqual([85]);
    expect(res.phDown.alarms).toEqual([]);
  });

  it('compares the score distribution with KS', () => {
    expect(res.scoreKs!.d).toBeCloseTo(0.21483491632745366, 10);
    expect(res.scoreKs!.p).toBeCloseTo(0.027806842249956353, 9);
  });

  it('per-scanner CUSUM localises the drift to the updated scanner', () => {
    const strata = outputDrift(splitWindows(RECORDS), { stratifyBy: 'scannerModel' });
    const alarmed = strata.alarms.filter((a) => a.method === 'bernoulli-cusum').map((a) => a.stratum);
    expect(alarmed).toEqual(['Revolution CT']);
    const ge = strata.alarms.find((a) => a.stratum === 'Revolution CT' && a.method === 'bernoulli-cusum')!;
    expect(ge.at).toBe('2024-05-17T02:28:56Z');
  });
});

describe('performance drift against delayed labels', () => {
  it('concordance falls between windows and the discordance CUSUM alarms', () => {
    const p = performanceDrift(splitWindows(RECORDS));
    expect(p.baseline.agreement.estimate).toBeCloseTo(0.9047619047619048, 12);
    expect(p.monitoring.agreement.estimate).toBeCloseTo(0.7479674796747967, 12);
    expect(p.test.z).toBeCloseTo(2.53522158240122, 8);
    expect(p.test.p).toBeCloseTo(0.011237621839716284, 6);
    expect(p.cusum.alarms).toEqual([79]);
    expect(p.labelLag.labelled).toBe(194);
    expect(p.labelLag.pending).toBe(6);
    expect(p.labelLag.medianDays).toBeCloseTo(1.0047453703703704, 9);
    expect(p.labelLag.p90Days).toBeCloseTo(1.8593055555555558, 9);
  });

  it('can index by label date instead of exam date', () => {
    const p = performanceDrift(splitWindows(RECORDS, {}, 'label'), { indexBy: 'label' });
    expect(p.indexBy).toBe('label');
    expect(p.baseline.agreement.n + p.monitoring.agreement.n).toBe(186);
  });
});

describe('monitorDrift', () => {
  it('collects alarms from all three layers with documented parameters', () => {
    const d = monitorDrift(RECORDS, { stratifyBy: 'scannerModel' });
    const layers = new Set(d.alarms.map((a) => a.layer));
    expect(layers).toEqual(new Set(['input', 'output', 'performance']));
    expect(d.alarms.some((a) => a.layer === 'input' && a.field === 'softwareVersion')).toBe(true);
    expect(d.parameters).toEqual(DRIFT_DEFAULTS);
    for (const a of d.alarms) expect(a.message.length).toBeGreaterThan(10);
  });
});
