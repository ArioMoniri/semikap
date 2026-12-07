/**
 * File names for exported masks, so a DICOM-SEG and a NIfTI of the same
 * result sort together and differ only in their extension:
 *
 *   <series>_<model or segmentation>_seg.dcm
 *   <series>_<model or segmentation>_seg.nii.gz
 *
 * Every part is reduced to letters, digits, dots and hyphens (runs of
 * anything else become one underscore), so names have no spaces and are safe
 * on every file system.
 */

const KNOWN_EXT = /\.(nii\.gz|nii|nrrd|dcm|dicom)$/i;

function safePart(s: string): string {
  return s
    .replace(/[^A-Za-z0-9.-]+/g, '_')
    .replace(/^[_.]+|[_.]+$/g, '');
}

/**
 * The series part of an export name, from the name the study was opened
 * under: file extension, "(+N more)" and "(N images)" suffixes dropped.
 */
export function seriesStem(name: string): string {
  const base = name
    .trim()
    .replace(/\s*\(\+\d+ more\)$/, '')
    .replace(/\s*\(\d+ images?\)$/, '')
    .replace(KNOWN_EXT, '');
  return safePart(base) || 'series';
}

export type MaskExportKind = 'dicom-seg' | 'nifti';

/**
 * Export file name of a mask: `<series>_<tag>_seg.dcm` or `.nii.gz`, where
 * the tag is the model that produced the mask (when it did), else the
 * segmentation's label.
 */
export function maskExportName(opts: { series: string; model?: string | null; segmentation: string; kind: MaskExportKind }): string {
  const tag = safePart(opts.model || '') || safePart(opts.segmentation) || 'segmentation';
  return `${seriesStem(opts.series)}_${tag}_seg${opts.kind === 'dicom-seg' ? '.dcm' : '.nii.gz'}`;
}
