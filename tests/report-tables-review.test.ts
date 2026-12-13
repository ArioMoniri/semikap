import { describe, expect, it } from 'vitest';
import { buildReportFiles } from '../src/lib/benchmark/report-tables';
import { pseudonym } from '../src/lib/benchmark/export-privacy';
import type { BenchmarkRecord } from '../src/lib/benchmark/types';
import type { SegMetrics } from '../src/lib/metrics/segmentation';

// The report after the review of PR #196. Made-up scores; every expected p-value and interval is
// SciPy 1.18 (the call is written next to it) or worked out by hand in the comment.

const SALT = 's'.repeat(64);
const ds = (name: string) => pseudonym(SALT, 'dataset', name);

function seg(label: number, dice: number, extra: Partial<SegMetrics> = {}): SegMetrics {
  return { label, dice, iou: dice, precision: 1, recall: 1, f1: dice, tp: 1, fp: 0, fn: 0, refVoxels: 1, predVoxels: 1, volumeDiffMl: 0, volumetricSimilarity: 1, hd95Mm: 1 - dice, assdMm: 0, ...extra };
}

function rec(model: string, dsName: string, caseId: string, segmentation: SegMetrics[], extra: Partial<BenchmarkRecord> = {}): BenchmarkRecord {
  return {
    schema: 'tamias.benchmark.v1',
    id: `${model}|${dsName}|${caseId}`,
    profileId: 'p',
    datasetName: dsName,
    task: 'segmentation',
    model: { name: model, version: '1', sha256: model },
    case: { caseId, imageName: caseId },
    runtime: { provider: 'cpu', inferMs: 1000, totalMs: 1 },
    segmentation,
    createdAt: '',
    appVersion: 'x',
    ...extra,
  };
}
const LT = { labelGroups: 'liver-tumour' as const };
const cases = (n: number) => Array.from({ length: n }, (_, i) => `c${i + 1}`);
const row = (csv: string, start: string) => csv.split('\n').find((l) => l.startsWith(start));

describe('H2: the power note comes from the p-values the report shows', () => {
  it('tied differences: normal approximation, significant after Holm, and no "cannot reach significance"', async () => {
    // HD95 1, 2, 3 mm for A, B, C on 7 cases: every |d| is tied, so the exact test does not apply.
    // scipy.stats.wilcoxon([1]*7, method='approx', correction=True).pvalue = 0.010733416102997193
    const rs = cases(7).flatMap((c) => ['A', 'B', 'C'].map((m, j) => rec(m, 'crlm', c, [seg(1, 0.9, { hd95Mm: j + 1 })], LT)));
    const f = await buildReportFiles(rs, { salt: SALT });
    const d = await ds('crlm');
    const pw = f[`pairwise_${d}_whole_liver_hd95Mm.csv`]!;
    expect(pw.split('\n')[0]).toBe('model_a,model_b,mean_diff_a_minus_b,p_raw,p_holm,significant_0.05,method');
    expect(Number(row(pw, 'A@1,B@1')!.split(',')[3])).toBeCloseTo(0.010733416102997193, 6);
    expect(row(pw, 'A@1,B@1')!.endsWith(',true,normal')).toBe(true);
    const md = f['REPORT.md']!;
    expect(md).not.toMatch(/cannot|can reach significance|by construction|smallest attainable/);
    expect(md).toContain('3/3 pairwise Wilcoxon comparisons significant after Holm (0 exact, 3 normal approximation)');
    expect(row(f['friedman.csv']!, `${d},whole_liver,hd95Mm,`)!.split(',')[15]).toBe('0.0107334');
  });

  it('no ties, n = 5: exact test; the note gives the exact bound 2/2^5 against the Holm threshold', async () => {
    // d = 0.10, 0.12, …, 0.18: scipy.stats.wilcoxon(d, method='exact').pvalue = 0.0625 = 2/2^5.
    const rs = cases(5).flatMap((c, i) => [rec('A', 'crlm', c, [seg(1, 0.9 + 0.01 * i)], LT), rec('B', 'crlm', c, [seg(1, 0.8 - 0.01 * i)], LT)]);
    const f = await buildReportFiles(rs, { salt: SALT });
    const pw = f[`pairwise_${await ds('crlm')}_whole_liver_dice.csv`]!;
    expect(row(pw, 'A@1,B@1')!.split(',')[3]).toBe('0.0625');
    expect(row(pw, 'A@1,B@1')!.endsWith(',false,exact')).toBe(true);
    expect(f['REPORT.md']).toContain(
      'Every pair was tested exactly (no ties or zero differences): with n = 5 the exact signed-rank test cannot give a two-sided p below 2/2^5 = 0.0625, above the first Holm threshold 0.05/1 = 0.05, so no pair could reach significance at this sample size.'
    );
  });
});

