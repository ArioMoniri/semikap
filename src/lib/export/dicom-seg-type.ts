/**
 * The two kinds of DICOM-SEG the Export step writes (#156).
 *
 * - Classic binary (Segmentation Storage, 1.2.840.10008.5.1.4.1.1.66.4): one
 *   1-bit frame per segment and slice, so segments may overlap. Read by
 *   nearly every PACS and DICOM tool. Written uncompressed (Explicit VR
 *   Little Endian), which older readers expect for 1-bit frames.
 * - Label map (Label Map Segmentation Storage, 1.2.840.10008.5.1.4.1.1.66.7,
 *   DICOM 2024): one value per voxel, RLE Lossless. Smaller and faster to
 *   load, but only newer viewers read it, and a voxel holds one segment.
 */

export type DicomSegType = 'binary' | 'labelmap';

export const BINARY_SEG_SOP_CLASS = '1.2.840.10008.5.1.4.1.1.66.4';
export const LABELMAP_SEG_SOP_CLASS = '1.2.840.10008.5.1.4.1.1.66.7';
const EXPLICIT_VR_LE = '1.2.840.10008.1.2.1';
const RLE_LOSSLESS = '1.2.840.10008.1.2.5';

/** Options for OHIF's `generateSegmentation` command (@cornerstonejs/adapters). */
export function dicomSegSaveOptions(type: DicomSegType): { sopClassUID: string; transferSyntaxUID: string; transferSyntaxUid: string } {
  const sopClassUID = type === 'binary' ? BINARY_SEG_SOP_CLASS : LABELMAP_SEG_SOP_CLASS;
  const ts = type === 'binary' ? EXPLICIT_VR_LE : RLE_LOSSLESS;
  return { sopClassUID, transferSyntaxUID: ts, transferSyntaxUid: ts };
}

/** The kind of SEG a SOP Class UID names, or null for neither. */
export function dicomSegTypeOf(sopClassUID: unknown): DicomSegType | null {
  if (sopClassUID === BINARY_SEG_SOP_CLASS) return 'binary';
  if (sopClassUID === LABELMAP_SEG_SOP_CLASS) return 'labelmap';
  return null;
}

/** What the Export step's "DICOM-SEG type" choice shows. */
export const DICOM_SEG_TYPES: ReadonlyArray<{ value: DicomSegType; label: string; hint: string }> = [
  {
    value: 'binary',
    label: 'Classic binary (widest support)',
    hint: 'Read by most PACS and DICOM tools. Segments may overlap. Pick this unless you know the reader takes label maps.',
  },
  {
    value: 'labelmap',
    label: 'Label map (newer, smaller)',
    hint: 'One value per voxel, so segments cannot overlap. Smaller file, but only recent viewers and tools read it.',
  },
];
