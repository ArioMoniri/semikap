#!/usr/bin/env python3
"""
Helpers for the pathology viewer self-test (e2e/pathology-self-test.spec.ts),
run at test time with Pillow. Nothing they make is kept in the repository.

  grid OUT WIDTH HEIGHT PITCH LINE UM_PER_PX
      Write a calibration grid: a white RGB TIFF with black lines LINE px
      wide every PITCH px, starting at 0, across and down, and XResolution
      and YResolution of 10 000 / UM_PER_PX pixels per centimetre
      (ResolutionUnit 3), Deflate-compressed. A measurement target with a
      hand-computable ground truth, like a stage micrometer: it stands in for
      no tissue.

  crop IMAGE X Y WIDTH HEIGHT
      Decode IMAGE with Pillow (an independent decoder: the browser has its
      own) and write the rectangle's pixels to stdout as raw RGB, row by row.

Run with python3 -I -B from the repository root.
"""
import sys

from PIL import Image, ImageDraw


def grid(out, width, height, pitch, line, um_per_px):
    im = Image.new('RGB', (width, height), (255, 255, 255))
    d = ImageDraw.Draw(im)
    for x in range(0, width, pitch):
        d.rectangle([x, 0, x + line - 1, height - 1], fill=(0, 0, 0))
    for y in range(0, height, pitch):
        d.rectangle([0, y, width - 1, y + line - 1], fill=(0, 0, 0))
    per_cm = 10000.0 / um_per_px
    im.save(out, compression='tiff_deflate', x_resolution=per_cm, y_resolution=per_cm, resolution_unit=3)


def crop(image, x, y, width, height):
    with Image.open(image) as im:
        rgb = im.convert('RGB').crop((x, y, x + width, y + height))
        sys.stdout.buffer.write(rgb.tobytes())


def main(argv):
    if len(argv) == 7 and argv[0] == 'grid':
        grid(argv[1], int(argv[2]), int(argv[3]), int(argv[4]), int(argv[5]), float(argv[6]))
    elif len(argv) == 6 and argv[0] == 'crop':
        crop(argv[1], *(int(v) for v in argv[2:]))
    else:
        sys.exit(__doc__)


if __name__ == '__main__':
    main(sys.argv[1:])
