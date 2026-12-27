"""Reference values for tests/results-engine.test.ts (#258 slice S2, the results engine).

Needs numpy, scipy and statsmodels (checked with NumPy 2.x, SciPy 1.18.1, statsmodels 0.15.0).

  python3 scripts/stats_refs_s2.py --write-fixture   # regenerate tests/fixtures/results-engine/units.json
  python3 scripts/stats_refs_s2.py                   # write tests/fixtures/results-engine/refs.json

The fixture is a tiny made-up numeric table (pure math, no images): 64 exams of 30 pseudonymous
patients, two products with scores rounded to 2 decimals (ties on purpose), a few products with no
output (failures) and a few exams with no usable reference.

Every reference is computed here independently of the TypeScript code:
- Wilson: statsmodels.stats.proportion.proportion_confint(method='wilson').
- Exact McNemar: statsmodels.stats.contingency_tables.mcnemar(exact=True); mid-p from scipy.stats.binom.
- Paired difference: Newcombe 1998b method 10 (the port in scripts/stats_refs_s1.py, checked there
  against Newcombe 1998b Table III).
- AUC: scipy.stats.mannwhitneyu U / (m n). DeLong: a NumPy implementation of DeLong, DeLong &
  Clarke-Pearson (1988) from the full m x n Heaviside kernel (not the midrank shortcut the app uses),
  with scipy.stats.norm, the same approach as tests/delong-ci.test.ts.
- Patient-cluster bootstrap: an independent port of the scheme in src/lib/stats/cluster-bootstrap.ts
  (mulberry32, patients in sorted order, units in a patient by sorted unit id, nearest-rank percentile
  with JavaScript's Math.round), for ratios of sums and for AUC and delta-AUC.
"""
import json
import math
import os
import random
import sys

import numpy as np
from scipy.stats import binom, mannwhitneyu, norm
from statsmodels.stats.contingency_tables import mcnemar
from statsmodels.stats.proportion import proportion_confint

HERE = os.path.dirname(os.path.abspath(__file__))
FIX = os.path.join(HERE, '..', 'tests', 'fixtures', 'results-engine')
A, B = 'Product A', 'Product B'
THR = {A: 0.5, B: 0.4}  # both 'score>=threshold'
ALPHA = 0.05
RESAMPLES = 400
SEED = 20261227


def write_fixture():
    rnd = random.Random(258)
    units = []
    n = 0
    for p in range(1, 31):
        pid = 'p%02d' % p
        site = 'site-1' if p <= 15 else 'site-2'
        for _ in range(rnd.choice([1, 1, 2, 2, 3])):
            n += 1
            uid = 'e%03d' % n
            pos = rnd.random() < 0.45
            sa = min(0.99, max(0.01, round(rnd.gauss(0.68 if pos else 0.35, 0.2), 2)))
            sb = min(0.99, max(0.01, round(0.5 * sa + 0.5 * rnd.gauss(0.6 if pos else 0.38, 0.22), 2)))
            units.append({'unitId': uid, 'clusterId': pid, 'level': 'exam', 'strata': {'site': site},
                          'reference': {'positive': pos}, 'scores': {A: sa, B: sb}})
    # Failures and missing references, at fixed exams.
    posi = [i for i, u in enumerate(units) if u['reference']['positive']]
    negi = [i for i, u in enumerate(units) if not u['reference']['positive']]
    for i in (posi[1], posi[9], negi[4]):  # product A: two failed positives and one failed negative
        units[i]['scores'][A] = None
    for i in (posi[9], negi[7]):  # product B: one shared with A
        units[i]['scores'][B] = None
    for i in (posi[5], negi[12]):  # no usable reference
        units[i]['reference']['positive'] = None
    os.makedirs(FIX, exist_ok=True)
    with open(os.path.join(FIX, 'units.json'), 'w') as f:
        json.dump(units, f, indent=1)
        f.write('\n')
    print('wrote', len(units), 'units')


