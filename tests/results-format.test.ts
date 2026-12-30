/**
 * How the results page words and formats the results engine's output (#258
 * S3; strict review §6 "every number shown has its interval, its n and its
 * unit"; medical review §2 "Verdict wording that never overstates"; decision 1:
 * no verdict from an amendment made after results were seen).
 *
 * The measures here are written by hand (pure formatting). Wilson bounds that
 * appear as numbers are statsmodels 0.15.0 `proportion_confint(x, n,
 * alpha=0.05, method='wilson')`; the sample-size line is Buderer (1996), Acad
 * Emerg Med 3:895-900, n = z²·p(1 − p)/W².
 */
import { describe, expect, it } from 'vitest';
import type { MatchingPlan } from '../src/lib/plan/plan';
import type { AucMeasure, BootstrapInterval, McNemarSide, PairedAuc, ProportionMeasure } from '../src/lib/results/engine';
import {
  extraNeeded,
  pText,
  showAuc,
  showDeltaAuc,
  showMcNemar,
  showProportion,
  toleranceText,
  verdictFor,
  VERDICT_HEADLINES,
  type Shown,
} from '../src/lib/results/format';
import { checkReloaded, expectedFiles, fingerprintProblem } from '../src/lib/results/reload';

const BANNED = /\b(validated|approved|certified|pre-?registered|proves|guarantees|safe|clinically proven|ready for use|equivalent to a radiologist|the same|no difference)\b/i;

function boot(over: Partial<BootstrapInterval> = {}): BootstrapInterval {
  return {
    method: 'cluster-bootstrap',
    resampled: 'patient',
    low: 0.5,
    high: 0.96,
    B: 2000,
    seed: 1,
    prng: 'mulberry32',
    alpha: 0.05,
    clusters: 6,
    units: 8,
    validDraws: 2000,
    degenerateDraws: 0,
    pValue: null,
    pBelow: false,
    estimable: true,
    reason: null,
    warnings: [],
    ...over,
  };
}

function prop(over: Partial<ProportionMeasure> = {}): ProportionMeasure {
  // 7 of 8: statsmodels Wilson (0.5291118177871466, 0.9775825085499434).
  return {
    kind: 'proportion',
    metric: 'sensitivity',
    label: 'Sensitivity',
    denominatorLabel: 'reference-positive exams',
    unit: 'exam',
    scale: 1,
    numerator: 7,
    denominator: 8,
    estimate: 0.875,
    wilson: { method: 'wilson', low: 0.5291118177871466, high: 0.9775825085499434, note: null },
    bootstrap: boot(),
    primaryInterval: 'wilson',
    reason: null,
    ...over,
  };
}

function auc(over: Partial<AucMeasure> = {}): AucMeasure {
  return {
    kind: 'auc',
    metric: 'auc',
    label: 'AUC',
    unit: 'exam',
    positives: 12,
    negatives: 20,
    estimate: 0.8125,
    delong: { low: 0.66, high: 0.96, se: 0.07 },
    delongReason: null,
    bootstrap: boot({ low: 0.65, high: 0.95 }),
    primaryInterval: 'delong',
    reason: null,
    ...over,
  };
}

const everyPart = (s: Shown) => {
  for (const k of ['value', 'interval', 'n', 'unit'] as const) expect(s[k].trim(), k).not.toBe('');
};

