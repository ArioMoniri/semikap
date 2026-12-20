#!/usr/bin/env python3
"""Read a DICOM-SEG back with highdicom (#156), as a second, independent reader.

Usage: python3 scripts/check_dicom_seg.py <file.dcm> [...]
Needs: pip install highdicom (not part of the app; run where it is installed).
Prints one JSON line per file: the SEG type, frame count and voxels per
segment as highdicom decodes them. Exits 1 when highdicom cannot read a file.
Compare the counts with `node scripts/check-dicom-seg.mjs` and the viewer.
"""
import json
import sys

import highdicom as hd
import numpy as np

TYPES = {"1.2.840.10008.5.1.4.1.1.66.4": "binary", "1.2.840.10008.5.1.4.1.1.66.7": "labelmap"}


def check(path):
    seg = hd.seg.segread(path)
    numbers = list(seg.segment_numbers)
    vol = seg.get_volume(combine_segments=False, segment_numbers=numbers, allow_missing_positions=True)
    arr = np.asarray(vol.array)
    segments = {}
    for k, n in enumerate(numbers):
        d = seg.get_segment_description(n)
        segments[str(n)] = {"label": str(d.segment_label), "voxels": int(np.count_nonzero(arr[..., k]))}
    return {
        "type": TYPES.get(seg.SOPClassUID, None),
        "segmentationType": seg.segmentation_type.value,
        "frames": int(seg.NumberOfFrames),
        "segments": segments,
    }


def main(paths):
    bad = 0
    for p in paths:
        try:
            print(json.dumps(check(p)))
        except Exception as e:  # highdicom refuses the file
            bad += 1
            print(json.dumps({"error": f"{type(e).__name__}: {e}"}))
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