def mulberry32(seed):
    a = [seed & 0xffffffff]

    def imul(x, y):
        return ((x & 0xffffffff) * (y & 0xffffffff)) & 0xffffffff

    def nxt():
        a[0] = (a[0] + 0x6d2b79f5) & 0xffffffff
        t = imul(a[0] ^ (a[0] >> 15), 1 | a[0])
        t = ((t + imul(t ^ (t >> 7), 61 | t)) & 0xffffffff) ^ t
        return ((t ^ (t >> 14)) & 0xffffffff) / 4294967296
    return nxt


def js_round(x):
    return math.floor(x + 0.5)


def percentile(vals, p):
    v = len(vals)
    return vals[min(v - 1, max(0, js_round(p * (v - 1))))]


def boot_p(vals, null):
    leq = sum(1 for v in vals if v <= null)
    geq = sum(1 for v in vals if v >= null)
    p = min(1, 2 * min(leq, geq) / len(vals))
    return (1 / len(vals), True) if p == 0 else (p, False)


def clusters_of(rows):
    cl = {}
    for r in rows:
        cl.setdefault(r['clusterId'], []).append(r)
    ids = sorted(cl)
    return [sorted(cl[i], key=lambda r: r['unitId']) for i in ids]


def ratio_boot(rows, num, den):
    cl = clusters_of(rows)
    sums = [(sum(num(r) for r in c), sum(den(r) for r in c)) for c in cl]
    rng = mulberry32(SEED)
    vals = []
    deg = 0
    k = len(sums)
    for _ in range(RESAMPLES):
        s0 = s1 = 0
        for _ in range(k):
            a, b = sums[int(rng() * k)]
            s0 += a
            s1 += b
        if s1 == 0:
            deg += 1
        else:
            vals.append(s0 / s1)
    vals.sort()
    return {'low': percentile(vals, ALPHA / 2), 'high': percentile(vals, 1 - ALPHA / 2), 'valid': len(vals), 'degenerate': deg, 'clusters': k}


def auc_of(labels, scores):
    # Mann-Whitney with average ranks: (sum of positive ranks - m(m+1)/2) / (m n). Ranks are half-integers,
    # so the numerator is exact and the one division rounds the same way in any IEEE-754 engine.
    order = sorted(range(len(scores)), key=lambda i: scores[i])
    ranks = [0.0] * len(scores)
    i = 0
    while i < len(order):
        j = i
        while j < len(order) and scores[order[j]] == scores[order[i]]:
            j += 1
        for t in range(i, j):
            ranks[order[t]] = 0.5 * (i + j - 1) + 1
        i = j
    m = sum(labels)
    nn = len(labels) - m
    if m == 0 or nn == 0:
        return float('nan')
    rp = sum(r for r, l in zip(ranks, labels) if l == 1)
    return (rp - m * (m + 1) / 2) / (m * nn)


def auc_boot(rows, stat, null=None):
    cl = clusters_of(rows)
    rng = mulberry32(SEED)
    vals = []
    deg = 0
    k = len(cl)
    for _ in range(RESAMPLES):
        draw = []
        for _ in range(k):
            draw.extend(cl[int(rng() * k)])
        v = stat(draw)
        if math.isfinite(v):
            vals.append(v)
        else:
            deg += 1
    p = boot_p(vals, null) if null is not None else (None, False)
    vals.sort()
    return {'low': percentile(vals, ALPHA / 2), 'high': percentile(vals, 1 - ALPHA / 2), 'valid': len(vals), 'degenerate': deg,
            'pValue': p[0], 'pBelow': p[1]}


def wilson(x, n):
    lo, hi = proportion_confint(x, n, alpha=ALPHA, method='wilson')
    return {'low': 0.0 if x == 0 else float(lo), 'high': 1.0 if x == n else float(hi)}