describe('every number has its interval, its n and its unit (strict review §6)', () => {
  it('sensitivity: percent, the primary interval with its method, the other beside it, x of n', () => {
    const s = showProportion(prop(), 0.05);
    expect(s).toEqual({
      value: '87.5%',
      interval: '95% CI 52.9% to 97.8% (Wilson)',
      other: '95% CI 50.0% to 96.0% (patient bootstrap)',
      n: '7 of 8 reference-positive exams',
      unit: 'exam',
    });
  });

  it('several exams per patient: the patient bootstrap first, Wilson beside it with its caveat', () => {
    const s = showProportion(
      prop({ primaryInterval: 'cluster-bootstrap', wilson: { method: 'wilson', low: 0.529, high: 0.978, note: 'Assumes the exams are independent; some patients have more than one exam.' } }),
      0.05,
    );
    expect(s.interval).toBe('95% CI 50.0% to 96.0% (patient bootstrap)');
    expect(s.other).toBe('95% CI 52.9% to 97.8% (Wilson, assumes independent exams)');
  });

  it('false alarms per negative exam and per 100 exams carry their own unit', () => {
    const rate = showProportion(
      prop({ metric: 'false-alarm-rate', label: 'False alarms per negative exam', denominatorLabel: 'reference-negative exams', numerator: 4, denominator: 15, estimate: 4 / 15, wilson: { method: 'wilson', low: 0.10897453325692366, high: 0.5195043405598057, note: null }, bootstrap: boot({ low: 0.08, high: 0.5 }) }),
      0.05,
    );
    expect(rate.value).toBe('0.267 per negative exam');
    expect(rate.interval).toBe('95% CI 0.109 to 0.520 (Wilson)');
    expect(rate.n).toBe('4 of 15 reference-negative exams');
    const per100 = showProportion(
      prop({ metric: 'false-alarms-per-100', label: 'False alarms per 100 exams', denominatorLabel: 'exams', scale: 100, numerator: 4, denominator: 23, estimate: (4 / 23) * 100, wilson: { method: 'wilson', low: 6.978653563062565, high: 37.13764764022614, note: null }, bootstrap: boot({ low: 4.2, high: 35, resampled: 'unit' }) }),
      0.05,
    );
    expect(per100.value).toBe('17.4 per 100 exams');
    expect(per100.interval).toBe('95% CI 7.0 to 37.1 per 100 exams (Wilson)');
    expect(per100.other).toBe('95% CI 4.2 to 35.0 per 100 exams (exam bootstrap)');
    expect(per100.n).toBe('4 of 23 exams');
  });

  it('a number that cannot be estimated still says why, with its n and unit; never 0', () => {
    const s = showProportion(prop({ numerator: 0, denominator: 0, estimate: null, wilson: { method: 'wilson', low: null, high: null, note: null }, bootstrap: boot({ low: null, high: null, estimable: false, reason: 'No patients to resample.' }), reason: 'Not estimable: no reference-positive exams.' }), 0.05);
    everyPart(s);
    expect(s.value).toBe('Not estimable');
    expect(s.interval).toBe('Not estimable: no reference-positive exams.');
    expect(s.n).toBe('0 of 0 reference-positive exams');
    expect(s.value).not.toMatch(/\b0(\.0)?%/);
  });

  it('a bootstrap that could not be estimated says so, beside a Wilson interval that could', () => {
    const s = showProportion(prop({ bootstrap: boot({ low: null, high: null, estimable: false, reason: 'Every resample had no positive exam.' }) }), 0.05);
    expect(s.other).toBe('Patient bootstrap not estimable: Every resample had no positive exam.');
  });

  it('the interval level follows the plan’s alpha', () => {
    expect(showProportion(prop(), 0.1).interval).toMatch(/^90% CI /);
    expect(showProportion(prop(), 0.01).interval).toMatch(/^99% CI /);
  });

  it('AUC: three decimals, DeLong or bootstrap, and both class counts as n', () => {
    expect(showAuc(auc(), 0.05)).toEqual({
      value: '0.813',
      interval: '95% CI 0.660 to 0.960 (DeLong)',
      other: '95% CI 0.650 to 0.950 (patient bootstrap)',
      n: '12 reference-positive and 20 reference-negative exams',
      unit: 'exam',
    });
    const few = showAuc(auc({ positives: 4, delong: null, delongReason: 'DeLong needs at least 10 reference-positive and 10 reference-negative exams; this has 4 and 20. The AUCs are given without a DeLong interval or test.', primaryInterval: 'delong' }), 0.05);
    everyPart(few);
    expect(few.interval).toBe('95% CI 0.650 to 0.950 (patient bootstrap)');
    expect(few.other).toBe('No DeLong interval: DeLong needs at least 10 reference-positive and 10 reference-negative exams; this has 4 and 20.');
  });

  it('paired ΔAUC: signed, with the cluster interval and its p; or "not tested" with the engine’s reason', () => {
    const base: PairedAuc = {
      positives: 12,
      negatives: 20,
      aucA: 0.81,
      aucB: 0.76,
      difference: 0.05,
      delong: { low: -0.02, high: 0.12, se: 0.035, z: 1.43, pValue: 0.1527 },
      delongReason: null,
      bootstrap: boot({ low: -0.03, high: 0.13, pValue: 0.17, pBelow: false }),
      primaryInterval: 'cluster-bootstrap',
    };
    const d = showDeltaAuc(base, 0.05, 'exam');
    expect(d.value).toBe('+0.050 (0.810 − 0.760)');
    expect(d.interval).toBe('95% CI −0.030 to +0.130, p = 0.170 (patient bootstrap)');
    expect(d.other).toBe('95% CI −0.020 to +0.120, p = 0.153 (paired DeLong)');
    expect(d.n).toBe('12 reference-positive and 20 reference-negative exams');
    const short = showDeltaAuc({ ...base, delong: null, delongReason: 'DeLong needs at least 10 reference-positive and 10 reference-negative exams; this has 8 and 15. The AUCs are given without a DeLong interval or test.' }, 0.05, 'exam');
    expect(short.other).toBe('Paired DeLong not tested: DeLong needs at least 10 reference-positive and 10 reference-negative exams; this has 8 and 15.');
    const zeroVar = showDeltaAuc({ ...base, delong: { low: 0.5, high: 0.5, se: 0, z: null, pValue: null }, delongReason: 'The DeLong variance of the difference is 0 here, so the test is undefined: no p-value.' }, 0.05, 'exam');
    expect(zeroVar.other).toBe('Paired DeLong: The DeLong variance of the difference is 0 here, so the test is undefined: no p-value.');
  });

  it('McNemar: exact p on one side, its discordant pairs as n, the paired difference as the interval', () => {
    const side: McNemarSide = {
      population: 'reference-positive',
      measure: 'sensitivity',
      n: 8,
      bothCorrect: 3,
      onlyA: 2,
      onlyB: 0,
      neither: 3,
      discordant: 2,
      pExact: 0.5,
      pMid: 0.25,
      note: null,
      difference: { estimate: 0.25, low: -0.1, high: 0.59 },
    };
    const s = showMcNemar(side, 0.05, 'exam', { a: 'Product A', b: 'Product B' });
    expect(s).toEqual({
      value: 'exact McNemar p = 0.500',
      interval: 'Difference Product A − Product B +25.0%, 95% CI −10.0% to +59.0% (Newcombe, paired)',
      other: 'Mid-p 0.250.',
      n: '8 reference-positive exams: only Product A right on 2, only Product B right on 0',
      unit: 'exam',
    });
    const none = showMcNemar({ ...side, onlyA: 0, onlyB: 0, discordant: 0, pExact: 1, pMid: 1, note: 'No discordant pairs: the two products made the same call on every reference-positive exam, so the test cannot show a difference.', difference: { estimate: 0, low: -0.3, high: 0.3 } }, 0.05, 'exam', { a: 'Product A', b: 'Product B' });
    expect(none.other).toBe('No discordant pairs: the two products made the same call on every reference-positive exam, so the test cannot show a difference. Mid-p 1.000.');
  });
});

