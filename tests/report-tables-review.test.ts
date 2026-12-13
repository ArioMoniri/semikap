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
    expect(head).toEqual(['dataset', 'structure', 'metric', 'k_models', 'n_cases', 'chi2', 'df', 'p', 'iman_davenport_f', 'id_df1', 'id_df2', 'id_p', 'nemenyi_cd', 'nemenyi_applied', 'nemenyi_sig_pairs', 'min_pairwise_p', 'holm_first_threshold', 'friedman_exact_p']);
    const r = row(f['friedman.csv']!, `${await ds('crlm')},whole_liver,dice,`)!.split(',');
    expect(Number(r[7])).toBeCloseTo(0.7788007830714049, 6);
    expect(Number(r[8])).toBeCloseTo(0.2, 6);
    expect(r.slice(9, 11)).toEqual(['2', '6']);
    expect(Number(r[11])).toBeCloseTo(0.823974609375, 6);
    expect(r[13]).toBe('false');
    expect(r[14]).toBe('');
    const md = f['REPORT.md']!;
    expect(md).toContain('Iman-Davenport F(2, 6) = 0.20, p = 0.824');
    // Second review: the gate is the exact permutation p where it can be enumerated (here 1206/1296, scratch py/ref4.py).
    expect(md).toContain('exact permutation p = 0.931');
    expect(md).toContain('Nemenyi post-hoc not applied (exact permutation p ≥ 0.05)');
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
    expect(md).toContain('Nemenyi pairs are listed only when the omnibus test rejects at α = 0.05');
  });

  it('NSD is described as surface-voxel counting; the lesion minimum as the recorded value; matching as one-to-one', async () => {
    const rs = cases(3).flatMap((c, i) => [
      rec('A', 'hcc', c, [seg(1, 0.9 + i / 100, { nsd2Mm: 0.9, nsd5Mm: 0.95 })], { ...LT, lesions: { minVolumeMl: 0.5, refLesions: 1, tp: 1, fn: 0, fpComponents: 0, refComponents: [] } }),
      rec('B', 'hcc', c, [seg(1, 0.8 + i / 100, { nsd2Mm: 0.8, nsd5Mm: 0.9 })], { ...LT, lesions: { minVolumeMl: 0.5, refLesions: 1, tp: 0, fn: 1, fpComponents: 1, refComponents: [] } }),
    ]);
    const md = (await buildReportFiles(rs, { salt: SALT }))['REPORT.md']!;
    expect(md).toContain('counts surface voxels (as MONAI’s compute_surface_dice does); Nikolov et al. weight surface elements by area');
    expect(md).toContain('volume ≥ 0.5 mL (the minimum recorded with the results; 0.5 mL is the default and can be changed)');
    expect(md).toContain('matched one to one over the pairs that overlap: the most pairs (maximum-cardinality matching)');
  });
});

// ---- Second review of #196 ----

describe('HIGH: masking a printed name never merges two models', () => {
  it('two model names that mask to the same text stay two models, numbered by their original names', async () => {
    // Dice 0.90 / 0.50 / 0.70: before the fix both paths printed as "<path>", were grouped as one model
    // and the best one vanished ("2 models").
    const names = ['/Users/dr/models/m2.onnx', '/Users/dr/models/m1.onnx', 'C'];
    const base = [0.9, 0.5, 0.7];
    const rs = cases(6).flatMap((c, i) => names.map((m, j) => rec(m === names[0] ? names[1]! : m === names[1] ? names[0]! : m, 'd1', c, [seg(1, base[j]! + 0.001 * i)], LT)));
    // m1.onnx scores 0.90…, m2.onnx 0.50…, C 0.70….
    const f = await buildReportFiles(rs, { salt: SALT });
    const md = f['REPORT.md']!;
    expect(md).toContain('3 models × 6 complete cases');
    expect(md).toMatch(/\| <path> \(1\) \| 0\.90\d ± /);
    expect(md).toMatch(/\| <path> \(2\) \| 0\.50\d ± /);
    expect(md).toContain('<path> (1) ranks better than <path> (2)');
    const d = await ds('d1');
    const summary = f['summary.csv']!;
    expect(row(summary, `${d},whole_liver,dice,<path>@1 (1),`)!.split(',')[5]).toMatch(/^0\.90/);
    expect(row(summary, `${d},whole_liver,dice,<path>@1 (2),`)!.split(',')[5]).toMatch(/^0\.50/);
    expect(f[`pairwise_${d}_whole_liver_dice.csv`]).toContain('<path>@1 (1),<path>@1 (2),');
    const perCase = f['per_case.csv']!.split('\n').slice(1).filter(Boolean);
    expect(new Set(perCase.map((l) => l.split(',')[2])).size).toBe(3);
    expect(f['per_case.csv']).not.toContain('/Users');
    expect(f['nemenyi_pairs.csv']).toContain('<path>@1 (1),<path>@1 (2)');
  });
  it('unet3d_fold0.onnx and unet3d_fold1.onnx both print as <file> (1) and <file> (2)', async () => {
    const rs = cases(3).flatMap((c, i) => [rec('unet3d_fold0.onnx', 'd1', c, [seg(1, 0.9 + i / 100)], LT), rec('unet3d_fold1.onnx', 'd1', c, [seg(1, 0.8 + i / 100)], LT)]);
    const md = (await buildReportFiles(rs, { salt: SALT }))['REPORT.md']!;
    expect(md).toContain('2 models × 3 complete cases');
    expect(md).toContain('| <file> (1) |');
    expect(md).toContain('| <file> (2) |');
  });
});

