"""Reference values for tests/casemix-results.test.ts (#258 slice S5, site case-mix standardisation).

Needs NumPy-free Python 3 with SciPy and statsmodels (checked with SciPy 1.18.1, statsmodels 0.15.0) and the
helpers of scripts/stats_refs_s2.py.

  python3 scripts/stats_refs_s5.py   # write tests/fixtures/casemix/units.json and refs.json

The fixture is the hand-computed Simpson's-paradox example of the evaluation review (sprint-eval §2.4), as
exams (made-up numbers, no images): reference-positive exams of Product A at two sites, by lesion size,

    site-a: small 20 of 40 found, large 45 of 50       crude 65/90  = 0.722222
    site-b: small  9 of 20 found, large 72 of 80       crude 81/100 = 0.810000

so site-b looks better crude, and site-a is slightly better once both are standardised to the pooled mix
(small 60, large 130). Two exams per patient within a site and lesion size (so a patient-cluster bootstrap
resampling patients within site x stratum is possible); two of site-b's small misses have no output
(failures: misses under intention-to-diagnose, left out under the exclusion rule); one more found exam at
site-a has no lesion size (left out of the standardisation and counted); ten reference-negative exams per
site and size (for specificity).

Every reference here is computed independently of the TypeScript code:
- Wilson per site: statsmodels `proportion_confint(method='wilson')`.
- Direct standardisation (sprint-eval §2.4): P_s = sum_k w_k p_sk, w_k = N_k / N from the standard
  population, Var = sum_k w_k^2 p_sk (1 - p_sk) / n_sk, Wald interval with z = scipy `norm.ppf(1 - a/2)`,
  clipped to [0, 1] (to [-1, 1] for a difference).
- Mantel-Haenszel risk difference with the Sato (1989) variance (Biometrics 45:1323), written out here
  from the published formula; checked against R in scripts/stats_refs_s5.R.
- Patient bootstrap of the standardised value and of the difference: an independent port of
  src/lib/stats/cluster-bootstrap.ts (mulberry32, strata in code-point order, patients in code-point order
  within a stratum, nearest-rank percentile), with the standard weights held fixed. A draw with an empty
  cell where the weight is above 0 is degenerate and left out.
"""
import json
import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from stats_refs_s2 import mulberry32, percentile  # noqa: E402
from scipy.stats import norm  # noqa: E402
from statsmodels.stats.proportion import proportion_confint  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
FIX = os.path.join(HERE, '..', 'tests', 'fixtures', 'casemix')
ALPHA = 0.05
RESAMPLES = 1000
SEED = 20261228
THR = 0.5
A = 'Product A'
SITE = 'site'
SIZE = 'lesion_size'
# (site, size): (found, reference positives, true negatives, reference negatives)
CELLS = {
    ('site-a', 'small'): (20, 40, 8, 10),
    ('site-a', 'large'): (45, 50, 9, 10),
    ('site-b', 'small'): (9, 20, 6, 10),
    ('site-b', 'large'): (72, 80, 10, 10),
}


def write_fixture():
    units = []
    for (site, size), (x, n, tn, nn) in CELLS.items():
        for i in range(n):
            failed = site == 'site-b' and size == 'small' and i >= n - 2
            units.append({'unitId': f'{site}-{size}-p{i:03d}', 'clusterId': f'{site}-{size}-pt{i // 2:03d}', 'level': 'exam',
                          'strata': {SITE: site, SIZE: size}, 'reference': {'positive': True},
                          'scores': {A: None if failed else (0.8 if i < x else 0.2)}})
        for i in range(nn):
            units.append({'unitId': f'{site}-{size}-n{i:03d}', 'clusterId': f'{site}-{size}-nt{i:03d}', 'level': 'exam',
                          'strata': {SITE: site, SIZE: size}, 'reference': {'positive': False},
                          'scores': {A: 0.2 if i < tn else 0.8}})
    units.append({'unitId': 'site-a-unsized-p000', 'clusterId': 'site-a-unsized-pt000', 'level': 'exam',
                  'strata': {SITE: 'site-a'}, 'reference': {'positive': True}, 'scores': {A: 0.9}})
    os.makedirs(FIX, exist_ok=True)
    with open(os.path.join(FIX, 'units.json'), 'w') as f:
        json.dump(units, f, indent=1)
        f.write('\n')
    return units