def np10(a, b, c, d):
    z = norm.ppf(1 - ALPHA / 2)

    def w(x, n):
        p = x / n
        dd = 1 + z * z / n
        cc = (p + z * z / (2 * n)) / dd
        mm = z / dd * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))
        return max(0, cc - mm), min(1, cc + mm)
    n = a + b + c + d
    p1 = (a + b) / n
    p2 = (a + c) / n
    D = p1 - p2
    l1, u1 = w(a + b, n)
    l2, u2 = w(a + c, n)
    den = (a + b) * (c + d) * (a + c) * (b + d)
    if den == 0:
        phi = 0
    else:
        num = a * d - b * c
        if num > 0:
            num = max(num - n / 2, 0)
        phi = num / math.sqrt(den)
    L = D - math.sqrt(max(0, (p1 - l1) ** 2 - 2 * phi * (p1 - l1) * (u2 - p2) + (u2 - p2) ** 2))
    U = D + math.sqrt(max(0, (u1 - p1) ** 2 - 2 * phi * (u1 - p1) * (p2 - l2) + (p2 - l2) ** 2))
    return {'estimate': D, 'low': max(-1, L), 'high': min(1, U)}


def delong(labels, s1, s2):
    y = np.array(labels)
    X = [np.array(s1, dtype=float), np.array(s2, dtype=float)]
    pos = np.where(y == 1)[0]
    neg = np.where(y == 0)[0]
    m, n = len(pos), len(neg)
    V10, V01, aucs = [], [], []
    for s in X:
        xp, xn = s[pos], s[neg]
        psi = (xp[:, None] > xn[None, :]).astype(float) + 0.5 * (xp[:, None] == xn[None, :])
        aucs.append(psi.mean())
        V10.append(psi.mean(axis=1))
        V01.append(psi.mean(axis=0))
    S10 = np.cov(np.vstack(V10))
    S01 = np.cov(np.vstack(V01))
    S = S10 / m + S01 / n
    var = S[0, 0] + S[1, 1] - 2 * S[0, 1]
    diff = aucs[0] - aucs[1]
    se = math.sqrt(var)
    z = diff / se
    q = norm.ppf(1 - ALPHA / 2)
    return {'auc1': aucs[0], 'auc2': aucs[1], 'diff': diff, 'se': se, 'z': z, 'p': 2 * norm.sf(abs(z)),
            'low': max(-1, diff - q * se), 'high': min(1, diff + q * se), 'auc1Se': math.sqrt(S[0, 0]), 'nPos': m, 'nNeg': n}


def mcn(b, c):
    t = np.array([[0, b], [c, 0]])
    p = float(mcnemar(t, exact=True).pvalue)
    k, n = min(b, c), b + c
    mid = 1.0 if n == 0 else min(1.0, float(2 * binom.cdf(k, n, 0.5) - binom.pmf(k, n, 0.5)))
    return {'b': b, 'c': c, 'p': p, 'midP': mid}


