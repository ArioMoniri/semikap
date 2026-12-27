"""Reference values for the finding matcher (#258, slice G2): tests/finding-match.test.ts.

Run from the repository root with numpy, scipy, shapely, pycocotools and nibabel installed (checked with
NumPy 2.5, SciPy 1.18.1, Shapely 2.2, pycocotools 2.0.11, nibabel 5.5):

    python3 scripts/match_refs_g2.py      # writes tests/fixtures/match/refs.json

Every expected value is computed here, independently of the TypeScript code:
- IoU of two boxes: pycocotools.mask.iou on [x, y, w, h] boxes.
- Greedy IoU matching on the real chest CT: pycocotools COCOeval.evaluateImg (one IoU threshold, every
  area, no detection limit), whose dtMatches/gtMatches give the matched pairs.
- Maximum-cardinality matching: scipy.optimize.linear_sum_assignment(maximize=True) on each connected
  component of the eligible pairs (scipy.sparse.csgraph.connected_components), with the weight the
  plan states: (pairs in the component + 1) for every eligible pair, plus its quality in [0, 1]
  (IoU, or 1 - d / (largest d in the component + 1) for a distance), plus 1e-9 x the score.
- Point in a polygon dilated by r: Shapely, on the polygon and the point scaled to micrometres by
  mppX and mppY; a point hits when polygon.distance(point) <= r (the exact disk dilation, which is what
  polygon.buffer(r) approximates). Holes count: a point in a hole is outside.
- Hungarian on plain weight matrices: scipy.optimize.linear_sum_assignment(maximize=True).

Inputs are the two real example images, through the G1 fixtures drawn from their own pixels:
- tests/fixtures/geometry/coco-chest-ct.json: lung boxes on three slices of examples/real/chest_ct.nii.gz
  (pixel spacing 1.316406 mm from the NIfTI header).
- tests/fixtures/geometry/geojson-colon.geojson: points and tissue regions on
  examples/pathology/colon_he_cptac_coad.jpg (4.0 um/px).
The product findings are drawn here from those references with a fixed seed (shifted, resized, extra).
"""
import json
import math
import os

import nibabel as nib
import numpy as np
from pycocotools import mask as cocomask
from pycocotools.coco import COCO
from pycocotools.cocoeval import COCOeval
from scipy.optimize import linear_sum_assignment
from scipy.sparse import csr_matrix
from scipy.sparse.csgraph import connected_components
from shapely import affinity
from shapely.geometry import Point, Polygon, box

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
GEO = os.path.join(ROOT, 'tests', 'fixtures', 'geometry')
OUT = os.path.join(ROOT, 'tests', 'fixtures', 'match')
rng = np.random.default_rng(2582)


def r4(v):
    return round(float(v), 4)


def distinct_scores(n):
    """n different scores in (0.05, 0.99), in a random order."""
    return [round(0.05 + 0.94 * (k + 1) / (n + 1), 6) for k in rng.permutation(n)]


def xywh(b):
    return [b[0], b[1], b[2] - b[0], b[3] - b[1]]


# ---------------------------------------------------------------------------
# A. IoU of boxes (pycocotools)
# ---------------------------------------------------------------------------
def iou_pairs():
    out = []
    for _ in range(60):
        a = rng.uniform(0, 100, 2)
        b = a + rng.uniform(-30, 30, 2)
        sa, sb = rng.uniform(1, 40, 2), rng.uniform(1, 40, 2)
        A = [r4(a[0]), r4(a[1]), r4(a[0] + sa[0]), r4(a[1] + sa[1])]
        B = [r4(b[0]), r4(b[1]), r4(b[0] + sb[0]), r4(b[1] + sb[1])]
        iou = cocomask.iou([xywh(A)], [xywh(B)], [0])[0][0]
        out.append({'a': A, 'b': B, 'iou': float(iou)})
    # Edge cases: identical, touching, contained.
    for A, B in [([0, 0, 10, 10], [0, 0, 10, 10]), ([0, 0, 10, 10], [10, 0, 20, 10]), ([0, 0, 10, 10], [2, 2, 4, 4])]:
        out.append({'a': A, 'b': B, 'iou': float(cocomask.iou([xywh(A)], [xywh(B)], [0])[0][0])})
    return out