def wilson(x, n):
    lo, hi = proportion_confint(x, n, alpha=ALPHA, method='wilson')
    return {'low': 0.0 if x == 0 else float(lo), 'high': 1.0 if x == n else float(hi)}


def clip(v, lo, hi):
    return min(hi, max(lo, v))


def standardised(cells, w, keys):
    """cells: key -> (x, n). None when a weighted cell is empty."""
    if any(w[k] > 0 and cells.get(k, (0, 0))[1] == 0 for k in keys):
        return None
    est = 0.0
    var = 0.0
    for k in keys:
        if w[k] == 0:
            continue
        x, n = cells[k]
        p = x / n
        est += w[k] * p
        var += w[k] * w[k] * p * (1 - p) / n
    return est, var


def mh_sato(sa, sb, keys):
    num = den = P = Q = 0.0
    used = []
    for k in keys:
        a, n1 = sa.get(k, (0, 0))
        c, n0 = sb.get(k, (0, 0))
        if n1 == 0 or n0 == 0:
            continue
        used.append(k)
        n = n1 + n0
        num += (a * n0 - c * n1) / n
        den += n1 * n0 / n
        P += (n1 * n1 * c - n0 * n0 * a + n1 * n0 * (n0 - n1) / 2) / (n * n)
        Q += (a * (n0 - c) + c * (n1 - a)) / (2 * n)
    rd = num / den
    var = (rd * P + Q) / (den * den)
    z = norm.ppf(1 - ALPHA / 2)
    se = math.sqrt(var)
    return {'estimate': rd, 'variance': var, 'low': clip(rd - z * se, -1, 1), 'high': clip(rd + z * se, -1, 1), 'used': used}


def boot(rows, cell_of, stat_keys, weights, sites, stratify):
    """Patient bootstrap of sum_k w_k x_sk / n_sk (one site) or its difference (two sites).

    rows: denominator exams; components per exam are (x, n) for its (site, stratum) cell, in the order of
    `stat_keys` (a list of (site, stratum)). stratify: 'cell' | 'site' | 'none'.
    """
    width = 2 * len(stat_keys)
    index = {k: i for i, k in enumerate(stat_keys)}
    by = {}
    for r in rows:
        by.setdefault(r['clusterId'], []).append(r)
    ids = sorted(by)
    clusters = []
    for cid in ids:
        rs = by[cid]
        sums = [0] * width
        for r in rs:
            j = index[cell_of(r)]
            sums[2 * j] += r['_x']
            sums[2 * j + 1] += 1
        cells = {cell_of(r) for r in rs}
        st = '' if stratify == 'none' else (json.dumps(list(next(iter(cells))), separators=(',', ':')) if stratify == 'cell' else next(iter(cells))[0])
        clusters.append((st, sums))
    strata = sorted({s for s, _ in clusters})
    groups = [[c for s, c in clusters if s == st] for st in strata]

    def statistic(acc):
        vals = []
        for site in sites:
            if any(weights[k] > 0 and acc[2 * index[(site, k)] + 1] == 0 for k in weights if (site, k) in index):
                return None
            v = 0.0
            for (s, k) in stat_keys:
                if s != site or weights[k] == 0:
                    continue
                j = index[(s, k)]
                v += weights[k] * (acc[2 * j] / acc[2 * j + 1])
            vals.append(v)
        return vals[0] if len(vals) == 1 else vals[0] - vals[1]

    rng = mulberry32(SEED)
    out = []
    deg = 0
    for _ in range(RESAMPLES):
        acc = [0] * width
        for g in groups:
            m = len(g)
            for _ in range(m):
                s = g[int(rng() * m)]
                for t in range(width):
                    acc[t] += s[t]
        v = statistic(acc)
        if v is None:
            deg += 1
        else:
            out.append(v)
    out.sort()
    return {'low': percentile(out, ALPHA / 2), 'high': percentile(out, 1 - ALPHA / 2), 'valid': len(out), 'degenerate': deg,
            'clusters': len(ids), 'strata': len(strata)}


