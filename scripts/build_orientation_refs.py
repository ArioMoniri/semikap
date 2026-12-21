#!/usr/bin/env python3
"""
Build tests/fixtures/nibabel-orientation-refs.json: reference answers from
nibabel for the voxel-axis codes TAMIAS picks (issue #176).

For maintainers only. The app never runs this; the file is the record of how
the committed reference was made, so anyone can make it again and compare.

It writes:
  - "random": affines (random rotation, random axis flips, zooms 0.3 to 5 mm,
    a small random shear on some) with nibabel's `aff2axcodes`, which is
    `io_orientation` (nearest axes of the polar factor of the affine).
  - "tilts": rotations of 44 and 46 degrees about each patient axis, and of
    the example chest CT's own affine, with their codes.
  - "noOrientation": for examples/real/chest_ct.nii.gz with sform_code and
    qform_code set to 0 (header edit only), the affine nibabel reads
    (Analyze rule: LAS, centred on the grid) and its codes.

Requirements: Python 3.10+, numpy, nibabel (built with nibabel 5.5.0,
numpy 2.5). Run from the repository root, isolated from the environment:

  python3 -I scripts/build_orientation_refs.py
"""

import json
import math

import nibabel as nib
import numpy as np

OUT = 'tests/fixtures/nibabel-orientation-refs.json'
SEED = 176
N_RANDOM = 2000


def rot(axis: int, deg: float) -> np.ndarray:
    t = math.radians(deg)
    c, s = math.cos(t), math.sin(t)
    m = np.eye(3)
    a, b = [(1, 2), (0, 2), (0, 1)][axis]
    m[a, a], m[a, b], m[b, a], m[b, b] = c, -s, s, c
    return m


def random_rotation(rng: np.random.Generator) -> np.ndarray:
    q = rng.normal(size=4)
    q /= np.linalg.norm(q)
    w, x, y, z = q
    return np.array(
        [
            [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
            [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
            [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
        ]
    )


def affine(m3: np.ndarray, t=(0.0, 0.0, 0.0)) -> np.ndarray:
    a = np.eye(4)
    a[:3, :3] = m3
    a[:3, 3] = t
    return a


def case(a: np.ndarray, **extra) -> dict:
    # Rounded first, and the codes taken from the rounded affine, so the file
    # stays small and states exactly the matrix the answer is for.
    a = np.round(a, 8)
    return {'affine': [[float(v) for v in row] for row in a], 'codes': ''.join(nib.aff2axcodes(a)), **extra}


def main() -> None:
    rng = np.random.default_rng(SEED)
    random_cases = []
    for n in range(N_RANDOM):
        m = random_rotation(rng) @ np.diag(rng.choice([-1.0, 1.0], size=3))
        if n % 3 == 0:
            m = m @ (np.eye(3) + rng.uniform(-0.15, 0.15, size=(3, 3)) * (1 - np.eye(3)))
        m = m @ np.diag(rng.uniform(0.3, 5.0, size=3))
        random_cases.append(case(affine(m, rng.uniform(-200, 200, size=3))))

    img = nib.load('examples/real/chest_ct.nii.gz')
    ct = img.affine
    tilts = []
    for axis in range(3):
        for deg in (44.0, 46.0, -44.0, -46.0):
            r = rot(axis, deg)
            tilts.append(case(affine(r), axis='xyz'[axis], degrees=deg, of='identity'))
            tilts.append(case(affine(r) @ ct, axis='xyz'[axis], degrees=deg, of='chest_ct'))
    # Two-axis tilts, where a nearest-axis choice per column and the polar
    # factor can disagree.
    for a1, a2 in ((0, 1), (1, 2), (0, 2)):
        for deg in (44.0, 46.0):
            r = rot(a1, deg) @ rot(a2, deg)
            tilts.append(case(affine(r), axis='xyz'[a1] + 'xyz'[a2], degrees=deg, of='identity'))

    hdr = img.header.copy()
    hdr['sform_code'] = 0
    hdr['qform_code'] = 0
    base = hdr.get_best_affine()
    no_orientation = {
        'file': 'examples/real/chest_ct.nii.gz',
        'shape': [int(s) for s in img.shape],
        **case(base),
    }

    with open(OUT, 'w', encoding='utf-8') as f:
        json.dump(
            {
                'source': 'scripts/build_orientation_refs.py',
                'nibabel': nib.__version__,
                'seed': SEED,
                'random': random_cases,
                'tilts': tilts,
                'noOrientation': no_orientation,
            },
            f,
            separators=(',', ':'),
        )
        f.write('\n')
    print(f'wrote {OUT}: {len(random_cases)} random, {len(tilts)} tilts')


if __name__ == '__main__':
    main()