describe('M1: Iman-Davenport, small-N note, Nemenyi only after rejection', () => {
  it('not rejected: F and p reported, Nemenyi not applied', async () => {
    // Dice per case (A, B, C): (.9,.8,.7) (.7,.9,.8) (.8,.7,.9) (.9,.8,.7).
    // scipy.stats.friedmanchisquare: χ² = 0.5, p = 0.7788007830714049.
    // Iman-Davenport F = (N−1)χ²/(N(k−1)−χ²) = 3·0.5/7.5 = 0.2, df (2, 6): scipy.stats.f.sf(0.2, 2, 6) = 0.823974609375.
    const M = [[0.9, 0.8, 0.7], [0.7, 0.9, 0.8], [0.8, 0.7, 0.9], [0.9, 0.8, 0.7]];
    const rs = M.flatMap((v, i) => ['A', 'B', 'C'].map((m, j) => rec(m, 'crlm', `c${i}`, [seg(1, v[j]!)], LT)));
    const f = await buildReportFiles(rs, { salt: SALT });
    const head = f['friedman.csv']!.split('\n')[0]!.split(',');
    expect(head).toEqual(['dataset', 'structure', 'metric', 'k_models', 'n_cases', 'chi2', 'df', 'p', 'iman_davenport_f', 'id_df1', 'id_df2', 'id_p', 'nemenyi_cd', 'nemenyi_applied', 'nemenyi_sig_pairs', 'min_pairwise_p', 'holm_first_threshold']);
    const r = row(f['friedman.csv']!, `${await ds('crlm')},whole_liver,dice,`)!.split(',');
    expect(Number(r[7])).toBeCloseTo(0.7788007830714049, 6);
    expect(Number(r[8])).toBeCloseTo(0.2, 6);
    expect(r.slice(9, 11)).toEqual(['2', '6']);
    expect(Number(r[11])).toBeCloseTo(0.823974609375, 6);
    expect(r[13]).toBe('false');
    expect(r[14]).toBe('');
    const md = f['REPORT.md']!;
    expect(md).toContain('Iman-Davenport F(2, 6) = 0.20, p = 0.824');
    expect(md).toContain('Nemenyi post-hoc not applied (Iman-Davenport p ≥ 0.05)');
    expect(md).toContain('With N = 4 cases and k = 3 models the χ² approximation is rough (Demšar 2006 asks for N > 10 and k > 5)');
  });

  it('rejected: Nemenyi pairs listed, worded as ranks', async () => {
    // HD95 1, 2, 3 mm on 7 cases: mean ranks 1, 2, 3; CD(k=3, N=7) = 2.343·√(3·4/(6·7)) = 1.2524;
    // only C − A = 2 exceeds it. χ² = 14 (scipy p = 0.0009118819655545164); Iman-Davenport F = ∞.
    const rs = cases(7).flatMap((c) => ['A', 'B', 'C'].map((m, j) => rec(m, 'crlm', c, [seg(1, 0.9, { hd95Mm: j + 1 })], LT)));
    const f = await buildReportFiles(rs, { salt: SALT });
    const md = f['REPORT.md']!;
    expect(md).toContain('Friedman χ²(2) = 14.00, p < 0.001');
    expect(md).toContain('1 pair(s) differ: A ranks better than C');
    expect(md).not.toContain('A > C');
    expect(row(f['nemenyi_pairs.csv']!, `${await ds('crlm')},whole_liver,hd95Mm,A@1,C@1`)).toBeDefined();
  });
});

