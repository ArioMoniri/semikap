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
  fieldSharesByPeriod,
  inputDrift,
  monitorDrift,
  outputDrift,
  pageHinkley,
  performanceDrift,
  splitWindows,
  type Windows,
} from '../src/lib/monitor/drift';
import { parseMonitorNdjson, type MonitorRecord } from '../src/lib/monitor/schema';

const sample = parseMonitorNdjson(readFileSync('examples/monitoring/sample.ndjson', 'utf8'));
const RECORDS: MonitorRecord[] = sample.records;

describe('SPC primitives (research brief vectors)', () => {
  const x = [0.1, 0.09, 0.11, 0.12, 0.08, 0.1, 0.14, 0.15, 0.16, 0.15, 0.17, 0.16, 0.18];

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

  it('Page-Hinkley against a fixed baseline mean', () => {
    // Python loop: m += x - 0.1 - 0.005; PH = m - min(m) (including 0).
    const r = pageHinkley(x, { mean: 0.1, delta: 0.005, lambda: 0.1 });
    const want = [0, 0, 0.004999999999999994, 0.019999999999999983, 0, 0, 0.03500000000000001, 0.08, 0.135, 0.18, 0.245, 0.3, 0.375];
    r.ph.forEach((v, i) => expect(v).toBeCloseTo(want[i]!, 12));
    expect(r.alarms).toEqual([8]);
  });

  it('re-arms only after the statistic returns to zero (no repeat alarms within an excursion)', () => {
    // w+ = ln 5 = 1.609, w- = ln(0.5/0.9) = -0.588. After four 1s S = 6.44.
    const run = (zeros: number) =>
      bernoulliCusum([1, 1, 1, 1, ...Array<0>(zeros).fill(0), 1, 1, 1, 1], { p0: 0.1, p1: 0.5, h: 2 });
    // Ten 0s bring S to 0.56 (below h, above 0): the second burst is the same excursion.
    expect(run(10).alarms).toEqual([1]);
    // Twelve 0s reset S to 0, so the second burst is a new alarm.
    expect(run(12).alarms).toEqual([1, 17]);
  });
});

describe('windows', () => {
  it('defaults to the earliest third as baseline', () => {
    const w = splitWindows(RECORDS);
    expect(w.baseline).toHaveLength(66);
    expect(w.monitoring).toHaveLength(134);
    expect(w.baseline.at(-1)!.examDate).toBe('2024-02-22T18:23:42Z');
    expect(w.monitoring[0]!.examDate).toBe('2024-02-23T21:07:29Z');
    expect(w.config).toEqual({ baselineFraction: 1 / 3 });
  });

  it('refuses a baseline window with no end unless a monitoring window is given', () => {
    expect(() => splitWindows(RECORDS, { baseline: { from: '2024-01-01' } })).toThrow(/baseline window needs an end date/);
    expect(() => splitWindows(RECORDS, { baseline: { from: '2024-03-01', to: '2024-02-01' } })).toThrow(/starts after it ends/);
    expect(() => splitWindows(RECORDS, { baseline: { to: 'soon' } })).toThrow(/not a date/);
    const w = splitWindows(RECORDS, { baseline: { from: '2024-01-01' }, monitoring: { from: '2024-04-01' } });
    expect(w.monitoring.every((r) => r.examDate >= '2024-04-01')).toBe(true);
  });

  it('accepts explicit date windows (from inclusive, to exclusive)', () => {
    const w = splitWindows(RECORDS, { baseline: { to: '2024-04-01' }, monitoring: { from: '2024-04-01' } });
    expect(w.baseline.every((r) => r.examDate < '2024-04-01')).toBe(true);
    expect(w.monitoring.every((r) => r.examDate >= '2024-04-01')).toBe(true);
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
    expect(by('sliceThickness').kind).toBe('numeric');
    expect(by('sliceThickness').ks!.d).toBeCloseTo(0.291044776119403, 10);
    expect(by('sliceThickness').ks!.p).toBeCloseTo(0.0008367842429013613, 10);
    expect(by('sliceThickness').alarm).toBe(true);
    expect(by('kvp').ks!.p).toBeCloseTo(0.9999998189206548, 8);
    expect(by('kvp').alarm).toBe(false);
  });

  it('adjusts the field tests for multiplicity with Holm', () => {
    const tested = res.fields.filter((f) => f.pAdjusted !== undefined);
    const raw = tested.map((f) => (f.kind === 'numeric' ? f.ks!.p : f.chi2!.p));
    expect(tested.length).toBeGreaterThan(5);
    // The smallest p-value is multiplied by the number of tests.
    const sw = by('softwareVersion');
    expect(Math.min(...raw)).toBe(sw.chi2!.p);
    expect(sw.pAdjusted).toBeCloseTo(sw.chi2!.p * tested.length, 15);
    for (const f of tested) expect(f.pAdjusted!).toBeGreaterThanOrEqual(f.kind === 'numeric' ? f.ks!.p : f.chi2!.p);
    expect(res.alarms.find((a) => a.field === 'softwareVersion' && a.method === 'chi-square')!.message).toMatch(/Holm-adjusted p/);
  });

  it('words alarms with field labels, not record field names', () => {
    const msgs = res.alarms.filter((a) => a.layer === 'input').map((a) => a.message);
    expect(msgs.some((m) => m.startsWith('Software version: '))).toBe(true);
    for (const m of msgs) expect(m).not.toMatch(/^(softwareVersion|convolutionKernel|sliceThickness|stationName|modelName|kvp):/);
  });

  it('marks too-small windows as not tested instead of guessing', () => {
    const tiny = inputDrift(splitWindows(RECORDS.slice(0, 12)));
    expect(tiny.fields.every((f) => f.status === 'insufficient-data')).toBe(true);
  });
});

