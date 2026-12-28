"""Reference values for tests/detection-metrics.test.ts (#258 slice H1: false positives per mm²,
FROC and count agreement on pathology slides).

Needs numpy and scipy (checked with NumPy 2.5.3, SciPy 1.18.1). Run it isolated:

  python3 -I scripts/stats_refs_h1.py --write-fixture   # regenerate tests/fixtures/detection-metrics/units.json
  python3 -I scripts/stats_refs_h1.py                   # write tests/fixtures/detection-metrics/refs.json

The fixture is a made-up table of point findings (pure math, no images): 22 slides of 12 pseudonymous
patients, level-0 pixels of 0.5 x 0.25 um (not square), one product. Reference objects are at least
300 um apart, so every match is unambiguous; product points are within 4 um of their reference
(true positives and duplicates), at least 200 um from any reference (false positives), or near a
reference labelled "uncertain" (absorbed). One slide has no product output (a failure) and one has no
usable reference.

Every reference is computed here independently of the TypeScript code:
- matching: greedy by score over the plan's centre distance d = sqrt((dx*mppX)^2 + (dy*mppY)^2) <= 10 um;
- tissue area: mask pixels x (mppX x downsample) x (mppY x downsample) x 1e-6 mm^2;
- Garwood exact Poisson interval: scipy.stats.chi2.ppf;
- FROC: thresholds at every distinct score, the curve's upper envelope, numpy.interp for the linear
  reader and the best sensitivity at or below each rate for the step reader;
- Bland-Altman: numpy mean and standard deviation (ddof 1), scipy.stats.norm.ppf and scipy.stats.t.ppf,
  limits' interval after Bland & Altman (1999);
- Lin's concordance correlation coefficient with 1/n moments and its Fisher-z interval with Lin's
  standard error (Lin 1989, corrected 2000);
- patient-cluster bootstrap: a port of the scheme in src/lib/stats/cluster-bootstrap.ts (mulberry32,
  patients in sorted order, units in a patient by sorted id, sums of a patient added in ascending
  order, nearest-rank percentile with JavaScript's Math.round).
"""
import json
import math
import os
import random
import sys

import numpy as np
from scipy.stats import chi2, norm, t as student_t

HERE = os.path.dirname(os.path.abspath(__file__))
FIX = os.path.join(HERE, '..', 'tests', 'fixtures', 'detection-metrics')
MPP = (0.5, 0.25)
DOWNSAMPLE = (16, 16)
TOL_UM = 10.0
THRESHOLD = 0.5
ALPHA = 0.05
RESAMPLES = 400
SEED = 20261227
RATES = [0.25, 0.5, 1, 2, 4, 8]
AREA_PER = 2.0  # false positives per 2 mm^2
SHA_MODEL = 'b' * 64


def finding(fid, slide, x_um, y_um, product, score=None, label=None, index=0):
    f = {'id': fid,
         'image': {'kind': 'slide-level0', 'slideKey': slide, 'dims': [40000, 80000], 'mppX': MPP[0], 'mppY': MPP[1],
                   'mppSource': 'file', 'reader': 'tamias'},
         'shape': {'kind': 'point', 'x': round(x_um / MPP[0], 3), 'y': round(y_um / MPP[1], 3)},
         'product': product, 'version': '1' if product == 'A' else 'reference',
         'source': {'format': 'tamias-json', 'fileSha256': ('c' if product == 'A' else 'd') * 64, 'index': index}}
    if score is not None:
        f['score'] = score
    if label is not None:
        f['label'] = label
    return f