# ---------------------------------------------------------------------------
# B. Hungarian on weight matrices (scipy)
# ---------------------------------------------------------------------------
def hungarian():
    out = []
    for rows, cols in [(1, 4), (3, 5), (5, 3), (7, 7), (10, 12), (12, 10), (20, 20)]:
        w = np.round(rng.uniform(0, 1, (rows, cols)), 4)
        r, c = linear_sum_assignment(w, maximize=True)
        out.append({'weights': w.tolist(), 'pairs': [[int(i), int(j)] for i, j in zip(r, c)], 'total': float(w[r, c].sum())})
    return out


# ---------------------------------------------------------------------------
# Max-cardinality reference: components, then scipy per component
# ---------------------------------------------------------------------------
def max_cardinality(eligible, quality, scores):
    """eligible: P x R bool; quality: P x R in [0, 1]; scores: P. Returns sorted [pred, ref] pairs."""
    P, R = eligible.shape
    if P == 0 or R == 0 or not eligible.any():
        return []
    adj = np.zeros((P + R, P + R), bool)
    adj[:P, P:] = eligible
    adj[P:, :P] = eligible.T
    n, lab = connected_components(csr_matrix(adj), directed=False)
    pairs = []
    for c in range(n):
        ps = [i for i in range(P) if lab[i] == c]
        rs = [j for j in range(R) if lab[P + j] == c]
        if not ps or not rs:
            continue
        sub = eligible[np.ix_(ps, rs)]
        k = min(len(ps), len(rs))
        w = np.where(sub, (k + 1) + quality[np.ix_(ps, rs)] + 1e-9 * np.array(scores)[ps][:, None], 0.0)
        ri, ci = linear_sum_assignment(w, maximize=True)
        for a, b in zip(ri, ci):
            if sub[a, b]:
                pairs.append([ps[a], rs[b]])
    return sorted(pairs)


def greedy(eligible, value, scores, ids_p, ids_r, larger_better):
    """The plan's greedy rule: score desc, then the best value over eligible refs, then id; each takes its best free ref."""
    P, R = eligible.shape
    sign = 1 if larger_better else -1

    def best(i):
        vs = [value[i, j] for j in range(R) if eligible[i, j]]
        return sign * max(sign * v for v in vs) if vs else None

    def key(i):
        b = best(i)
        return (-scores[i], 0 if b is not None else 1, -(sign * b) if b is not None else 0, ids_p[i])

    used = set()
    pairs = []
    for i in sorted(range(P), key=key):
        cand = [j for j in range(R) if eligible[i, j] and j not in used]
        if not cand:
            continue
        j = sorted(cand, key=lambda j: (-(sign * value[i, j]), ids_r[j]))[0]
        used.add(j)
        pairs.append([i, j])
    return sorted(pairs)


