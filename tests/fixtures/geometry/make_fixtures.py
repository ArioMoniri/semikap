"""Write the geometry import fixtures (#258, slice G1) from the two real example images.

Run from the repository root with numpy, scipy, nibabel, pillow, shapely and pycocotools installed:

    python tests/fixtures/geometry/make_fixtures.py

Inputs (real, public, de-identified, CC BY 4.0; see their README and SOURCES.json):
- examples/real/chest_ct.nii.gz: axial slices 18, 21 and 24, 256 x 196 pixels. Image x is the first
  voxel index (i) and y the second (j), as the volume is stored.
- examples/pathology/colon_he_cptac_coad.jpg: 2560 x 1024 level-0 pixels at 4.0 um/px.

Every annotation is written here from the images' own pixels (lung air, tissue), so no third-party
annotation file is used. The reference values (*.ref.json) come from pycocotools (bbox and area of
the COCO run-length masks) and Shapely (polygon areas, pixel-centre rasterisation), not from TAMIAS.
"""
import json
import os

import nibabel as nib
import numpy as np
from PIL import Image
from pycocotools import mask as cocomask
from scipy import ndimage
from shapely import contains_xy, intersects_xy
from shapely.geometry import MultiPoint, Polygon, box, mapping

OUT = os.path.dirname(os.path.abspath(__file__))
SLICES = [18, 21, 24]
W, H = 256, 196
EXAMS = {18: 'EX-01000', 21: 'EX-01021', 24: 'EX-01042'}


def lungs(z):
    """The two largest air regions inside the body on slice z, as H x W 0/1 masks (row = j, column = i)."""
    s = nib.load('examples/real/chest_ct.nii.gz').get_fdata()[:, :, z].T  # rows j, columns i
    air = s < -400
    lab, n = ndimage.label(air)
    border = set(np.unique(np.concatenate([lab[0], lab[-1], lab[:, 0], lab[:, -1]])))
    sizes = [(int((lab == k).sum()), k) for k in range(1, n + 1) if k not in border]
    sizes.sort(reverse=True)
    out = [(lab == k).astype(np.uint8) for _, k in sizes[:2]]
    out.sort(key=lambda m: np.where(m)[1].mean())  # left of the image first
    return out


def hull(mask):
    """Convex hull of the pixel corners of a mask, in corner-origin pixels, simplified."""
    ys, xs = np.where(mask)
    pts = np.concatenate([np.stack([xs + dx, ys + dy], 1) for dx in (0, 1) for dy in (0, 1)])
    return MultiPoint([tuple(p) for p in pts]).convex_hull.simplify(1.0)


def pixel_centre_area(polys, test=contains_xy):
    """Pixels whose centre lies inside any of the polygons: strictly (contains_xy) or with the boundary (intersects_xy).

    TAMIAS counts a centre exactly on an edge by the half-open even-odd rule, so its count lies between the two.
    """
    xs, ys = np.meshgrid(np.arange(W) + 0.5, np.arange(H) + 0.5)
    inside = np.zeros((H, W), bool)
    for p in polys:
        inside |= test(p, xs, ys)
    return int(inside.sum())


def ring(p):
    return [round(float(v), 3) for xy in list(p.exterior.coords)[:-1] for v in xy]


def coco():
    images, anns, ref = [], [], []
    aid = 1
    for n, z in enumerate(SLICES, start=1):
        images.append({'id': n, 'file_name': f'chest_ct_z{z:03d}.png', 'width': W, 'height': H, 'exam_id': EXAMS[z]})
        left, right = lungs(z)
        for m in (left, right):
            rle = cocomask.encode(np.asfortranarray(m))
            bbox = [float(v) for v in cocomask.toBbox(rle)]
            anns.append({
                'id': aid, 'image_id': n, 'category_id': 1, 'bbox': bbox, 'area': float(cocomask.area(rle)),
                'iscrowd': 1, 'segmentation': {'size': [H, W], 'counts': rle['counts'].decode('ascii')},
            })
            ref.append({'id': aid, 'kind': 'mask', 'bbox': bbox, 'area': int(cocomask.area(rle))})
            aid += 1
        # The left lung as one polygon, then both lungs as one two-part annotation.
        hl, hr = hull(left), hull(right)
        for parts in ([hl], [hl, hr]):
            seg = [ring(p) for p in parts]
            polys = [Polygon(np.array(s).reshape(-1, 2)) for s in seg]
            xs = [v for s in seg for v in s[0::2]]
            ys = [v for s in seg for v in s[1::2]]
            bbox = [min(xs), min(ys), max(xs) - min(xs), max(ys) - min(ys)]
            anns.append({'id': aid, 'image_id': n, 'category_id': 2, 'bbox': bbox, 'iscrowd': 0, 'segmentation': seg})
            ref.append({
                'id': aid, 'kind': 'polygon' if len(parts) == 1 else 'mask', 'bbox': bbox,
                'polygonArea': sum(p.area for p in polys), 'pixelCentresInside': pixel_centre_area(polys), 'pixelCentresCovered': pixel_centre_area(polys, intersects_xy),
            })
            aid += 1
    data = {
        'info': {'description': 'Lung outlines on three axial slices of the TAMIAS example chest CT, drawn from the image (HU < -400). For tests.'},
        'images': images,
        'categories': [{'id': 1, 'name': 'lung'}, {'id': 2, 'name': 'lung outline'}],
        'annotations': anns,
    }
    with open(os.path.join(OUT, 'coco-chest-ct.json'), 'w') as f:
        json.dump(data, f, indent=1)
    with open(os.path.join(OUT, 'coco-chest-ct.ref.json'), 'w') as f:
        json.dump({'source': 'pycocotools 2 (toBbox, area) and Shapely 2 (area, contains_xy at pixel centres)', 'annotations': ref}, f, indent=1)


    # Acceptance 1 (decision 3): the same lung boxes as TAMIAS v2 pixel and normalised files.
    rows = [(EXAMS[SLICES[a['image_id'] - 1]], f"slice-{SLICES[a['image_id'] - 1]}", a['bbox']) for a in anns if a['category_id'] == 1]
    with open(os.path.join(OUT, 'boxes-chest-ct-px.csv'), 'w') as f:
        f.write('# frame units=px order=xywh\nexam_id,image,image_width,image_height,x,y,w,h,label\n')
        for e, im, (x, y, w, h) in rows:
            f.write(f'{e},{im},{W},{H},{x:g},{y:g},{w:g},{h:g},lung\n')
    with open(os.path.join(OUT, 'boxes-chest-ct-normalized.csv'), 'w') as f:
        f.write('# frame units=normalized order=xyxy\nexam_id,image,image_width,image_height,x0,y0,x1,y1,label\n')
        for e, im, (x, y, w, h) in rows:
            f.write(f'{e},{im},{W},{H},{x / W!r},{y / H!r},{(x + w) / W!r},{(y + h) / H!r},lung\n')