def write_fixture():
    rnd = random.Random(1258)
    used = set()

    def score(lo, hi):
        while True:
            s = round(rnd.uniform(lo, hi), 3)
            if s not in used:
                used.add(s)
                return s
    units = []
    n = 0
    for p in range(1, 13):
        pid = 'patient-%02d' % p
        for _ in range(rnd.choice([1, 2, 2, 3])):
            n += 1
            sid = 'slide-%03d' % n
            refs, preds = [], []
            positive = rnd.random() < 0.6
            n_refs = rnd.randint(1, 6) if positive else 0
            # Reference objects on a 400 um grid, so any two are at least 300 um apart.
            cells = rnd.sample([(i, j) for i in range(1, 40) for j in range(1, 40)], n_refs + 1)
            for k in range(n_refs):
                cx, cy = cells[k][0] * 400.0, cells[k][1] * 400.0
                refs.append(finding('%s-r%d' % (sid, k), sid, cx, cy, 'reference', index=len(refs)))
                if rnd.random() < 0.75:
                    preds.append(finding('%s-p%d' % (sid, len(preds)), sid, cx + rnd.uniform(-2.5, 2.5), cy + rnd.uniform(-2.5, 2.5), 'A',
                                         score=score(0.2, 0.99), index=len(preds)))
                    if rnd.random() < 0.3:  # a duplicate on the same object
                        preds.append(finding('%s-p%d' % (sid, len(preds)), sid, cx + rnd.uniform(-2.5, 2.5), cy + rnd.uniform(-2.5, 2.5),
                                             'A', score=score(0.2, 0.99), index=len(preds)))
            if rnd.random() < 0.25:  # an area to ignore, with a product point on it
                cx, cy = cells[n_refs][0] * 400.0, cells[n_refs][1] * 400.0
                refs.append(finding('%s-r%d' % (sid, len(refs)), sid, cx, cy, 'reference', label='uncertain', index=len(refs)))
                preds.append(finding('%s-p%d' % (sid, len(preds)), sid, cx + 1.0, cy - 1.0, 'A', score=score(0.3, 0.95), index=len(preds)))
            for _ in range(rnd.choice([0, 0, 1, 1, 2, 3, 4])):  # false positives, 200 um off the grid
                gx, gy = rnd.randint(1, 38) * 400.0 + 200.0, rnd.randint(1, 38) * 400.0 + 200.0
                preds.append(finding('%s-p%d' % (sid, len(preds)), sid, gx, gy, 'A', score=score(0.05, 0.9), index=len(preds)))
            mask_pixels = rnd.randint(40000, 220000)
            units.append({'unitId': sid, 'clusterId': pid, 'level': 'slide', 'strata': {},
                          'reference': {'positive': positive, 'findings': refs},
                          'scores': {'A': max([f['score'] for f in preds], default=0.0)},
                          'findings': {'A': preds},
                          'tissue': {'maskPixels': mask_pixels, 'mpp': {'x': MPP[0], 'y': MPP[1], 'source': 'file'},
                                     'downsample': {'x': DOWNSAMPLE[0], 'y': DOWNSAMPLE[1]}, 'source': 'tissue-model',
                                     'sha256': SHA_MODEL, 'threshold': 0.5}})
    # One failure (no output) on a positive slide, and one slide with no usable reference.
    posi = [u for u in units if u['reference']['positive']]
    posi[2]['scores']['A'] = None
    posi[2]['findings'] = {}
    posi[4]['reference']['positive'] = None
    # A tie across slides: the first point of one slide takes the score of the last point of another.
    a = next(u for u in units if u['findings'].get('A') and u is not posi[2])
    b = [u for u in units if u['findings'].get('A') and u is not a and u is not posi[2]][-1]
    a['findings']['A'][0]['score'] = b['findings']['A'][-1]['score']
    a['scores']['A'] = max(f['score'] for f in a['findings']['A'])
    os.makedirs(FIX, exist_ok=True)
    with open(os.path.join(FIX, 'units.json'), 'w') as f:
        json.dump(units, f, indent=1)
        f.write('\n')
    print('wrote', len(units), 'slides of', len({u['clusterId'] for u in units}), 'patients')


# --- matching -----------------------------------------------------------------------------------

def dist_um(p, r):
    return math.hypot((p['shape']['x'] - r['shape']['x']) * MPP[0], (p['shape']['y'] - r['shape']['y']) * MPP[1])