# ---------------------------------------------------------------------------
# C. Boxes on the real chest CT
# ---------------------------------------------------------------------------
def chest_ct():
    coco = json.load(open(os.path.join(GEO, 'coco-chest-ct.json')))
    spacing = float(nib.load(os.path.join(ROOT, 'examples', 'real', 'chest_ct.nii.gz')).header.get_zooms()[0])
    images = []
    gt_all, dt_all = [], []
    for im in coco['images']:
        refs = [a for a in coco['annotations'] if a['image_id'] == im['id'] and a['category_id'] == 1]
        ref_boxes = [[a['bbox'][0], a['bbox'][1], a['bbox'][0] + a['bbox'][2], a['bbox'][1] + a['bbox'][3]] for a in refs]
        preds = []
        for k, b in enumerate(ref_boxes):
            for _ in range(int(rng.integers(1, 3))):
                w, h = b[2] - b[0], b[3] - b[1]
                s = rng.uniform(0.75, 1.25, 2)
                cx = (b[0] + b[2]) / 2 + rng.uniform(-0.25, 0.25) * w
                cy = (b[1] + b[3]) / 2 + rng.uniform(-0.25, 0.25) * h
                nw, nh = w * s[0], h * s[1]
                preds.append([r4(max(0, cx - nw / 2)), r4(max(0, cy - nh / 2)), r4(min(256, cx + nw / 2)), r4(min(196, cy + nh / 2))])
        # One box between the lungs (the mediastinum), a false alarm.
        preds.append([r4(118 + rng.uniform(-3, 3)), r4(60 + rng.uniform(-3, 3)), r4(140), r4(120)])
        scores = distinct_scores(len(preds))
        assert len(set(scores)) == len(scores)
        images.append({'image': im['file_name'], 'exam': im['exam_id'], 'refs': ref_boxes, 'preds': preds, 'scores': scores})
        for j, b in enumerate(ref_boxes):
            gt_all.append({'id': len(gt_all) + 1, 'image_id': im['id'], 'category_id': 1, 'bbox': xywh(b), 'area': (b[2] - b[0]) * (b[3] - b[1]), 'iscrowd': 0, '_j': j})
        for i, b in enumerate(preds):
            dt_all.append({'id': len(dt_all) + 1, 'image_id': im['id'], 'category_id': 1, 'bbox': xywh(b), 'area': (b[2] - b[0]) * (b[3] - b[1]), 'score': scores[i], '_i': i})

    gt = COCO()
    gt.dataset = {'images': [{'id': im['id']} for im in coco['images']], 'categories': [{'id': 1}], 'annotations': [dict(a) for a in gt_all]}
    gt.createIndex()
    dt = gt.loadRes([dict(d) for d in dt_all])
    results = {}
    for t in (0.3, 0.5, 0.7):
        ev = COCOeval(gt, dt, 'bbox')
        ev.params.iouThrs = np.array([t])
        ev.params.areaRng = [[0, 1e10]]
        ev.params.areaRngLbl = ['all']
        ev.params.maxDets = [1000]
        ev.evaluate()
        per = []
        for n, im in enumerate(coco['images']):
            e = [x for x in ev.evalImgs if x and x['image_id'] == im['id']][0]
            gid = {a['id']: a['_j'] for a in gt_all if a['image_id'] == im['id']}
            did = {d['id']: d['_i'] for d in dt_all if d['image_id'] == im['id']}
            pairs = sorted([did[d], gid[int(m)]] for d, m in zip(e['dtIds'], e['dtMatches'][0]) if m > 0)
            # Max-cardinality on the same IoUs.
            refs, preds, sc = images[n]['refs'], images[n]['preds'], images[n]['scores']
            iou = np.array(cocomask.iou([xywh(p) for p in preds], [xywh(r) for r in refs], [0] * len(refs)))
            elig = (iou >= t) & (iou > 0)
            per.append({'greedy': pairs, 'maxCardinality': max_cardinality(elig, iou, sc), 'iou': np.round(iou, 12).tolist()})
        results[str(t)] = per
    # Centre distance in mm (pixel spacing from the NIfTI header) and centre-in-box.
    dist = {}
    for r_mm in (10.0, 20.0):
        per = []
        for im in images:
            cp = np.array([[(p[0] + p[2]) / 2, (p[1] + p[3]) / 2] for p in im['preds']])
            cr = np.array([[(p[0] + p[2]) / 2, (p[1] + p[3]) / 2] for p in im['refs']])
            d = np.hypot((cp[:, None, 0] - cr[None, :, 0]) * spacing, (cp[:, None, 1] - cr[None, :, 1]) * spacing)
            elig = d <= r_mm
            ids_p = [f'p{i:03d}' for i in range(len(cp))]
            ids_r = [f'r{j:03d}' for j in range(len(cr))]
            per.append({
                'greedy': greedy(elig, d, im['scores'], ids_p, ids_r, False),
                'maxCardinality': max_cardinality_dist(elig, d, im['scores']),
            })
        dist[str(r_mm)] = per
    inbox = []
    for im in images:
        cp = [((p[0] + p[2]) / 2, (p[1] + p[3]) / 2) for p in im['preds']]
        elig = np.array([[r[0] <= x <= r[2] and r[1] <= y <= r[3] for r in im['refs']] for x, y in cp])
        inbox.append({'eligible': elig.astype(int).tolist()})
    return {'spacingMm': spacing, 'images': images, 'iou': results, 'centreDistanceMm': dist, 'centreInBox': inbox}


