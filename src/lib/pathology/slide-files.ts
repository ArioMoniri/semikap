// Turn the files of a pick or a drop into one slide. A single file is the
// slide. A 3DHISTECH MRXS slide is several files: the .mrxs index and a
// folder of the same name holding Slidedat.ini, Index.dat and Data*.dat.
// When a Slidedat.ini is among the files, that folder is the slide, whether
// the user dropped the .mrxs file with its folder, the folder alone, or the
// folder that holds both. A DICOM whole-slide image is one file per pyramid
// level: when DICOM files are among the files, they are the slide, with the
// largest first (the full-resolution level); other files are left out.

import { detectPathologyFormat, type Bytes, type PickedSlide } from '../../types';
import { omeZarrRoot } from './tilesources/ome-zarr-root';

export interface SlideInputFile {
  name: string;
  bytes: Bytes;
  hint: string;
  /** Path inside the dropped or picked folder, '/'-separated. */
  relativePath?: string;
}

/** "DICM" after the 128-byte preamble of a DICOM Part 10 file. */
const isPart10 = (b: Bytes) => b.length >= 132 && b[128] === 0x44 && b[129] === 0x49 && b[130] === 0x43 && b[131] === 0x4d;
const pathOf = (f: SlideInputFile) => (f.relativePath || f.name).replace(/^\/+/, '');
const dirOf = (path: string) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');
const baseOf = (path: string) => path.slice(path.lastIndexOf('/') + 1);

/** The slide in `files`, or null when there are none. Throws when the
 *  files are an incomplete or ambiguous MRXS slide. */
export function slideFromFiles(files: SlideInputFile[]): PickedSlide | null {
  const slidedats = files.filter((f) => f.name.toLowerCase() === 'slidedat.ini');
  if (slidedats.length > 1) {
    throw new Error(
      `The selection holds ${slidedats.length} MRXS slides (Slidedat.ini files). Open one slide at a time.`
    );
  }
  const slidedat = slidedats[0];
  if (slidedat) {
    const dir = dirOf(pathOf(slidedat));
    const folderName = baseOf(dir);
    const mrxs = files.filter((f) => f.name.toLowerCase().endsWith('.mrxs'));
    const index =
      mrxs.find((f) => f.name.slice(0, -5).toLowerCase() === folderName.toLowerCase()) ?? mrxs[0];
    const name = index?.name ?? `${folderName || 'slide'}.mrxs`;
    return {
      name,
      bytes: slidedat.bytes,
      format: 'mrxs',
      hint: dir || slidedat.hint,
      files: files
        .filter((f) => f !== slidedat && dirOf(pathOf(f)) === dir)
        .map((f) => ({ path: pathOf(f), bytes: f.bytes })),
    };
  }
  // An OME-Zarr image (A5): the folder whose metadata names multiscales, and every file in it.
  const zarrRoot = omeZarrRoot(files.map((f) => ({ path: pathOf(f), bytes: f.bytes })));
  if (zarrRoot) {
    const inside = files.filter((f) => !zarrRoot.dir || pathOf(f).startsWith(`${zarrRoot.dir}/`));
    const folder = baseOf(zarrRoot.dir) || 'image';
    return {
      name: /\.zarr$/i.test(folder) ? folder : `${folder}.zarr`,
      bytes: zarrRoot.meta as Bytes,
      format: 'ome-zarr',
      hint: zarrRoot.dir || 'OME-Zarr folder',
      files: inside.map((f) => ({ path: pathOf(f), bytes: f.bytes })),
    };
  }
  const dicom = files.filter((f) => isPart10(f.bytes));
  if (dicom.length > 0) {
    const [main, ...rest] = [...dicom].sort((a, b) => b.bytes.byteLength - a.bytes.byteLength);
    return {
      name: main!.name,
      bytes: main!.bytes,
      hint: main!.hint,
      format: 'dicom',
      ...(rest.length ? { files: rest.map((f) => ({ path: pathOf(f), bytes: f.bytes })) } : {}),
    };
  }
  const first = files.find((f) => detectPathologyFormat(f.name) !== 'unknown') ?? files[0];
  if (!first) return null;
  // A lone .mrxs file reaches openSlide, which explains what else is needed.
  return {
    name: first.name,
    bytes: first.bytes,
    hint: first.hint,
    format: detectPathologyFormat(first.name),
  };
}
