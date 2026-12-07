// Leica SCN: a BigTIFF whose first ImageDescription is XML describing a
// collection (the glass slide) holding images, each with a view (its place
// on the slide, in nanometres) and pixel dimensions (one per pyramid level,
// naming the TIFF directory that stores it).
//
// The macro image is the one whose view covers the whole collection; it is
// skipped. The first brightfield main image is shown, its dimensions in
// z-plane 0 and channel 0 forming the pyramid. Resolution is the view width
// in nanometres over the level-0 width in pixels. This follows OpenSlide's
// reading of the format.

import { SlideFormatError } from './errors';
import { child, childrenNamed, parseXml, type XmlElement } from './xml';

export interface ScnLevel {
  /** Index of the TIFF directory in the top-level IFD chain. */
  ifd: number;
  width: number;
  height: number;
}

export interface ScnLayout {
  /** Finest first. */
  levels: ScnLevel[];
  mpp: { x: number; y: number };
  /** Main images in the file; only the first is shown. */
  mainImages: number;
  device: string | null;
}

const NAMESPACES = [
  'http://www.leica-microsystems.com/scn/2010/03/10',
  'http://www.leica-microsystems.com/scn/2010/10/01',
];

export function isLeicaScn(description: string | undefined): boolean {
  return !!description && NAMESPACES.some((ns) => description.includes(ns));
}

const int = (el: XmlElement | undefined, name: string): number | null => {
  const v = el?.attrs[name];
  if (v === undefined || !/^-?\d+$/.test(v.trim())) return null;
  return Number(v);
};

export function parseLeicaScn(description: string, filename: string): ScnLayout {
  const fail = (why: string) =>
    new SlideFormatError(`Leica SCN file ${filename} could not be opened: ${why}`);
  let root: XmlElement;
  try {
    root = parseXml(description);
  } catch (e) {
    throw fail(`its XML description is not readable (${(e as Error).message}).`);
  }
  const collection = child(root, 'collection');
  const nmAcross = int(collection, 'sizeX');
  const nmDown = int(collection, 'sizeY');
  if (!collection || nmAcross === null || nmDown === null) {
    throw fail('the XML description has no collection size.');
  }

  interface Candidate {
    brightfield: boolean;
    levels: ScnLevel[];
    nmX: number;
    nmY: number;
    device: string | null;
  }
  const mains: Candidate[] = [];
  for (const image of childrenNamed(collection, 'image')) {
    const view = child(image, 'view');
    const vx = int(view, 'sizeX');
    const vy = int(view, 'sizeY');
    const ox = int(view, 'offsetX');
    const oy = int(view, 'offsetY');
    if (vx === null || vy === null || ox === null || oy === null) {
      throw fail('an image has no view size or offset.');
    }
    const isMacro = ox === 0 && oy === 0 && vx === nmAcross && vy === nmDown;
    if (isMacro) continue;
    const source = child(image, 'scanSettings', 'illuminationSettings', 'illuminationSource');
    const levels: ScnLevel[] = [];
    for (const dim of childrenNamed(child(image, 'pixels') ?? image, 'dimension')) {
      const z = dim.attrs.z;
      const c = dim.attrs.c;
      if ((z !== undefined && z.trim() !== '0') || (c !== undefined && c.trim() !== '0')) continue;
      const ifd = int(dim, 'ifd');
      const width = int(dim, 'sizeX');
      const height = int(dim, 'sizeY');
      if (ifd === null || width === null || height === null || width <= 0 || height <= 0) {
        throw fail('a pyramid level has no directory or size.');
      }
      levels.push({ ifd, width, height });
    }
    levels.sort((a, b) => b.width - a.width);
    mains.push({
      brightfield: (source?.text.trim().toLowerCase() ?? '') === 'brightfield',
      levels,
      nmX: vx,
      nmY: vy,
      device: child(image, 'device')?.attrs.model ?? null,
    });
  }
  if (mains.length === 0) throw fail('it holds only a macro image, no scanned area.');
  const main = mains.find((m) => m.brightfield);
  if (!main) {
    throw fail(
      'it has no brightfield image. Fluorescence SCN files are not supported; ' +
        'convert it to OME-TIFF with bioformats2raw and raw2ometiff, or in QuPath.'
    );
  }
  if (main.levels.length === 0) throw fail('the main image has no pyramid levels.');
  const base = main.levels[0]!;
  return {
    levels: main.levels,
    mpp: { x: main.nmX / base.width / 1000, y: main.nmY / base.height / 1000 },
    mainImages: mains.length,
    device: main.device,
  };
}