def max_cardinality_dist(elig, d, scores):
    """Max-cardinality for a distance rule: quality 1 - d / (largest eligible d in the component + 1)."""
    P, R = elig.shape
    if not elig.any():
        return []
    adj = np.zeros((P + R, P + R), bool)
    adj[:P, P:] = elig
    adj[P:, :P] = elig.T
    n, lab = connected_components(csr_matrix(adj), directed=False)
    q = np.zeros_like(d)
    for c in range(n):
        ps = [i for i in range(P) if lab[i] == c]
        rs = [j for j in range(R) if lab[P + j] == c]
        if not ps or not rs:
            continue
        sub = elig[np.ix_(ps, rs)]
        if not sub.any():
            continue
        dm = d[np.ix_(ps, rs)][sub].max()
        for a in ps:
            for b in rs:
                q[a, b] = 1 - d[a, b] / (dm + 1)
    return max_cardinality(elig, q, scores)


# ---------------------------------------------------------------------------
# D. Points and regions on the real colon slide
# ---------------------------------------------------------------------------
def colon():
    gj = json.load(open(os.path.join(GEO, 'geojson-colon.geojson')))
    mpp = 4.0
    pts = []
    regions = []
    for f in gj['features']:
        g = f['geometry']
        if g['type'] == 'MultiPoint':
            pts += [list(map(float, c)) for c in g['coordinates']]
        elif g['type'] == 'Point':
            pts.append(list(map(float, g['coordinates'])))
        elif g['type'] == 'Polygon' and f['properties']['classification']['name'] == 'Tissue':
            regions.append({'id': f['id'], 'rings': g['coordinates']})
    # Product points near each reference point, at set distances in µm, in a random direction.
    preds, scores = [], []
    for k, (x, y) in enumerate(pts):
        for d_um in ([0.0, 3.0] if k % 3 == 0 else [7.4] if k % 3 == 1 else [7.6, 12.0]):
            a = rng.uniform(0, 2 * math.pi)
            preds.append([r4(x + d_um / mpp * math.cos(a)), r4(y + d_um / mpp * math.sin(a))])
    for _ in range(6):
        preds.append([r4(rng.uniform(0, 2560)), r4(rng.uniform(0, 1024))])
    scores = distinct_scores(len(preds))
    assert len(set(scores)) == len(scores)
    P = np.array(preds)
    R = np.array(pts)
    d = np.hypot((P[:, None, 0] - R[None, :, 0]) * mpp, (P[:, None, 1] - R[None, :, 1]) * mpp)
    elig = d <= 7.5
    ids_p = [f'p{i:03d}' for i in range(len(P))]
    ids_r = [f'r{j:03d}' for j in range(len(R))]
    points = {
        'refs': pts, 'preds': preds, 'scores': scores, 'mpp': mpp, 'radiusUm': 7.5,
        'distanceUm': np.round(d, 9).tolist(),
        'greedy': greedy(elig, d, scores, ids_p, ids_r, False),
        'maxCardinality': max_cardinality_dist(elig, d, scores),
    }
    # Points over the slide against the tissue regions dilated by 75 µm (CAMELYON16), one region with a hole.
    polys = [Polygon(r['rings'][0], r['rings'][1:]) for r in regions]
    qp = []
    for p in polys:
        # Points inside, in the hole, and just inside and outside the dilated boundary.
        ext = p.exterior
        for t in np.linspace(0, 1, 9, endpoint=False):
            b = ext.interpolate(t, normalized=True)
            nx, ny = b.x - p.centroid.x, b.y - p.centroid.y
            n = math.hypot(nx, ny)
            for off_um in (-20.0, 0.0, 74.0, 76.0, 200.0):
                qp.append([r4(b.x + nx / n * off_um / mpp), r4(b.y + ny / n * off_um / mpp)])
        for h in p.interiors:
            c = Polygon(h).centroid
            qp.append([r4(c.x), r4(c.y)])
            for t in np.linspace(0, 1, 5, endpoint=False):
                b = h.interpolate(t, normalized=True)
                nx, ny = c.x - b.x, c.y - b.y
                n = math.hypot(nx, ny)
                for off_um in (10.0, 70.0, 90.0):
                    qp.append([r4(b.x + nx / n * off_um / mpp), r4(b.y + ny / n * off_um / mpp)])
    for _ in range(40):
        qp.append([r4(rng.uniform(0, 2560)), r4(rng.uniform(0, 1024))])
    qscores = distinct_scores(len(qp))
    assert len(set(qscores)) == len(qscores)
    scaled = [affinity.scale(p, xfact=mpp, yfact=mpp, origin=(0, 0)) for p in polys]
    dist = np.array([[s.distance(Point(x * mpp, y * mpp)) for s in scaled] for x, y in qp])
    elig = dist <= 75.0
    buffered = [s.buffer(75.0, quad_segs=256) for s in scaled]
    buf = np.array([[b.covers(Point(x * mpp, y * mpp)) for b in buffered] for x, y in qp])
    ids_p = [f'p{i:03d}' for i in range(len(qp))]
    ids_r = [r['id'] for r in regions]
    dilated = {
        'regions': regions, 'points': qp, 'scores': qscores, 'mpp': mpp, 'radiusUm': 75.0,
        'distanceUm': np.round(dist, 9).tolist(),
        'eligible': elig.astype(int).tolist(),
        # buffer() agrees with distance() except within its polygonal approximation of the circle.
        'bufferAgrees': bool((buf == elig).all()),
        'inside': [[int(p.covers(Point(x, y))) for p in polys] for x, y in qp],
        'greedy': greedy(elig, dist, qscores, ids_p, ids_r, False),
    }
    return {'points': points, 'dilated': dilated}