describe('M1 (second review): a degenerate Iman-Davenport F never reads as p < 0.001', () => {
  it('k = 3, N = 3, every case ranked the same way: exact permutation p = 1/36, F not estimable', async () => {
    const rs = cases(3).flatMap((c, i) => ['A', 'B', 'C'].map((m, j) => rec(m, 'd1', c, [seg(1, 0.9 - 0.1 * j + 0.01 * i)], LT)));
    const f = await buildReportFiles(rs, { salt: SALT });
    const md = f['REPORT.md']!;
    expect(md).toContain('Iman-Davenport F(2, 4) = ∞, p not estimable (every case ranks the models the same way)');
    expect(md).toContain('exact permutation p = 0.0278');
    expect(md).not.toMatch(/Iman-Davenport F\(2, 4\) = ∞, p < 0\.001/);
    const r = row(f['friedman.csv']!, `${await ds('d1')},whole_liver,dice,`)!.split(',');
    expect(r[11]).toBe('');
    expect(Number(r[17])).toBeCloseTo(1 / 36, 6);
  });
  it('k = 2, N = 6, one model better on every case: exact p = 0.03125 (the sign test)', async () => {
    const rs = cases(6).flatMap((c, i) => [rec('A', 'd1', c, [seg(1, 0.9 + 0.001 * i)], LT), rec('B', 'd1', c, [seg(1, 0.8 - 0.002 * i)], LT)]);
    const md = (await buildReportFiles(rs, { salt: SALT }))['REPORT.md']!;
    expect(md).toContain('exact permutation p = 0.0313');
    expect(md).toContain('Iman-Davenport F(1, 5) = ∞, p not estimable');
  });
  it('an infinite F above the enumeration cap still has an exact p, (k!)^(1−N), and Nemenyi is applied', async () => {
    // Third check of #196 (this test used to expect Nemenyi off at k = 3, N = 8): k = 3, N = 30, every case
    // ranked the same way, exact p = 6^-29 ≈ 2.7e-23.
    const rs = cases(30).flatMap((c, i) => ['A', 'B', 'C'].map((m, j) => rec(m, 'd1', c, [seg(1, 0.9 - 0.1 * j + 0.001 * i)], LT)));
    const f = await buildReportFiles(rs, { salt: SALT });
    const md = f['REPORT.md']!;
    expect(md).toContain('Iman-Davenport F(2, 58) = ∞, p not estimable');
    expect(md).toContain('exact permutation p < 0.001');
    expect(md).not.toContain('Nemenyi post-hoc not applied');
    expect(md).toMatch(/Nemenyi CD \(α = 0\.05\) = [\d.]+ ranks → 3 pair\(s\) differ/);
    const r = row(f['friedman.csv']!, `${await ds('d1')},whole_liver,dice,`)!.split(',');
    expect(Number(r[17]) / 6 ** -29).toBeCloseTo(1, 4);
  });
});

describe('M2: free text is masked to the end of a path, and caret names with spaces', () => {
  it('paths with spaces, relative paths and "DOE ^ JANE"', async () => {
    const { sanitizeFreeText } = await import('../src/lib/benchmark/export-privacy');
    expect(sanitizeFreeText('/Volumes/PACS/Patients/John Smith 1234567/CT')).toBe('<path>');
    expect(sanitizeFreeText('Collected at /Volumes/PACS/Patients/John Smith 1234567/CT for us')).toBe('Collected at <path> for us');
    expect(sanitizeFreeText('~/scans/jane doe/ct.nii.gz')).toBe('<path>');
    expect(sanitizeFreeText('export/Jane_Doe_ct')).toBe('<path>');
    expect(sanitizeFreeText('Reader DOE ^ JANE')).toBe('Reader <name>');
    expect(sanitizeFreeText('Exported from /Users/dr/PACS/DOE^JANE for the paper.')).toBe('Exported from <path> for the paper.');
    expect(sanitizeFreeText('nnU-Net v2 Liver+Lesion (BAMF, LiTS)')).toBe('nnU-Net v2 Liver+Lesion (BAMF, LiTS)');
  });
  it('the provider and label names are masked (fails if either is printed raw)', async () => {
    const rs = cases(3).flatMap((c, i) => [
      rec('A', 'd1', c, [seg(1, 0.9 + i / 100)], { runtime: { provider: 'wasm via /home/jdoe/ort', inferMs: 1, totalMs: 1 }, labelNames: { 1: 'DOE^JANE liver' } }),
      rec('B', 'd1', c, [seg(1, 0.8)], { runtime: { provider: 'wasm via /home/jdoe/ort', inferMs: 1, totalMs: 1 }, labelNames: { 1: 'DOE^JANE liver' } }),
    ]);
    const f = await buildReportFiles(rs, { salt: SALT });
    for (const [name, text] of Object.entries(f)) {
      expect(`${name}\n${text}`.toLowerCase(), name).not.toMatch(/jdoe|doe|jane/);
    }
    expect(f['REPORT.md']).toContain('wasm via <path>');
  });
});

