// Tile-source dispatcher. Routes on the file's magic bytes (the extension
// is only used for error messages): TIFF-based slides (OME-TIFF, plain
// pyramidal TIFF, Aperio SVS including JPEG 2000, Hamamatsu NDPI, Leica SCN)
// go through geotiff.js, stand-alone JPEG 2000 through OpenJPEG, 3DHISTECH
// MRXS (Slidedat.ini plus its folder) through mrxs.ts, Zeiss CZI through
// czi.ts, PNG / JPEG through the browser's image decoder, DICOM whole-slide
// images (one file per level) through dicom-wsi.ts. DICOM is checked first
// (#283): a DICOM whole-slide image from IDC holds a TIFF header in its
// preamble and would otherwise be read as TIFF. Other DICOM files are sent to
// Radiology by name.

import { detectPathologyFormat, isPlausibleMpp } from '../../../types';
import type { SlideFile, TileLoader } from '../../../types';
import { createCziTileLoader, isCziFile } from './czi';
import { decodeDicomwebSlide } from './dicomweb-ref';
import { SlideFormatError } from './errors';
import { createJp2TileLoader } from './jp2-image';
import { isJ2kCodestream, isJp2File } from './jp2k';
import { createMrxsTileLoader, isMrxsSlidedat } from './mrxs';
import { createOmeTiffTileLoader } from './ome-tiff';
import { createSingleFileTileLoader } from './single-file';
import { omeZarrRoot } from './ome-zarr-root';
import { withStackView } from '../stack-view';

export type SlideContainer = 'dicom' | 'tiff' | 'png' | 'jpeg' | 'jp2' | 'mrxs' | 'czi' | 'unknown';

/** "DICM" after the 128-byte preamble of a DICOM Part 10 file. */
function isDicomFile(b: Uint8Array): boolean {
  return b.length >= 132 && b[128] === 0x44 && b[129] === 0x49 && b[130] === 0x43 && b[131] === 0x4d;
}

/** VL Whole Slide Microscopy Image Storage, the SOP class of a DICOM WSI. */
const WSI_SOP_CLASS = '1.2.840.10008.5.1.4.1.1.77.1.6';

/** True when the file meta group (at the start of the file) names the WSI SOP class. */
function isDicomWsi(b: Uint8Array): boolean {
  const head = new TextDecoder('latin1').decode(b.subarray(132, Math.min(b.length, 132 + 4096)));
  return head.includes(WSI_SOP_CLASS);
}

/** Identify the container from the first bytes of the file. */
export function sniffSlideContainer(bytes: Uint8Array): SlideContainer {
  const b = bytes;
  // Before TIFF: a DICOM WSI's preamble may hold a TIFF header (#283).
  if (isDicomFile(b)) return 'dicom';
  if (b.length >= 4) {
    // II*\0 / MM\0* (classic TIFF), II+\0 / MM\0+ (BigTIFF)
    if (b[0] === 0x49 && b[1] === 0x49 && (b[2] === 0x2a || b[2] === 0x2b) && b[3] === 0x00)
      return 'tiff';
    if (b[0] === 0x4d && b[1] === 0x4d && b[2] === 0x00 && (b[3] === 0x2a || b[3] === 0x2b))
      return 'tiff';
    if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'png';
  }
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg';
  if (isJp2File(b) || isJ2kCodestream(b)) return 'jp2';
  if (isMrxsSlidedat(b)) return 'mrxs';
  if (isCziFile(b)) return 'czi';
  return 'unknown';
}

/** Every reader's resolution goes through the same check (#262): a value
 *  outside 0.05 to 20 µm/px is not a scan resolution, so it is not used and
 *  the metadata says what the file gave. */
export function withPlausibleMpp(loader: TileLoader): TileLoader {
  const { mppX, mppY } = loader.meta;
  if (mppX === null || mppY === null || (isPlausibleMpp(mppX) && isPlausibleMpp(mppY))) return loader;
  loader.meta = { ...loader.meta, mppX: null, mppY: null, mppIgnored: { x: mppX, y: mppY, reason: 'out-of-range' } };
  return loader;
}

export async function openSlide(args: {
  bytes: Uint8Array;
  filename: string;
  /** The other files of a multi-file slide (MRXS). */
  files?: SlideFile[];
}): Promise<TileLoader> {
  // Slides with several channels or focal planes show what the channel panel chooses (A1).
  return withStackView(withPlausibleMpp(await openAnySlide(args)));
}