def main():
    units = json.load(open(os.path.join(FIX, 'units.json')))
    ref = [u for u in units if u['reference']['positive'] is not None]
    out = {'source': 'scripts/stats_refs_s2.py', 'alpha': ALPHA, 'resamples': RESAMPLES, 'seed': SEED, 'analyses': {}, 'pairs': {}}

    def call(u, prod):
        s = u['scores'][prod]
        return None if s is None else s >= THR[prod]

    for rule in ('intention-to-diagnose', 'exclude'):
        res = {}
        for prod in (A, B):
            rows = [u for u in ref if rule == 'intention-to-diagnose' or u['scores'][prod] is not None]

            def cell(u):
                c = call(u, prod)
                pos = u['reference']['positive']
                if c is None:  # failure under intention-to-diagnose counts against the product
                    c = not pos
                return pos, c
            tp = sum(1 for u in rows if cell(u) == (True, True))
            fn = sum(1 for u in rows if cell(u) == (True, False))
            fp = sum(1 for u in rows if cell(u) == (False, True))
            tn = sum(1 for u in rows if cell(u) == (False, False))
            P, N, T = tp + fn, fp + tn, len(rows)
            one = lambda u, want: 1 if cell(u) == want else 0
            # AUC: under intention-to-diagnose a failed positive ranks below every score and a failed negative above.
            def score(u):
                s = u['scores'][prod]
                if s is None:
                    return -math.inf if u['reference']['positive'] else math.inf
                return s
            labels = [1 if u['reference']['positive'] else 0 for u in rows]
            scores = [score(u) for u in rows]
            U = mannwhitneyu([s for s, l in zip(scores, labels) if l == 1], [s for s, l in zip(scores, labels) if l == 0]).statistic
            aucb = auc_boot(rows, lambda d: auc_of([1 if u['reference']['positive'] else 0 for u in d], [score(u) for u in d]))
            res[prod] = {
                'units': T, 'clusters': len({u['clusterId'] for u in rows}),
                'tp': tp, 'fn': fn, 'fp': fp, 'tn': tn,
                'sensitivity': {'x': tp, 'n': P, **wilson(tp, P), 'boot': ratio_boot(rows, lambda u: one(u, (True, True)), lambda u: 1 if u['reference']['positive'] else 0)},
                'specificity': {'x': tn, 'n': N, **wilson(tn, N), 'boot': ratio_boot(rows, lambda u: one(u, (False, False)), lambda u: 0 if u['reference']['positive'] else 1)},
                'falseAlarmRate': {'x': fp, 'n': N, **wilson(fp, N), 'boot': ratio_boot(rows, lambda u: one(u, (False, True)), lambda u: 0 if u['reference']['positive'] else 1)},
                'falseAlarmsPer100': {'x': fp, 'n': T, **{k: 100 * v for k, v in wilson(fp, T).items()},
                                      'boot': {k: (100 * v if k in ('low', 'high') else v) for k, v in ratio_boot(rows, lambda u: one(u, (False, True)), lambda u: 1).items()}},
                'auc': {'estimate': U / (sum(labels) * (len(labels) - sum(labels))), 'boot': aucb},
            }
        out['analyses'][rule] = res

        # Paired comparison A vs B.
        rows = [u for u in ref if rule == 'intention-to-diagnose' or (u['scores'][A] is not None and u['scores'][B] is not None)]

        def correct(u, prod):
            c = call(u, prod)
            pos = u['reference']['positive']
            if c is None:
                return False
            return c == pos
        sides = {}
        for side, want in (('positives', True), ('negatives', False)):
            rs = [u for u in rows if u['reference']['positive'] == want]
            a = sum(1 for u in rs if correct(u, A) and correct(u, B))
            b = sum(1 for u in rs if correct(u, A) and not correct(u, B))
            c = sum(1 for u in rs if not correct(u, A) and correct(u, B))
            d = sum(1 for u in rs if not correct(u, A) and not correct(u, B))
            sides[side] = {'table': [a, b, c, d], **mcn(b, c), 'difference': np10(a, b, c, d)}

        def sc(u, prod):
            s = u['scores'][prod]
            if s is None:
                return -math.inf if u['reference']['positive'] else math.inf
            return s
        labels = [1 if u['reference']['positive'] else 0 for u in rows]
        dl = delong(labels, [sc(u, A) for u in rows], [sc(u, B) for u in rows])
        dboot = auc_boot(rows, lambda d: auc_of([1 if u['reference']['positive'] else 0 for u in d], [sc(u, A) for u in d])
                         - auc_of([1 if u['reference']['positive'] else 0 for u in d], [sc(u, B) for u in d]), null=0)
        out['pairs'][rule] = {'units': len(rows), 'mcnemar': sides, 'delong': dl, 'deltaAucBoot': dboot}

    # Fixed McNemar tables (strict review T6).
    out['mcnemarTables'] = [mcn(b, c) for b, c in [(30, 0), (13, 13), (0, 0), (8, 3), (10, 25), (1, 12)]]
    with open(os.path.join(FIX, 'refs.json'), 'w') as f:
        json.dump(out, f, indent=1, allow_nan=False)
        f.write('\n')
    print(json.dumps(out['analyses']['intention-to-diagnose'][A], indent=1)[:1500])
    print(json.dumps(out['pairs'], indent=1)[:2500])


if __name__ == '__main__':
    if '--write-fixture' in sys.argv:
        write_fixture()
    else:
        main()