describe('M3: structures follow the label list; unnamed labels are not compared across datasets', () => {
  const listed = { labelListId: 'L', labelSchemaHash: 'h' };
  it('label 1 scored with a list and label 1 without one are two structures, never one Mann-Whitney', async () => {
    const rs = [
      ...cases(6).flatMap((c, i) => [rec('A', 'liverDS', c, [seg(1, 0.95 - 0.001 * i)], listed), rec('B', 'liverDS', c, [seg(1, 0.85 - 0.001 * i)], listed)]),
      ...cases(6).flatMap((c, i) => [rec('A', 'btcv', `b${c}`, [seg(1, 0.6 + 0.003 * i)]), rec('B', 'btcv', `b${c}`, [seg(1, 0.5 + 0.003 * i)])]),
    ];
    const f = await buildReportFiles(rs, { salt: SALT });
    expect(Object.keys(f).some((k) => k.startsWith('cross_dataset_'))).toBe(false);
    const md = f['REPORT.md']!;
    expect(md).not.toContain('## Across datasets');
    expect(md).toContain(`## ${await ds('liverDS')} — label_1 — dice`);
    expect(md).toContain(`## ${await ds('btcv')} — label_1_2 — dice`);
    expect(md).toContain('label_1 and label_1_2 are kept apart: they were scored with different label lists (or without one)');
    expect(md).toContain('Records were scored with 2 different label lists (or without one); structures are compared only within one list.');
  });
  it('unnamed labels without a list are ranked within each dataset but not compared across datasets', async () => {
    const rs = ['d1', 'd2'].flatMap((d) => cases(4).flatMap((c, i) => [rec('A', d, c, [seg(1, 0.9 + i / 100)]), rec('B', d, c, [seg(1, 0.8 + i / 100)])]));
    const f = await buildReportFiles(rs, { salt: SALT });
    expect(Object.keys(f).some((k) => k.startsWith('cross_dataset_'))).toBe(false);
    expect(f['REPORT.md']).toContain('label_1 is not compared across datasets: its records carry no label names and no label list');
  });
  it('a record scored through a label mapping (#187) is named from the mapping rows', async () => {
    const mapping = { labelMapping: { list: 'Abdomen', rows: [{ label: 'Liver', from: ['liver'], value: 1 }, { label: 'Spleen', from: ['spleen'], value: 3 }], leftOut: [] } };
    const rs = cases(3).flatMap((c, i) => [
      rec('A', 'd1', c, [seg(1, 0.9 + i / 100), seg(3, 0.8)], { ...listed, ...mapping }),
      rec('B', 'd1', c, [seg(1, 0.8 + i / 100), seg(3, 0.7)], { ...listed, ...mapping }),
    ]);
    const f = await buildReportFiles(rs, { salt: SALT });
    const d = await ds('d1');
    expect(f[`pairwise_${d}_liver_dice.csv`]).toBeDefined();
    expect(f[`pairwise_${d}_spleen_dice.csv`]).toBeDefined();
  });
});