describe('p-values are never 0', () => {
  it.each([
    [0.5, false, 0.05, 'p = 0.500'],
    [0.00001, false, 0.05, 'p < 0.001'],
    [0, false, 0.05, 'p < 0.001'],
    [1, false, 0.05, 'p = 1.000'],
    [0.0005, true, 0.05, 'p < 0.0005'],
    [0.0004, false, 0.001, 'p = 0.0004'],
  ])('p %s (below: %s, alpha %s) → %s', (p, below, alpha, want) => {
    expect(pText(p, alpha, below)).toBe(want);
    expect(pText(p, alpha, below)).not.toMatch(/p = 0(\.0+)?$/);
  });
});

describe('the verdict vocabulary (medical review §2, decision 1)', () => {
  const target = (metric: ProportionMeasure['metric'], t: number) => ({ metric, target: t });

  it('has exactly the fixed headlines, none with a banned word', () => {
    expect(Object.values(VERDICT_HEADLINES).sort()).toEqual(
      [
        'Did not meet the pre-specified target',
        'Inconclusive',
        'Met the pre-specified target',
        'No target was set in the plan, so no verdict is given',
        'No verdict: secondary analysis, plan amended after results were seen',
        'No verdict: the primary endpoint could not be estimated',
      ].sort(),
    );
    for (const h of Object.values(VERDICT_HEADLINES)) expect(h).not.toMatch(BANNED);
  });

  it('higher is better (sensitivity): met when the whole interval is at or above the target', () => {
    expect(verdictFor(prop(), target('sensitivity', 0.5), { allowed: true, alpha: 0.05 }).kind).toBe('met');
    expect(verdictFor(prop(), target('sensitivity', 0.529), { allowed: true, alpha: 0.05 }).kind).toBe('met');
    expect(verdictFor(prop(), target('sensitivity', 0.98), { allowed: true, alpha: 0.05 }).kind).toBe('not-met');
    const inc = verdictFor(prop(), target('sensitivity', 0.9), { allowed: true, alpha: 0.05 });
    expect(inc.kind).toBe('inconclusive');
    expect(inc.headline).toBe('Inconclusive');
    expect(inc.detail).toContain('Target: sensitivity at least 90.0%. The 95% interval is 52.9% to 97.8% (Wilson): it crosses the target.');
  });

  it('lower is better (false alarms): met when the whole interval is at or below the target', () => {
    const fa = prop({ metric: 'false-alarms-per-100', label: 'False alarms per 100 exams', denominatorLabel: 'exams', scale: 100, numerator: 4, denominator: 23, estimate: 17.39, wilson: { method: 'wilson', low: 6.98, high: 37.14, note: null } });
    expect(verdictFor(fa, target('false-alarms-per-100', 40), { allowed: true, alpha: 0.05 }).kind).toBe('met');
    expect(verdictFor(fa, target('false-alarms-per-100', 5), { allowed: true, alpha: 0.05 }).kind).toBe('not-met');
    const inc = verdictFor(fa, target('false-alarms-per-100', 20), { allowed: true, alpha: 0.05 });
    expect(inc.kind).toBe('inconclusive');
    expect(inc.detail).toContain('Target: at most 20.0 false alarms per 100 exams.');
  });

  it('uses the primary interval (the patient bootstrap when it is primary)', () => {
    const p = prop({ primaryInterval: 'cluster-bootstrap', bootstrap: boot({ low: 0.6, high: 0.95 }) });
    // Wilson's lower bound 0.529 is below 0.55; the bootstrap's 0.60 is above it.
    expect(verdictFor(p, target('sensitivity', 0.55), { allowed: true, alpha: 0.05 }).kind).toBe('met');
  });

  it('no target, not estimable, and an amendment made after results were seen give no verdict', () => {
    expect(verdictFor(prop(), { metric: 'sensitivity', target: null }, { allowed: true, alpha: 0.05 })).toMatchObject({ kind: 'no-target', headline: 'No target was set in the plan, so no verdict is given' });
    expect(verdictFor(prop({ estimate: null, reason: 'Not estimable: no reference-positive exams.' }), target('sensitivity', 0.9), { allowed: true, alpha: 0.05 }).kind).toBe('not-estimable');
    const w = verdictFor(prop(), target('sensitivity', 0.5), { allowed: false, alpha: 0.05 });
    expect(w.kind).toBe('withheld');
    expect(w.headline).toBe('No verdict: secondary analysis, plan amended after results were seen');
    expect(w.detail).toBeNull();
  });

  it('inconclusive says how many more units would be needed (Buderer 1996)', () => {
    // Buderer (1996): sensitivity 0.90, half-width 0.05, z = 1.96 → 138.3, so 139 reference-positive exams.
    expect(extraNeeded({ estimate: 0.9, n: 0, target: 0.85, alpha: 0.05 })).toBe(139);
    expect(extraNeeded({ estimate: 0.9, n: 100, target: 0.85, alpha: 0.05 })).toBe(39);
    expect(extraNeeded({ estimate: 0.9, n: 200, target: 0.85, alpha: 0.05 })).toBe(0);
    expect(extraNeeded({ estimate: 1, n: 8, target: 0.9, alpha: 0.05 })).toBeNull();
    expect(extraNeeded({ estimate: 0.9, n: 8, target: 0.9, alpha: 0.05 })).toBeNull();
    // 7 of 8 against 0.80: ceil(1.959964² × 0.875 × 0.125 / 0.075²) = 75 positives, so 67 more.
    const inc = verdictFor(prop(), target('sensitivity', 0.8), { allowed: true, alpha: 0.05 });
    expect(inc.detail).toContain('About 67 more reference-positive exams would be needed for an interval of ±7.5 points, if the estimate stayed at 87.5% (normal approximation).');
  });
});