function mk(i: number, stationName: string, ai: 'positive' | 'negative' = 'negative'): MonitorRecord {
  return {
    schema: 'tamias.monitor.v2',
    accessionNumber: `e${String(i).padStart(15, '0')}`,
    examDate: new Date(Date.UTC(2024, 0, 1) + i * 3_600_000).toISOString(),
    stationName,
    aiResult: { model: 'm', swVersion: '1', result: ai },
  };
}

function windows(baseline: MonitorRecord[], monitoring: MonitorRecord[]): Windows {
  return { baseline, monitoring, config: {} };
}

describe('input drift on sparse categories', () => {
  it('a new value seen on fewer than 5 exams is a warning, not an alarm', () => {
    const base = Array.from({ length: 40 }, (_, i) => mk(i, 'CT-1'));
    const mon = [...Array.from({ length: 38 }, (_, i) => mk(100 + i, 'CT-1')), mk(200, 'CT-9'), mk(201, 'CT-9')];
    const res = inputDrift(windows(base, mon));
    const st = res.fields.find((f) => f.field === 'stationName')!;
    expect(st.newCategories).toEqual(['CT-9']);
    expect(st.alarm).toBe(false);
    const alarms = res.alarms.filter((a) => a.field === 'stationName');
    expect(alarms.length).toBeGreaterThan(0);
    expect(alarms.every((a) => a.severity === 'warning')).toBe(true);
    expect(alarms.find((a) => a.method === 'new-category')!.message).toMatch(/2 exams/);
  });

  it('a new value on 5 or more exams is an alarm', () => {
    const base = Array.from({ length: 40 }, (_, i) => mk(i, 'CT-1'));
    const mon = [...Array.from({ length: 35 }, (_, i) => mk(100 + i, 'CT-1')), ...Array.from({ length: 5 }, (_, i) => mk(200 + i, 'CT-9'))];
    const res = inputDrift(windows(base, mon));
    expect(res.alarms.find((a) => a.field === 'stationName' && a.method === 'new-category')!.severity).toBe('alarm');
  });

  it('pools categories with expected counts below 5 before the chi-square test', () => {
    // Two rare stations (1 + 2 exams) next to two common ones.
    const base = [...Array.from({ length: 20 }, (_, i) => mk(i, 'A')), ...Array.from({ length: 19 }, (_, i) => mk(50 + i, 'B')), mk(90, 'R1')];
    const mon = [...Array.from({ length: 19 }, (_, i) => mk(100 + i, 'A')), ...Array.from({ length: 19 }, (_, i) => mk(150 + i, 'B')), mk(190, 'R2'), mk(191, 'R2')];
    const st = inputDrift(windows(base, mon)).fields.find((f) => f.field === 'stationName')!;
    expect(st.pooled).toEqual(['R1', 'R2']);
    // A, B and the pooled "(other)" category: df 2.
    expect(st.chi2!.df).toBe(2);
    expect(st.sparse).toBe(true);
  });
});

describe('rate detectors near the top of the scale', () => {
  it('skips the upward detectors when the baseline rate leaves no room to rise', () => {
    const base = Array.from({ length: 200 }, (_, i) => mk(i, 'CT-1', i === 0 ? 'negative' : 'positive'));
    const mon = Array.from({ length: 60 }, (_, i) => mk(300 + i, 'CT-1', 'negative'));
    const res = outputDrift(windows(base, mon));
    expect(res.baselineRate).toBeCloseTo(0.995, 12);
    expect(res.cusumUp.alarms).toEqual([]);
    expect(res.phUp.alarms).toEqual([]);
    expect(res.alarms.some((a) => a.direction === 'up')).toBe(false);
    expect(res.alarms.some((a) => a.direction === 'down')).toBe(true);
    expect(res.note).toMatch(/no room to rise/);
  });
});

