/**
 * Cohen's kappa and weighted kappa for a k × k table of two raters' ordered
 * categories (#288 E3: moved here from monitor/concordance.ts unchanged, so
 * Monitor and the locked-plan results share one copy).
 *
 * - {@link cohenKappa}: unweighted, with the Fleiss–Cohen–Everitt asymptotic
 *   variance, as statsmodels `cohens_kappa`.
 * - {@link weightedKappa}: linear |i − j|/(k − 1) or quadratic
 *   ((i − j)/(k − 1))² disagreement weights over the index order, with the
 *   SAS/statsmodels asymptotic variance.
 *
 * The interval is estimate ± 1.96·SE (95 %), the asymptotic one. A kappa that
 * cannot be estimated is NaN. Pure module.
 */

const Z_95 = 1.959963984540054;

export interface KappaResult {
  kappa: number;
  /** Asymptotic standard error (non-null variance, as statsmodels `std_kappa`). */
  se: number;
  low: number;
  high: number;
}

function nanKappa(): KappaResult {
  return { kappa: NaN, se: NaN, low: NaN, high: NaN };
}

function finishKappa(kappa: number, variance: number): KappaResult {
  const se = variance >= 0 ? Math.sqrt(variance) : NaN;
  return { kappa, se, low: kappa - Z_95 * se, high: kappa + Z_95 * se };
}

/**
 * Cohen's kappa for a k×k table (rows = AI, columns = reference) with the
 * Fleiss–Cohen–Everitt asymptotic variance, as statsmodels `cohens_kappa`.
 */
export function cohenKappa(table: readonly (readonly number[])[]): KappaResult {
  const k = table.length;
  const n = table.reduce((s, row) => s + row.reduce((a, b) => a + b, 0), 0);
  if (n === 0) return nanKappa();
  const row = table.map((r) => r.reduce((a, b) => a + b, 0) / n);
  const col = Array.from({ length: k }, (_, j) => table.reduce((s, r) => s + r[j]!, 0) / n);
  let po = 0;
  let pe = 0;
  for (let i = 0; i < k; i++) {
    po += table[i]![i]! / n;
    pe += row[i]! * col[i]!;
  }
  if (pe === 1) return nanKappa();
  const kappa = (po - pe) / (1 - pe);
  let termA = 0;
  let termB = 0;
  for (let i = 0; i < k; i++) {
    termA += (table[i]![i]! / n) * (1 - (row[i]! + col[i]!) * (1 - kappa)) ** 2;
    for (let j = 0; j < k; j++) {
      if (i !== j) termB += (table[i]![j]! / n) * (col[i]! + row[j]!) ** 2;
    }
  }
  termB *= (1 - kappa) ** 2;
  const termC = (kappa - pe * (1 - kappa)) ** 2;
  return finishKappa(kappa, (termA + termB - termC) / (1 - pe) ** 2 / n);
}

/**
 * Weighted kappa for ordered categories (index order), with linear |i−j|/(k−1)
 * or quadratic ((i−j)/(k−1))² disagreement weights and the SAS/statsmodels
 * asymptotic variance.
 */
export function weightedKappa(table: readonly (readonly number[])[], weights: 'linear' | 'quadratic'): KappaResult {
  const k = table.length;
  const n = table.reduce((s, row) => s + row.reduce((a, b) => a + b, 0), 0);
  if (n === 0 || k < 2) return nanKappa();
  const dis = (i: number, j: number): number =>
    weights === 'linear' ? Math.abs(i - j) / (k - 1) : ((i - j) / (k - 1)) ** 2;
  const row = table.map((r) => r.reduce((a, b) => a + b, 0) / n);
  const col = Array.from({ length: k }, (_, j) => table.reduce((s, r) => s + r[j]!, 0) / n);
  let obs = 0;
  let exp = 0;
  for (let i = 0; i < k; i++) {
    for (let j = 0; j < k; j++) {
      obs += dis(i, j) * table[i]![j]!;
      exp += dis(i, j) * row[i]! * col[j]!;
    }
  }
  if (exp === 0) return nanKappa();
  const kappa = 1 - obs / n / exp;
  // Agreement weights w = 1 − disagreement weight.
  const w = (i: number, j: number): number => 1 - dis(i, j);
  const wRow = Array.from({ length: k }, (_, i) => col.reduce((s, c, j) => s + c * w(i, j), 0));
  const wCol = Array.from({ length: k }, (_, j) => row.reduce((s, r, i) => s + r * w(i, j), 0));
  let agreeExp = 0;
  let termA = 0;
  for (let i = 0; i < k; i++) {
    for (let j = 0; j < k; j++) {
      agreeExp += w(i, j) * row[i]! * col[j]!;
      termA += (table[i]![j]! / n) * (w(i, j) - (wCol[j]! + wRow[i]!) * (1 - kappa)) ** 2;
    }
  }
  const variance = (termA - (kappa - agreeExp * (1 - kappa)) ** 2) / ((1 - agreeExp) ** 2 * n);
  return finishKappa(kappa, variance);
}