describe('the matching tolerance, in words', () => {
  const m = (over: Partial<MatchingPlan>): MatchingPlan => ({
    criterion: 'iou',
    threshold: 0.3,
    unit: 'ratio',
    assignment: 'greedy-score',
    tieBreak: 'score-desc-then-iou-desc-then-id',
    duplicates: 'false-alarm',
    mpp: null,
    ...over,
  });
  it.each<[Partial<MatchingPlan>, string]>([
    [{}, 'A mark matches a reference finding when their IoU is at least 0.3. Marks are matched greedily by score; a second mark on a matched finding counts as a false alarm.'],
    [{ criterion: 'centre-in-box', threshold: 0, unit: 'px', duplicates: 'ignore' }, 'A mark matches a reference finding when its centre lies inside the reference box. Marks are matched greedily by score; a second mark on a matched finding is ignored.'],
    [{ criterion: 'centre-distance', threshold: 7.5, unit: 'mm', assignment: 'max-cardinality' }, 'A mark matches a reference finding when their centres are at most 7.5 mm apart. Marks are matched to give the most matches; a second mark on a matched finding counts as a false alarm.'],
    [{ criterion: 'point-in-dilated-polygon', threshold: 5, unit: 'um', mpp: { x: 0.252, y: 0.252, source: 'file' } }, 'A mark matches a reference finding when its point lies inside the reference outline grown by 5 µm (0.252 × 0.252 µm per pixel, from the slide file). Marks are matched greedily by score; a second mark on a matched finding counts as a false alarm.'],
  ])('%o', (over, want) => {
    expect(toleranceText(m(over))).toBe(want);
  });
});