describe('output drift on the fixture', () => {
  const res = outputDrift(splitWindows(RECORDS));

  it('Bernoulli CUSUM on the AI positive rate alarms in May 2024', () => {
    expect(res.baselineRate).toBeCloseTo(0.13636363636363635, 12);
    // One excursion: S stays above 0 after crossing h at exam 89, so it alarms once.
    expect(res.cusumUp.alarms).toEqual([89]);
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
    const strata = outputDrift(splitWindows(RECORDS), { stratifyBy: 'modelName' });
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
});

describe('monitorDrift', () => {
  it('collects alarms from all three layers with documented parameters', () => {
    const d = monitorDrift(RECORDS, { stratifyBy: 'modelName' });
    const layers = new Set(d.alarms.map((a) => a.layer));
    expect(layers).toEqual(new Set(['input', 'output', 'performance']));
    expect(d.alarms.some((a) => a.layer === 'input' && a.field === 'softwareVersion')).toBe(true);
    expect(d.parameters).toEqual(DRIFT_DEFAULTS);
    for (const a of d.alarms) expect(a.message.length).toBeGreaterThan(10);
  });
});

describe('what each alarm compared (#57)', () => {
  it('the agreement z-test records its p-value and α, from performanceDrift itself', () => {
    const atDefault = performanceDrift(splitWindows(RECORDS));
    // p = 0.011 is above α = 0.01: a warning, compared at 0.05.
    const warn = atDefault.alarms.find((a) => a.method === 'two-proportion-z')!;
    expect(warn).toMatchObject({ severity: 'warning', compared: 'p-value', threshold: 0.05, statisticName: 'z' });
    expect(warn.pValue).toBeCloseTo(0.011237621839716284, 6);
    const atFive = performanceDrift(splitWindows(RECORDS), { params: { alpha: 0.05 } });
    const alarm = atFive.alarms.find((a) => a.method === 'two-proportion-z')!;
    expect(alarm).toMatchObject({ severity: 'alarm', compared: 'p-value', threshold: 0.05 });
    expect(alarm.pValue!).toBeLessThan(alarm.threshold);
    expect(alarm.statistic).toBeCloseTo(2.53522158240122, 8);
  });

  it('sequential detectors, PSI and new categories mark "statistic" themselves; window tests mark "p-value"', () => {
    const d = monitorDrift(RECORDS, { stratifyBy: 'modelName' });
    const byStatistic = new Set(['bernoulli-cusum', 'page-hinkley', 'psi', 'new-category']);
    const byP = new Set(['ks', 'chi-square', 'two-proportion-z']);
    const seen = new Set(d.alarms.map((a) => a.method));
    expect([...seen].some((m) => byStatistic.has(m))).toBe(true);
    expect([...seen].some((m) => byP.has(m))).toBe(true);
    for (const a of d.alarms) {
      if (byStatistic.has(a.method)) expect(a.compared, a.method).toBe('statistic');
      if (byP.has(a.method)) {
        expect(a.compared, a.method).toBe('p-value');
        expect(a.pValue!, a.method).toBeLessThan(a.threshold);
      }
    }
  });
});

describe('fieldSharesByPeriod (Monitor › Inputs chart)', () => {
  it('gives each period shares that sum to 1, main values first', () => {
    const s = fieldSharesByPeriod(RECORDS, 'softwareVersion', 'month');
    expect(s.periods.map((p) => p.key)).toEqual(['2024-01', '2024-02', '2024-03', '2024-04', '2024-05', '2024-06']);
    for (const p of s.periods) {
      expect(p.shares).toHaveLength(s.values.length);
      expect(p.shares.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 12);
    }
    expect(s.periods.reduce((a, p) => a + p.n, 0)).toBe(RECORDS.length);
    expect(s.values).toContain('revo_ct_23');
  });

  it('pools values beyond the main ones into "Other values"', () => {
    const s = fieldSharesByPeriod(RECORDS, 'softwareVersion', 'month', { maxValues: 2 });
    expect(s.values).toHaveLength(3);
    expect(s.values[2]).toBe('Other values');
    for (const p of s.periods) expect(p.shares.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 12);
  });

  it('reference period bounds match splitWindows, by default and with a baseline end', () => {
    for (const cfg of [{}, { baseline: { to: '2024-03-01' } }]) {
      const w = splitWindows(RECORDS, cfg);
      const s = fieldSharesByPeriod(RECORDS, 'site', 'month', { windows: cfg });
      expect(s.reference).toEqual({ from: w.baseline[0]!.examDate, to: w.baseline[w.baseline.length - 1]!.examDate, n: w.baseline.length });
    }
  });

  it('numeric fields count each value, and the reference comes from all records even when fewer are shown', () => {
    const s = fieldSharesByPeriod(RECORDS, 'sliceThickness', 'month');
    expect(s.values.every((v) => v === 'Other values' || !Number.isNaN(Number(v)))).toBe(true);
    const late = RECORDS.filter((r) => r.examDate >= '2024-05-01');
    const shown = fieldSharesByPeriod(late, 'sliceThickness', 'month', { reference: s.reference });
    expect(shown.reference).toEqual(s.reference);
    expect(shown.periods.map((p) => p.key)).toEqual(['2024-05', '2024-06']);
  });
});