describe('H3: structures are named from the records, never by a fixed label table', () => {
  it('a spleen dataset with label 1 and no marker is "label_1", with no liver Scoring paragraph', async () => {
    const rs = cases(3).flatMap((c, i) => [rec('A', 'spleen-ds', c, [seg(1, 0.9 + i / 100)]), rec('B', 'spleen-ds', c, [seg(1, 0.8 + i / 100)])]);
    const f = await buildReportFiles(rs, { salt: SALT });
    expect(f[`pairwise_${await ds('spleen-ds')}_label_1_dice.csv`]).toBeDefined();
    expect(Object.keys(f).join(' ')).not.toContain('whole_liver');
    expect(f['REPORT.md']).not.toMatch(/whole liver|whole_liver|tumour/i);
    expect(f['per_case.csv']!.split('\n')[1]!.split(',')[4]).toBe('label_1');
  });

  it('a BTCV-style record names its structures from labelNames: spleen (1) and liver (6)', async () => {
    const names = { labelNames: { 1: 'spleen', 6: 'liver' } };
    const rs = cases(3).flatMap((c, i) => [
      rec('A', 'btcv', c, [seg(1, 0.9 + i / 100), seg(6, 0.95)], names),
      rec('B', 'btcv', c, [seg(1, 0.8 + i / 100), seg(6, 0.9)], names),
    ]);
    const f = await buildReportFiles(rs, { salt: SALT });
    const d = await ds('btcv');
    expect(f[`pairwise_${d}_spleen_dice.csv`]).toBeDefined();
    expect(f[`pairwise_${d}_liver_dice.csv`]).toBeDefined();
    expect(Object.keys(f).join(' ')).not.toContain('whole_liver');
    expect(f['REPORT.md']).toContain(`## ${d} — spleen — dice`);
    expect(f['REPORT.md']).not.toContain('Scoring: whole liver');
  });

  it('records with the liver/tumour marker get whole_liver / tumour and the Scoring paragraph', async () => {
    const rs = cases(3).flatMap((c, i) => [rec('A', 'hcc', c, [seg(1, 0.9 + i / 100), seg(2, 0.7)], LT), rec('B', 'hcc', c, [seg(1, 0.8 + i / 100), seg(2, 0.6)], LT)]);
    const f = await buildReportFiles(rs, { salt: SALT });
    const d = await ds('hcc');
    expect(f[`pairwise_${d}_whole_liver_dice.csv`]).toBeDefined();
    expect(f[`pairwise_${d}_tumour_dice.csv`]).toBeDefined();
    expect(f['REPORT.md']).toContain('Scoring: whole liver = liver ∪ tumour labels');
  });

  it('a marked and an unmarked label 1 in one dataset are two structures, never one matrix', async () => {
    const rs = cases(3).flatMap((c, i) => [rec('A', 'mix', c, [seg(1, 0.9 + i / 100)], LT), rec('B', 'mix', c, [seg(1, 0.8 + i / 100)])]);
    const f = await buildReportFiles(rs, { salt: SALT });
    // Each structure has one model only, so no Friedman section is written for either.
    expect(f['REPORT.md']).not.toContain('2 models ×');
  });
});

describe('M6: ICC interval, and volumes that cannot be derived are counted', () => {
  it('ICC(A,1) with its McGraw & Wong 95% CI; n < 5 is flagged; a case without volume is counted', async () => {
    // Own McGraw & Wong (1996) case A formula with scipy.stats.f.ppf (scratch ref3.py):
    // ref 1000,1200,1500,1800,1100 vs pred 1020,1180,1530,1790,1150 → 0.9958586150438217 [0.9696718426804789, 0.9995571267485567].
    const ref = [1000, 1200, 1500, 1800, 1100];
    const pred = [1020, 1180, 1530, 1790, 1150];
    const rs = ref.map((r, i) => rec('A', 'hcc', `c${i}`, [seg(1, 0.9, { refVolumeMl: r, predVolumeMl: pred[i]! })], LT));
    // An old record without mL volumes and equal voxel counts: its volume cannot be derived.
    rs.push(rec('A', 'hcc', 'c9', [seg(1, 0.9, { refVoxels: 5, predVoxels: 5, volumeDiffMl: 0 })], LT));
    // Model B: two cases only. Own formula: [1000,1500] vs [1100,1450] → 0.9655172413793104 [−3.409169523595707, 0.9999501836187644].
    rs.push(rec('B', 'hcc', 'c0', [seg(1, 0.9, { refVolumeMl: 1000, predVolumeMl: 1100 })], LT));
    rs.push(rec('B', 'hcc', 'c1', [seg(1, 0.9, { refVolumeMl: 1500, predVolumeMl: 1450 })], LT));
    const f = await buildReportFiles(rs, { salt: SALT });
    const csv = f['volume_agreement.csv']!;
    expect(csv.split('\n')[0]).toBe('dataset,structure,model,n,n_without_volume,mean_ref_ml,mean_pred_ml,bias_ml,sd_diff_ml,loa_low_ml,loa_high_ml,icc_a1,icc_ci95_lo,icc_ci95_hi');
    const a = row(csv, `${await ds('hcc')},whole_liver,A@1,`)!.split(',').map(Number);
    expect(a[3]).toBe(5);
    expect(a[4]).toBe(1);
    expect(a[11]).toBeCloseTo(0.9958586150438217, 5);
    expect(a[12]).toBeCloseTo(0.9696718426804789, 5);
    expect(a[13]).toBeCloseTo(0.9995571267485567, 5);
    const b = row(csv, `${await ds('hcc')},whole_liver,B@1,`)!.split(',').map(Number);
    expect(b[11]).toBeCloseTo(0.9655172413793104, 5);
    expect(b[12]).toBeCloseTo(-3.409169523595707, 4);
    expect(b[13]).toBeCloseTo(0.9999501836187644, 5);
    const md = f['REPORT.md']!;
    expect(md).toContain('0.996 [0.970, 1.000]');
    expect(md).toContain('ICC with fewer than 5 cases (B): the interval is too wide to read');
    expect(md).toContain('1 case(s) without a recorded or derivable volume are left out');
  });
});