describe('every formatted string avoids the banned words', () => {
  it('in all of the above', () => {
    const all = [showProportion(prop(), 0.05), showAuc(auc(), 0.05)].flatMap((s) => Object.values(s).filter((v): v is string => typeof v === 'string'));
    for (const s of all) expect(s).not.toMatch(BANNED);
  });
});

describe('loading a locked study’s files again (#258 S3)', () => {
  const fp = {
    schema: 'tamias.data-fingerprint.v1' as const,
    files: [
      { role: 'output' as const, productId: 'B', format: 'csv' as const, size: 90, bytesSha256: 'b'.repeat(64), contentSha256: 'c'.repeat(64) },
      { role: 'cases' as const, productId: null, format: 'csv' as const, size: 100, bytesSha256: 'd'.repeat(64), contentSha256: 'e'.repeat(64) },
      { role: 'reference' as const, productId: null, format: 'csv' as const, size: 80, bytesSha256: 'f'.repeat(64), contentSha256: '1'.repeat(64) },
      { role: 'output' as const, productId: 'A', format: 'csv' as const, size: 95, bytesSha256: '2'.repeat(64), contentSha256: '3'.repeat(64) },
    ],
    slides: null,
    slideBytes: 'none' as const,
  };
  const plan = { domain: 'radiology' as const, products: [{ id: 'A', name: 'Product A', version: '1' }, { id: 'B', name: 'Product B', version: '2' }] };

  it('asks for the locked files in a fixed order, by the names the person knows', () => {
    expect(expectedFiles(fp, plan).map((f) => f.label)).toEqual(['Case list', 'Reference', 'Outputs of Product A', 'Outputs of Product B']);
    expect(expectedFiles(fp, { ...plan, domain: 'pathology' })[2]!.label).toBe('Scores of Product A');
  });

  it('accepts the same file, and the same content saved again; refuses another file and says which and why', () => {
    const [cases] = expectedFiles(fp, plan);
    expect(checkReloaded(cases!, { size: 100, bytesSha256: 'd'.repeat(64), contentSha256: 'e'.repeat(64) })).toEqual({ ok: true, note: null });
    const again = checkReloaded(cases!, { size: 102, bytesSha256: '9'.repeat(64), contentSha256: 'e'.repeat(64) });
    expect(again.ok).toBe(true);
    expect(again.ok && again.note).toMatch(/^Saved again/);
    const other = checkReloaded(cases!, { size: 101, bytesSha256: '9'.repeat(64), contentSha256: '8'.repeat(64) });
    expect(other).toEqual({
      ok: false,
      message:
        'Case list: refused. This is not the file the plan was locked with: its content hash is 888888888888… instead of eeeeeeeeeeee… (101 bytes instead of 100). Load the file the study was locked on; different data would be a new study.',
    });
  });

  it('checks the joined files against the locked fingerprint as a whole', () => {
    expect(fingerprintProblem(fp, fp)).toBeNull();
    expect(fingerprintProblem(fp, { ...fp, files: fp.files.slice(1) })).toMatch(/do not match the locked data fingerprint/);
    expect(fingerprintProblem(fp, null)).toMatch(/cannot be joined/);
  });
});

