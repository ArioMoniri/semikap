/**
 * Which files of a chosen folder a "Label a folder" run reads, and the names
 * it writes for each (pure).
 *
 * v1 reads NIfTI images (`.nii`, `.nii.gz`) at the top of the folder. Files a
 * run writes are never read as images, so a folder can be labelled again
 * with the masks of an earlier run inside it:
 *
 *   <stem>.seg.nii.gz      the mask, on the image's own grid
 *   <stem>.seg.labels.json the labels file (tamias.labels.v1) beside it
 *   prelabel.json          the run's record
 */

/**
 * "Label a folder" is offered for a radiology segmentation model of the
 * Library (one the Run step can run on a NIfTI volume); never for
 * classification, detection, encoders, or pathology models.
 */
export function canLabelFolder(m: { family: string; kind: string; viewer: string; entry?: unknown }): boolean {
  return m.family === 'task' && m.kind === 'segmentation' && m.viewer === 'radiology' && !!m.entry;
}

/** The run's record, one per output folder or zip. */
export const PRELABEL_FILE = 'prelabel.json';

const IMAGE = /\.(nii|nii\.gz)$/i;
const OUTPUT = /\.seg\.(nii\.gz|nii|labels\.json)$/i;

/** One image of the run and the files written for it. */
export interface PrelabelCase {
  /** The file's name in the chosen folder (the user's own name for it; no path). */
  imageName: string;
  /** Mask file name in the output folder. */
  maskName: string;
  /** Labels file name in the output folder. */
  labelsName: string;
}

/** A name without its NIfTI extension, reduced to characters every file system takes. */
function stemOf(name: string): string {
  const base = name.replace(IMAGE, '');
  const printable = [...base].map((ch) => (ch.charCodeAt(0) < 32 ? '_' : ch)).join('');
  return printable.replace(/[\\/:*?"<>|]+/g, '_').replace(/^\.+/, '_') || 'image';
}

/** True for a name a run reads as an image: NIfTI, and not one of the files a run writes. */
export function isPrelabelImage(name: string): boolean {
  return IMAGE.test(name) && !OUTPUT.test(name) && !name.startsWith('.');
}

/**
 * The cases of a folder, sorted by name (numbers in order: case2 before
 * case10). Two images with one stem (`a.nii` and `a.nii.gz`) get `a`,
 * `a-2`, so no mask is written over another.
 */
export function prelabelCases(names: readonly string[]): PrelabelCase[] {
  const images = [...new Set(names.filter(isPrelabelImage))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const taken = new Set<string>();
  return images.map((imageName) => {
    const stem = stemOf(imageName);
    let s = stem;
    for (let n = 2; taken.has(s.toLowerCase()); n++) s = `${stem}-${n}`;
    taken.add(s.toLowerCase());
    return { imageName, maskName: `${s}.seg.nii.gz`, labelsName: `${s}.seg.labels.json` };
  });
}

/** Every name a run over these cases writes. */
export function outputNames(cases: readonly PrelabelCase[]): string[] {
  return [...cases.flatMap((c) => [c.maskName, c.labelsName]), PRELABEL_FILE];
}