def match(refs, preds, op):
    """Greedy by score. Returns (tp scores, fp scores, n real refs, product count at op)."""
    real = [r for r in refs if r.get('label') != 'uncertain']
    ignored = [r for r in refs if r.get('label') == 'uncertain']
    kept = [p for p in preds if op is None or p['score'] >= op]
    kept.sort(key=lambda p: (-p['score'], p['id']))
    taken = {}
    tp, fp, dup, absorbed = [], [], [], []
    for p in kept:
        cand = sorted([(dist_um(p, r), r['id']) for r in real if dist_um(p, r) <= TOL_UM and r['id'] not in taken])
        if cand:
            taken[cand[0][1]] = p['id']
            tp.append(p['score'])
        elif any(dist_um(p, r) <= TOL_UM for r in ignored):
            absorbed.append(p['score'])
        elif any(dist_um(p, r) <= TOL_UM for r in real):
            dup.append(p['score'])  # duplicates: ignore
        else:
            fp.append(p['score'])
    return {'tp': tp, 'fp': fp, 'dup': dup, 'absorbed': absorbed, 'refs': len(real)}


def area_mm2(t):
    return t['maskPixels'] * (t['mpp']['x'] * t['downsample']['x']) * (t['mpp']['y'] * t['downsample']['y']) * 1e-6


def rows_for(units, rule):
    rows = []
    for u in units:
        if u['reference']['positive'] is None:
            continue
        failed = u['scores']['A'] is None
        if failed and rule == 'exclude':
            continue
        preds = [] if failed else u['findings']['A']
        at_op = match(u['reference']['findings'], preds, THRESHOLD)
        sweep = match(u['reference']['findings'], preds, None)
        rows.append({'unitId': u['unitId'], 'clusterId': u['clusterId'], 'area': area_mm2(u['tissue']),
                     'tp': len(at_op['tp']), 'fp': len(at_op['fp']), 'fn': at_op['refs'] - len(at_op['tp']),
                     'dup': len(at_op['dup']), 'absorbed': len(at_op['absorbed']), 'refs': at_op['refs'],
                     'count': len(at_op['tp']) + len(at_op['fp']) + len(at_op['dup']),
                     'tpScores': sweep['tp'], 'fpScores': sweep['fp']})
    return rows


# --- bootstrap port ----------------------------------------------------------------------------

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


def percentile(vals, p):
    v = len(vals)
    return vals[min(v - 1, max(0, math.floor(p * (v - 1) + 0.5)))]


def clusters_of(rows):
    cl = {}
    for r in rows:
        cl.setdefault(r['clusterId'], []).append(r)
    return [sorted(cl[i], key=lambda r: r['unitId']) for i in sorted(cl)]


def summary(vals, deg, k, scale=1.0):
    vals.sort()
    return {'low': percentile(vals, ALPHA / 2) * scale, 'high': percentile(vals, 1 - ALPHA / 2) * scale,
            'valid': len(vals), 'degenerate': deg, 'clusters': k}


def ratio_boot(rows, num, den, scale=1.0):
    cl = clusters_of(rows)
    sums = [(sum(sorted(num(r) for r in c)), sum(sorted(den(r) for r in c))) for c in cl]
    rng = mulberry32(SEED)
    vals, deg, k = [], 0, len(sums)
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
    return summary(vals, deg, k, scale)


def rows_boot(rows, stat):
    cl = clusters_of(rows)
    rng = mulberry32(SEED)
    vals, deg, k = [], 0, len(cl)
    for _ in range(RESAMPLES):
        draw = []
        for _ in range(k):
            draw.extend(cl[int(rng() * k)])
        v = stat(draw)
        if v is not None and math.isfinite(v):
            vals.append(v)
        else:
            deg += 1
    return summary(vals, deg, k)


# --- FROC ---------------------------------------------------------------------------------------