describe('a bootstrap interval of zero width (UI test 2, finding 2)', () => {
  // 7 of 7 found in every resample: the bootstrap's limits are equal. It stays primary when the plan says so,
  // but says that it shows no spread; the Wilson interval beside it is unchanged.
  const ZERO = 'zero width: the resamples give no spread, so this interval does not show the uncertainty';
  it('says so on the primary line and keeps the plan’s primary method first', () => {
    const m = prop({ numerator: 7, denominator: 7, estimate: 1, primaryInterval: 'cluster-bootstrap', bootstrap: boot({ low: 1, high: 1 }), wilson: { method: 'wilson', low: 0.646, high: 1, note: null } });
    const s = showProportion(m, 0.05);
    expect(s.interval).toBe(`95% CI 100.0% to 100.0% (patient bootstrap; ${ZERO})`);
    expect(s.other).toBe('95% CI 64.6% to 100.0% (Wilson)');
  });
  it('as the other line too, and not for an interval with width', () => {
    const m = prop({ primaryInterval: 'wilson', bootstrap: boot({ low: 0, high: 0 }) });
    expect(showProportion(m, 0.05).other).toBe(`95% CI 0.0% to 0.0% (patient bootstrap; ${ZERO})`);
    expect(showProportion(prop(), 0.05).other).not.toContain('zero width');
  });
});