def geojson():
    im = np.array(Image.open('examples/pathology/colon_he_cptac_coad.jpg').convert('RGB')).astype(int)
    tissue = ((im.max(2) - im.min(2)) > 25) & (im.mean(2) < 220)
    B = 32
    hb, wb = tissue.shape[0] // B, tissue.shape[1] // B
    blocks = tissue[: hb * B, : wb * B].reshape(hb, B, wb, B).mean((1, 3)) > 0.6
    by, bx = np.where(blocks)
    centres = np.stack([bx * B + B / 2, by * B + B / 2], 1)
    feats, ref = [], []

    def add(geom, props, fid):
        feats.append({'type': 'Feature', 'id': fid, 'geometry': geom, 'properties': props})

    # Three tissue regions: convex hulls of tissue blocks in three vertical strips; the middle one with a hole.
    for n, (a, b) in enumerate([(0, 850), (850, 1700), (1700, 2560)]):
        sel = centres[(centres[:, 0] >= a) & (centres[:, 0] < b)]
        p = MultiPoint([tuple(c) for c in sel]).convex_hull.simplify(4.0)
        if n == 1:
            p = Polygon(p.exterior.coords, [p.buffer(-120).exterior.coords])
        rings = [[[round(x, 2), round(y, 2)] for x, y in r.coords] for r in [p.exterior, *p.interiors]]
        p = Polygon(rings[0], rings[1:])
        add({'type': 'Polygon', 'coordinates': rings}, {'objectType': 'annotation', 'classification': {'name': 'Tissue', 'color': [0, 160, 0]}}, f'region-{n + 1}')
        ref.append({'feature': len(feats) - 1, 'kind': 'polygon', 'areaPx': p.area, 'areaMm2': p.area * 4.0 * 4.0 / 1e6, 'holes': len(p.interiors)})
    # A box-shaped region (becomes a box), over tissue.
    bxg = box(1200, 400, 1456, 592)
    add({'type': 'Polygon', 'coordinates': [[[x, y] for x, y in bxg.exterior.coords]]}, {'objectType': 'annotation', 'classification': {'name': 'Tumor'}}, 'box-1')
    ref.append({'feature': len(feats) - 1, 'kind': 'box2d', 'bbox': list(bxg.bounds), 'areaPx': bxg.area, 'areaMm2': bxg.area * 16 / 1e6})
    # Points on tissue: one MultiPoint of 12 (as QuPath writes a points annotation) and 5 single points with scores.
    rng = np.random.default_rng(258)
    pick = centres[rng.choice(len(centres), 17, replace=False)]
    add({'type': 'MultiPoint', 'coordinates': [[float(x), float(y)] for x, y in pick[:12]]}, {'objectType': 'annotation', 'classification': {'name': 'Mitosis'}}, 'points-1')
    for k, (x, y) in enumerate(pick[12:]):
        add({'type': 'Point', 'coordinates': [float(x), float(y)]}, {'objectType': 'annotation', 'classification': {'name': 'Mitosis'}}, f'point-{k + 1}')
    # A two-part region (MultiPolygon).
    m1, m2 = box(300, 300, 400, 380), box(450, 300, 520, 360)
    add({'type': 'MultiPolygon', 'coordinates': [[[list(c) for c in m1.exterior.coords]], [[list(c) for c in m2.exterior.coords]]]}, {'objectType': 'annotation', 'classification': {'name': 'Tissue'}}, 'multi-1')
    ref.append({'feature': len(feats) - 1, 'kind': 'multipolygon', 'areaPx': m1.area + m2.area, 'areaMm2': (m1.area + m2.area) * 16 / 1e6})
    data = {'type': 'FeatureCollection', 'features': feats}
    with open(os.path.join(OUT, 'geojson-colon.geojson'), 'w') as f:
        json.dump(data, f, indent=1)
    with open(os.path.join(OUT, 'geojson-colon.ref.json'), 'w') as f:
        json.dump({'source': 'Shapely 2 (Polygon.area), mpp 4.0 um/px from examples/pathology/colon_he_cptac_coad.json', 'points': 17, 'regions': ref}, f, indent=1)


if __name__ == '__main__':
    coco()
    geojson()