def analysis(units, rule, standard):
    rows = [u for u in units if u['reference']['positive'] and (rule == 'intention-to-diagnose' or u['scores'][A] is not None)]
    for r in rows:
        s = r['scores'][A]
        r['_x'] = 1 if s is not None and s >= THR else 0
    used = [r for r in rows if SITE in r['strata'] and SIZE in r['strata']]
    keys = sorted({r['strata'][SIZE] for r in used})
    sites = sorted({r['strata'][SITE] for r in used})
    cells = {s: {} for s in sites}
    for r in used:
        s, k = r['strata'][SITE], r['strata'][SIZE]
        x, n = cells[s].get(k, (0, 0))
        cells[s][k] = (x + r['_x'], n + 1)
    pool = [r for r in used if standard == 'pooled' or r['strata'][SITE] == standard]
    N = {k: sum(1 for r in pool if r['strata'][SIZE] == k) for k in keys}
    total = sum(N.values())
    w = {k: N[k] / total for k in keys}
    z = norm.ppf(1 - ALPHA / 2)
    out = {'units': len(rows), 'left out': len(rows) - len(used), 'strata': keys, 'reference counts': N, 'weights': w, 'sites': {}}
    cell_of = (lambda r: (r['strata'][SITE], r['strata'][SIZE]))
    for s in sites:
        x = sum(v[0] for v in cells[s].values())
        n = sum(v[1] for v in cells[s].values())
        st = standardised(cells[s], w, keys)
        est, var = st
        se = math.sqrt(var)
        site_rows = [r for r in used if r['strata'][SITE] == s]
        out['sites'][s] = {
            'cells': {k: list(cells[s][k]) for k in keys},
            'crude': {'x': x, 'n': n, **wilson(x, n)},
            'standardised': {'estimate': est, 'se': se, 'low': clip(est - z * se, 0, 1), 'high': clip(est + z * se, 0, 1)},
            'boot': boot(site_rows, cell_of, [(s, k) for k in keys], w, [s], 'cell'),
        }
    a, b = sites
    pa, va = standardised(cells[a], w, keys)
    pb, vb = standardised(cells[b], w, keys)
    se = math.sqrt(va + vb)
    d = pa - pb
    out['difference'] = {'a': a, 'b': b, 'estimate': d, 'se': se, 'low': clip(d - z * se, -1, 1), 'high': clip(d + z * se, -1, 1),
                         'boot': boot(used, cell_of, [(s, k) for s in (a, b) for k in keys], w, [a, b], 'cell')}
    out['mantelHaenszel'] = mh_sato(cells[a], cells[b], keys)
    return out


def main():
    units = write_fixture()
    refs = {'source': 'scripts/stats_refs_s5.py', 'alpha': ALPHA, 'resamples': RESAMPLES, 'seed': SEED, 'product': A,
            'threshold': THR, 'siteField': SITE, 'strata': [SIZE], 'metric': 'sensitivity', 'standards': {}}
    for standard in ('pooled', 'site-b'):
        refs['standards'][standard] = {rule: analysis(json.loads(json.dumps(units)), rule, standard)
                                       for rule in ('intention-to-diagnose', 'exclude')}
    with open(os.path.join(FIX, 'refs.json'), 'w') as f:
        json.dump(refs, f, indent=1, allow_nan=False)
        f.write('\n')
    print(json.dumps(refs['standards']['pooled']['intention-to-diagnose'], indent=1))


if __name__ == '__main__':
    main()