def froc(rows, axis, reader):
    n_refs = sum(r['refs'] for r in rows)
    if n_refs == 0:
        return None
    den = len(rows) if axis == 'per-slide' else sum(r['area'] for r in rows) / AREA_PER
    tps = np.array([s for r in rows for s in r['tpScores']])
    fps = np.array([s for r in rows for s in r['fpScores']])
    thresholds = sorted(set(tps.tolist()) | set(fps.tolist()), reverse=True)
    # Brute force: the counts at every threshold.
    pts = [(0, 0)] + [(int((fps >= t).sum()), int((tps >= t).sum())) for t in thresholds]
    # Upper envelope: the most true positives at each false positive count.
    env = {}
    for f, tcount in pts:
        env[f] = max(env.get(f, 0), tcount)
    fs = sorted(env)
    x = [f / den for f in fs]
    y = [env[f] / n_refs for f in fs]
    if reader == 'linear':
        sens = [float(v) for v in np.interp(RATES, x, y)]
    else:
        sens = [max(yy for xx, yy in zip(x, y) if xx <= r) for r in RATES]
    return {'sensitivities': sens, 'score': sum(sens) / len(sens), 'points': [[a, b] for a, b in zip(x, y)], 'regions': n_refs}


# --- agreement ----------------------------------------------------------------------------------

def bland_altman(ref, prod, scale):
    r = np.array(ref, dtype=float)
    p = np.array(prod, dtype=float)
    d = p - r if scale == 'linear' else np.log(p + 0.5) - np.log(r + 0.5)
    n = len(d)
    bias = float(d.mean())
    sd = float(d.std(ddof=1))
    z = float(norm.ppf(1 - ALPHA / 2))
    tq = float(student_t.ppf(1 - ALPHA / 2, n - 1))
    se_bias = sd / math.sqrt(n)
    se_loa = sd * math.sqrt(1 / n + z * z / (2 * (n - 1)))
    lo, hi = bias - z * sd, bias + z * sd
    return {'n': n, 'bias': bias, 'sd': sd, 'z': z, 'loaLow': lo, 'loaHigh': hi,
            'biasCi': [bias - tq * se_bias, bias + tq * se_bias],
            'loaLowCi': [lo - tq * se_loa, lo + tq * se_loa], 'loaHighCi': [hi - tq * se_loa, hi + tq * se_loa]}


def ccc(x, y):
    x = np.array(x, dtype=float)
    y = np.array(y, dtype=float)
    n = len(x)
    mx, my = x.mean(), y.mean()
    sx2, sy2 = x.var(), y.var()  # 1/n moments, as Lin defines them
    sxy = ((x - mx) * (y - my)).mean()
    rc = 2 * sxy / (sx2 + sy2 + (mx - my) ** 2)
    r = sxy / math.sqrt(sx2 * sy2)
    u = (my - mx) / (sx2 * sy2) ** 0.25
    sep = math.sqrt(((1 - r * r) * rc * rc * (1 - rc * rc) / (r * r) + 2 * rc ** 3 * (1 - rc) * u * u / r
                     - rc ** 4 * u ** 4 / (2 * r * r)) / (n - 2))
    zt = math.atanh(rc)
    set_ = sep / (1 - rc * rc)
    q = float(norm.ppf(1 - ALPHA / 2))
    return {'ccc': float(rc), 'pearson': float(r), 'zLow': math.tanh(zt - q * set_), 'zHigh': math.tanh(zt + q * set_)}


def ccc_only(x, y):
    x = np.array(x, dtype=float)
    y = np.array(y, dtype=float)
    mx, my = x.mean(), y.mean()
    den = x.var() + y.var() + (mx - my) ** 2
    if den == 0:
        return None
    return float(2 * ((x - mx) * (y - my)).mean() / den)


def garwood(k, area):
    lo = 0.0 if k == 0 else float(chi2.ppf(ALPHA / 2, 2 * k) / 2)
    hi = float(chi2.ppf(1 - ALPHA / 2, 2 * k + 2) / 2)
    return {'k': k, 'low': lo, 'high': hi, 'lowRate': lo / area * AREA_PER, 'highRate': hi / area * AREA_PER}