describe('third check: unpinned fixes and over-masking', () => {
  it('a label named the same in two label lists stays two structures (the stamp is part of the id)', async () => {
    const rs = [
      ...cases(4).flatMap((c, i) => [
        rec('A', 'd1', c, [seg(1, 0.9 + i / 100)], { labelListId: 'L', labelSchemaHash: 'h', labelNames: { 1: 'Liver' } }),
        rec('B', 'd1', c, [seg(1, 0.8 + i / 100)], { labelListId: 'L', labelSchemaHash: 'h', labelNames: { 1: 'Liver' } }),
      ]),
      ...cases(4).flatMap((c, i) => [
        rec('A', 'd2', c, [seg(1, 0.7 + i / 100)], { labelListId: 'M', labelSchemaHash: 'g', labelNames: { 1: 'liver' } }),
        rec('B', 'd2', c, [seg(1, 0.6 + i / 100)], { labelListId: 'M', labelSchemaHash: 'g', labelNames: { 1: 'liver' } }),
      ]),
    ];
    const f = await buildReportFiles(rs, { salt: SALT });
    const md = f['REPORT.md']!;
    expect(Object.keys(f).some((k) => k.startsWith('cross_dataset_'))).toBe(false);
    expect(md).toContain('liver and liver_2 are kept apart: they were scored with different label lists (or without one)');
    expect(md).toContain(`## ${await ds('d1')} — liver — dice`);
    expect(md).toContain(`## ${await ds('d2')} — liver_2 — dice`);
  });
  it('short slashed words, model names and label names are not paths; real paths still are', async () => {
    const { sanitizeFreeText } = await import('../src/lib/benchmark/export-privacy');
    for (const t of ['Dice/HD95 reported per case', 'w/o post-processing', 'TP/FN', 'mL/case', '1/2 dose', 'MONAI/swin_unetr', 'Liver/Tumour', 'a/b'])
      expect(sanitizeFreeText(t), t).toBe(t);
    const masked: [string, string][] = [
      ['/Volumes/PACS/Patients/John Smith 1234567/CT', '<path>'],
      ['export/Jane_Doe_ct', '<path>'],
      ['~/scans/jane doe/ct.nii.gz', '<path>'],
      ['Reader DOE ^ JANE', 'Reader <name>'],
      ['scans/2024/case_07', '<path>'],
      ['export/ct.nii.gz', '<path>'],
      ['./case_07', '<path>'],
      ['../scans/x', '<path>'],
      ['~/x', '<path>'],
    ];
    for (const [t, want] of masked) expect(sanitizeFreeText(t), t).toBe(want);
  });
  it('a model "MONAI/swin_unetr" and a label "Liver/Tumour" print as themselves; a masked label is never "path"', async () => {
    const rs = cases(3).flatMap((c, i) => [
      rec('MONAI/swin_unetr', 'd1', c, [seg(1, 0.9 + i / 100), seg(2, 0.5)], { labelNames: { 1: 'Liver/Tumour', 2: '/Users/jdoe/Spleen' } }),
      rec('B', 'd1', c, [seg(1, 0.8 + i / 100), seg(2, 0.4)], { labelNames: { 1: 'Liver/Tumour', 2: '/Users/jdoe/Spleen' } }),
    ]);
    const f = await buildReportFiles(rs, { salt: SALT });
    const d = await ds('d1');
    expect(f['REPORT.md']).toContain('MONAI/swin_unetr');
    expect(f[`pairwise_${d}_liver_tumour_dice.csv`]).toBeDefined();
    expect(f[`pairwise_${d}_label_2_dice.csv`]).toBeDefined();
    for (const [name, text] of Object.entries(f)) {
      expect(name, name).not.toMatch(/_path_|jdoe/);
      expect(text, name).not.toMatch(/— path —|,path,|jdoe/);
    }
  });
});

describe('L4 / L5: wording of lcc, and label names that normalise to the same word', () => {
  it('lcc says "whole-liver" only for liver/tumour records', async () => {
    const mk = (extra: Partial<BenchmarkRecord>) =>
      cases(3).flatMap((c, i) => [rec('A', 'd1', c, [seg(1, 0.9 + i / 100)], { postprocess: ['lcc'], ...extra }), rec('B', 'd1', c, [seg(1, 0.8 + i / 100)], { postprocess: ['lcc'], ...extra })]);
    const plain = (await buildReportFiles(mk({}), { salt: SALT }))['REPORT.md']!;
    expect(plain).toContain('largest 3-D connected component (6-connectivity) of the prediction kept');
    expect(plain).not.toContain('whole-liver');
    const liver = (await buildReportFiles(mk(LT), { salt: SALT }))['REPORT.md']!;
    expect(liver).toContain('largest 3-D connected component (6-connectivity) of the whole-liver prediction kept');
  });
  it('"Kidney (L)" and "kidney L" become kidney_l and kidney_l_2, both analysed', async () => {
    const names = { labelNames: { 1: 'Kidney (L)', 2: 'kidney L' } };
    const rs = cases(4).flatMap((c, i) => ['A', 'B'].map((m, j) => rec(m, 'd1', c, [seg(1, 0.9 - 0.1 * j + 0.01 * i), seg(2, 0.3 + 0.01 * i + 0.05 * j)], names)));
    const f = await buildReportFiles(rs, { salt: SALT });
    const d = await ds('d1');
    expect(f[`pairwise_${d}_kidney_l_dice.csv`]).toBeDefined();
    expect(f[`pairwise_${d}_kidney_l_2_dice.csv`]).toBeDefined();
    expect(f['REPORT.md']).toContain('kidney_l and kidney_l_2 are kept apart: their label names differ');
  });
});