describe('LOW items', () => {
  const twoModel = (a: string, b: string) => cases(3).flatMap((c, i) => [rec(a, 'hcc', c, [seg(1, 0.9 + i / 100)], LT), rec(b, 'hcc', c, [seg(1, 0.8 + i / 100)], LT)]);

  it('model names keep "@" and escape "|" in Markdown; only the trailing @version is cut', async () => {
    const f = await buildReportFiles(twoModel('@bad|pipe', 'B'), { salt: SALT });
    expect(f['REPORT.md']).toContain('| @bad\\|pipe |');
    // In the CSV the formula guard prefixes the leading "@".
    expect(f['per_case.csv']).toContain(",'@bad|pipe@1,");
  });

  it('prose p-values: "p < 0.001" and 3 significant figures, never "p = <0.001"', async () => {
    const f = await buildReportFiles(twoModel('A', 'B'), { salt: SALT });
    // k = 2, N = 3, A better on every case: χ² = 3, scipy.stats.chi2.sf(3, 1) = 0.08326451666355039.
    expect(f['REPORT.md']).toContain('Friedman χ²(1) = 3.00, p = 0.0833');
    expect(f['REPORT.md']).not.toContain('p = <');
    // k = 2: Iman-Davenport F is infinite whenever one model wins every case, so the report points to the paired test.
    expect(f['REPORT.md']).toContain('With two models the Friedman test is a sign test with a rough approximation; read the paired Wilcoxon test.');
  });

  it('Methods: what was recorded, the Holm family, Missing, patient clustering', async () => {
    const md = (await buildReportFiles(twoModel('A', 'B'), { salt: SALT }))['REPORT.md']!;
    expect(md).toContain('No post-processing is recorded on these records');
    expect(md).not.toContain('No post-processing (no largest-connected-component or field-of-view/body-mask filtering) was applied');
    expect(md).toContain('Holm’s correction is applied within each dataset × structure × measure, over its k(k−1)/2 model pairs; there is no correction across measures, structures or datasets.');
    expect(md).toContain('or because surface distances were not computed for it');
    expect(md).toContain('Several studies of one patient are treated as independent cases');
    expect(md).toContain('Nemenyi pairs are listed only when the Iman-Davenport test rejects');
  });

  it('NSD is described as surface-voxel counting; the lesion minimum as the recorded value; matching as one-to-one', async () => {
    const rs = cases(3).flatMap((c, i) => [
      rec('A', 'hcc', c, [seg(1, 0.9 + i / 100, { nsd2Mm: 0.9, nsd5Mm: 0.95 })], { ...LT, lesions: { minVolumeMl: 0.5, refLesions: 1, tp: 1, fn: 0, fpComponents: 0, refComponents: [] } }),
      rec('B', 'hcc', c, [seg(1, 0.8 + i / 100, { nsd2Mm: 0.8, nsd5Mm: 0.9 })], { ...LT, lesions: { minVolumeMl: 0.5, refLesions: 1, tp: 0, fn: 1, fpComponents: 1, refComponents: [] } }),
    ]);
    const md = (await buildReportFiles(rs, { salt: SALT }))['REPORT.md']!;
    expect(md).toContain('counts surface voxels (as MONAI’s compute_surface_dice does); Nikolov et al. weight surface elements by area');
    expect(md).toContain('volume ≥ 0.5 mL (the minimum recorded with the results; 0.5 mL is the default and can be changed)');
    expect(md).toContain('matched one to one by overlap');
  });
});