# ---------------------------------------------------------------------------
# E. An anisotropic slide: µm per pixel 0.25 x 0.5
# ---------------------------------------------------------------------------
def anisotropic():
    outer = [[10, 10], [110, 10], [110, 60], [60, 90], [10, 60]]
    hole = [[40, 30], [80, 30], [80, 50], [40, 50]]
    poly = Polygon(outer, [hole])
    mx, my = 0.25, 0.5
    s = affinity.scale(poly, xfact=mx, yfact=my, origin=(0, 0))
    pts = [[r4(x), r4(y)] for x in np.linspace(0, 130, 27) for y in np.linspace(0, 100, 21)]
    r = 6.0
    dist = [s.distance(Point(x * mx, y * my)) for x, y in pts]
    return {
        'outer': outer, 'hole': hole, 'mppX': mx, 'mppY': my, 'radiusUm': r, 'points': pts,
        'distanceUm': [round(float(v), 9) for v in dist],
        'hit': [int(v <= r) for v in dist],
        'inside': [int(poly.covers(Point(x, y))) for x, y in pts],
    }


if __name__ == '__main__':
    os.makedirs(OUT, exist_ok=True)
    data = {
        'source': 'scripts/match_refs_g2.py: pycocotools (mask.iou, COCOeval), scipy.optimize.linear_sum_assignment, Shapely (distance, covers, buffer)',
        'iou': iou_pairs(),
        'hungarian': hungarian(),
        'chestCt': chest_ct(),
        'colon': colon(),
        'anisotropic': anisotropic(),
    }
    with open(os.path.join(OUT, 'refs.json'), 'w') as f:
        json.dump(data, f, separators=(',', ':'))
        f.write('\n')
    print('wrote', os.path.join(OUT, 'refs.json'), os.path.getsize(os.path.join(OUT, 'refs.json')), 'bytes')