async function openAnySlide({
  bytes,
  filename,
  files = [],
}: {
  bytes: Uint8Array;
  filename: string;
  /** The other files of a multi-file slide (MRXS). */
  files?: SlideFile[];
}): Promise<TileLoader> {
  // A slide on a DICOMweb server, opened from its reference (A3).
  const remote = decodeDicomwebSlide(bytes);
  if (remote) {
    const { createDicomwebWsiTileLoader } = await import('./dicomweb-wsi');
    return createDicomwebWsiTileLoader(remote, filename);
  }
  // An OME-Zarr folder (A5): `bytes` is its root metadata, `files` the store.
  if (detectPathologyFormat(filename) === 'ome-zarr' || (files.length > 0 && omeZarrRoot(files))) {
    const root = omeZarrRoot(files);
    if (!root) {
      throw new SlideFormatError(
        `OME-Zarr image ${filename} needs its whole folder: use Open folder and choose the .zarr folder, or drop it.`
      );
    }
    const { createOmeZarrTileLoader } = await import('./ome-zarr');
    return createOmeZarrTileLoader(files, root.dir, filename);
  }
  const container = sniffSlideContainer(bytes);
  if (container === 'dicom') {
    if (!isDicomWsi(bytes)) throw dicomError(filename);
    // dcmjs and the DICOM reader load only when a DICOM slide is opened.
    const { createDicomWsiTileLoader } = await import('./dicom-wsi');
    return createDicomWsiTileLoader(bytes, filename, files);
  }
  if (container === 'mrxs') return createMrxsTileLoader(bytes, filename, files);
  if (detectPathologyFormat(filename) === 'mrxs') {
    throw new SlideFormatError(
      `MRXS slide ${filename} is only the index file: the images are in the folder of the same ` +
        `name next to it. Drop the .mrxs file and that folder together (or the folder that holds ` +
        `both), or use Open folder and choose the folder that holds them.`
    );
  }
  if (container === 'png' || container === 'jpeg') {
    return createSingleFileTileLoader(bytes, filename);
  }
  if (container === 'jp2') return createJp2TileLoader(bytes, filename);
  if (container === 'czi') return createCziTileLoader(bytes, filename);
  if (container === 'tiff') {
    try {
      return await createOmeTiffTileLoader(bytes, filename);
    } catch (e) {
      if (e instanceof SlideFormatError) throw e;
      throw conversionError(filename, (e as Error).message);
    }
  }
  throw new Error(
    `${filename} is not a supported slide. TAMIAS opens OME-TIFF, pyramidal TIFF, ` +
      `Aperio SVS, Hamamatsu NDPI, Leica SCN, Ventana BIF, 3DHISTECH MRXS, Zeiss CZI, DICOM whole-slide images, ` +
      `JPEG 2000, PNG and JPEG. Other vendor formats need ` +
      `converting to OME-TIFF first, for example with bioformats2raw and raw2ometiff.`
  );
}

/** A DICOM file that is not a whole-slide image, in the slide view (#283). */
function dicomError(filename: string): SlideFormatError {
  return new SlideFormatError(
    `${filename} is a DICOM file, not a slide. Open it in Radiology, which reads DICOM series.`
  );
}

function conversionError(filename: string, cause: string): Error {
  const format = detectPathologyFormat(filename);
  if (format === 'ome-tiff') {
    // Already the target format: re-exporting is the only useful advice.
    return new Error(
      `OME-TIFF file ${filename} could not be opened: ${cause}\n\n` +
        `The file may be damaged or use a TIFF feature TAMIAS does not read. ` +
        `Re-export it, for example in QuPath (File > Export > OME-TIFF) or with ` +
        `bfconvert -pyramid-resolutions 4 -compression JPEG "${filename}" out.ome.tif.`
    );
  }
  const vendor =
    format === 'svs'
      ? 'Aperio SVS file'
      : format === 'ndpi'
        ? 'Hamamatsu NDPI file'
        : format === 'scn'
          ? 'Leica SCN file'
          : 'TIFF file';
  return new Error(
    `${vendor} ${filename} could not be opened: ${cause}\n\n` +
      `Common causes are NDPI files over 4 GB or a damaged file. ` +
      `Convert it to OME-TIFF offline:\n\n` +
      `  bioformats2raw "${filename}" out.zarr && raw2ometiff out.zarr out.ome.tif\n\n` +
      `or in QuPath: File > Export > OME-TIFF.`
  );
}
