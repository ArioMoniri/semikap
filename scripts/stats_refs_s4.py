"""Reference values for tests/subgroup-results.test.ts (#258 slice S4, the pre-specified subgroup).

Needs statsmodels (checked with statsmodels 0.15.0) and the helpers of scripts/stats_refs_s2.py.

  python3 scripts/stats_refs_s4.py   # write tests/fixtures/results-engine/subgroup-refs.json

Input: the S2 fixture tests/fixtures/results-engine/units.json (60 made-up exams of 30 patients; pure
math, no images), Product A at its S2 threshold (0.5, score >= threshold), sensitivity, for:
- `site`: site-1 (group A) against site-2 (group B). Every patient is at one site, so the patient
  bootstrap is stratified by group (patients resampled within each group, keeping its patient count).
- `shift`: day (exam number not a multiple of 3) against night (a multiple of 3), a field derived here and in the test. Patients
  have exams in both groups, so the bootstrap resamples patients without strata (both groups move
  together), and Newcombe's independence assumption does not hold.

Every reference is computed here independently of the TypeScript code:
- Newcombe hybrid score, method 10: statsmodels `confint_proportions_2indep(count1, nobs1, count2,
  nobs2, method='newcomb', compare='diff')`, group B first (the plan's difference is B - A).
- Wilson per group: statsmodels `proportion_confint(method='wilson')`.
- Patient bootstrap of pB - pA: an independent port of src/lib/stats/cluster-bootstrap.ts (mulberry32,
  strata in code-point order, patients in code-point order within a stratum, one draw per patient of
  the stratum, nearest-rank percentile with JavaScript's Math.round). A draw with no reference-positive
  exam in a group is degenerate and is left out.
"""
import json
import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from stats_refs_s2 import ALPHA, FIX, RESAMPLES, SEED, THR, A, mulberry32, percentile, wilson  # noqa: E402
from statsmodels.stats.proportion import confint_proportions_2indep  # noqa: E402


def shift(u):
    return 'night' if int(u['unitId'][1:]) % 3 == 0 else 'day'


def field_value(u, field):
    return shift(u) if field == 'shift' else u['strata'].get(field)


def boot_diff(rows, field, ga, gb, tp, pos):
    by = {}
    for r in rows:
        by.setdefault(r['clusterId'], []).append(r)
    groups_of = {c: {field_value(r, field) for r in rs} for c, rs in by.items()}
    spans = sum(1 for g in groups_of.values() if len(g) > 1)
    stratified = spans == 0

    def sums(rs):
        return [sum(tp(r) for r in rs if field_value(r, field) == gb), sum(pos(r) for r in rs if field_value(r, field) == gb),
                sum(tp(r) for r in rs if field_value(r, field) == ga), sum(pos(r) for r in rs if field_value(r, field) == ga)]
    ids = sorted(by)
    clusters = [(next(iter(groups_of[i])) if stratified else '', sums(by[i])) for i in ids]
    strata = sorted({s for s, _ in clusters}) if stratified else ['']
    groups = [[c for s, c in clusters if s == st] for st in strata]
    rng = mulberry32(SEED)
    vals = []
    deg = 0
    for _ in range(RESAMPLES):
        acc = [0, 0, 0, 0]
        for g in groups:
            m = len(g)
            for _ in range(m):
                s = g[int(rng() * m)]
                for t in range(4):
                    acc[t] += s[t]
        if acc[1] == 0 or acc[3] == 0:
            deg += 1
        else:
            vals.append(acc[0] / acc[1] - acc[2] / acc[3])
    vals.sort()
    return {'low': percentile(vals, ALPHA / 2), 'high': percentile(vals, 1 - ALPHA / 2), 'valid': len(vals), 'degenerate': deg,
            'clusters': len(ids), 'stratified': stratified, 'clustersInBothGroups': spans}


def main():
    units = json.load(open(os.path.join(FIX, 'units.json')))
    ref = [u for u in units if u['reference']['positive'] is not None]
    out = {'source': 'scripts/stats_refs_s4.py', 'alpha': ALPHA, 'resamples': RESAMPLES, 'seed': SEED, 'product': A,
           'threshold': THR[A], 'metric': 'sensitivity', 'comparisons': {}}
    for field, ga, gb in (('site', 'site-1', 'site-2'), ('shift', 'day', 'night')):
        res = {}
        for rule in ('intention-to-diagnose', 'exclude'):
            rows = [u for u in ref if rule == 'intention-to-diagnose' or u['scores'][A] is not None]

            def tp(u):
                s = u['scores'][A]
                return 1 if u['reference']['positive'] and s is not None and s >= THR[A] else 0

            def pos(u):
                return 1 if u['reference']['positive'] else 0
            g = {}
            for name, val in (('a', ga), ('b', gb)):
                rs = [u for u in rows if field_value(u, field) == val]
                x, n = sum(tp(u) for u in rs), sum(pos(u) for u in rs)
                g[name] = {'value': val, 'units': len(rs), 'clusters': len({u['clusterId'] for u in rs}), 'x': x, 'n': n, **wilson(x, n)}
            low, high = confint_proportions_2indep(g['b']['x'], g['b']['n'], g['a']['x'], g['a']['n'], method='newcomb', compare='diff', alpha=ALPHA)
            in_groups = [u for u in rows if field_value(u, field) in (ga, gb)]
            res[rule] = {'units': len(rows), 'other': len(rows) - len(in_groups), 'groupA': g['a'], 'groupB': g['b'],
                         'difference': g['b']['x'] / g['b']['n'] - g['a']['x'] / g['a']['n'],
                         'newcombe': {'low': float(low), 'high': float(high)},
                         'boot': boot_diff(in_groups, field, ga, gb, tp, pos)}
        out['comparisons'][field] = res
    with open(os.path.join(FIX, 'subgroup-refs.json'), 'w') as f:
        json.dump(out, f, indent=1, allow_nan=False)
        f.write('\n')
    print(json.dumps(out, indent=1))


if __name__ == '__main__':
    main()