def analysis(rows):
    tp = sum(r['tp'] for r in rows)
    fp = sum(r['fp'] for r in rows)
    fn = sum(r['fn'] for r in rows)
    area = sum(r['area'] for r in rows)
    per_slide_rates = sorted(r['fp'] / r['area'] * AREA_PER for r in rows)
    ref_counts = [r['refs'] for r in rows]
    counts = [r['count'] for r in rows]

    def ba_stat(key, scale):
        def f(draw):
            if len(draw) < 2:
                return None
            b = bland_altman([r['refs'] for r in draw], [r['count'] for r in draw], scale)
            return b[key]
        return f
    return {
        'slides': len(rows), 'clusters': len({r['clusterId'] for r in rows}),
        'tp': tp, 'fp': fp, 'fn': fn, 'duplicates': sum(r['dup'] for r in rows), 'absorbed': sum(r['absorbed'] for r in rows),
        'areaMm2': area,
        'findingSensitivity': {'estimate': tp / (tp + fn), 'boot': ratio_boot(rows, lambda r: r['tp'], lambda r: r['refs'])},
        'fpPerSlide': {'estimate': fp / len(rows), 'boot': ratio_boot(rows, lambda r: r['fp'], lambda r: 1)},
        'fpPerArea': {'estimate': fp / area * AREA_PER, 'median': float(np.median(per_slide_rates)),
                      'boot': ratio_boot(rows, lambda r: r['fp'], lambda r: r['area'], AREA_PER), 'garwood': garwood(fp, area)},
        'frocPerSlideLinear': {**froc(rows, 'per-slide', 'linear'),
                               'boot': rows_boot(rows, lambda d: (froc(d, 'per-slide', 'linear') or {'score': None})['score'])},
        'frocPerSlideStep': froc(rows, 'per-slide', 'step'),
        'frocPerAreaLinear': {**froc(rows, 'per-area', 'linear'),
                              'boot': rows_boot(rows, lambda d: (froc(d, 'per-area', 'linear') or {'score': None})['score'])},
        'counts': {
            'reference': ref_counts, 'product': counts,
            'linear': {**bland_altman(ref_counts, counts, 'linear'),
                       'boot': {k: rows_boot(rows, ba_stat(k, 'linear')) for k in ('bias', 'loaLow', 'loaHigh')}},
            'log': bland_altman(ref_counts, counts, 'log'),
            'ccc': {**ccc(ref_counts, counts),
                    'boot': rows_boot(rows, lambda d: ccc_only([r['refs'] for r in d], [r['count'] for r in d]))},
        },
    }


def main():
    units = json.load(open(os.path.join(FIX, 'units.json')))
    out = {'source': 'scripts/stats_refs_h1.py', 'alpha': ALPHA, 'resamples': RESAMPLES, 'seed': SEED, 'rates': RATES,
           'areaPerMm2': AREA_PER, 'analyses': {}}
    for rule in ('intention-to-diagnose', 'exclude'):
        out['analyses'][rule] = analysis(rows_for(units, rule))
    # Garwood pins of sprint-patho-eval §4.3.
    out['garwood'] = [garwood(k, 1.0 / AREA_PER) for k in (0, 1, 10, 37)]
    # Hand fixtures: Lin's CCC for y = x and y = x + 1; FROC of sprint-patho-eval §4.4 is pinned in the test.
    out['cccHand'] = {'same': ccc_only([1, 2, 3, 4, 5], [1, 2, 3, 4, 5]), 'plusOne': ccc_only([1, 2, 3, 4, 5], [2, 3, 4, 5, 6])}
    with open(os.path.join(FIX, 'refs.json'), 'w') as f:
        json.dump(out, f, indent=1, allow_nan=False)
        f.write('\n')
    a = out['analyses']['intention-to-diagnose']
    print(json.dumps({k: v for k, v in a.items() if k != 'counts'}, indent=1)[:3000])
    print(json.dumps(a['counts']['linear'], indent=1)[:1500])
    print(json.dumps(a['counts']['ccc'], indent=1))
    print(json.dumps(out['garwood'], indent=1))


if __name__ == '__main__':
    if '--write-fixture' in sys.argv:
        write_fixture()
    else:
        main()
