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

/** Names Windows keeps for devices, with any extension ("con.seg.nii.gz" cannot be made there). */
const RESERVED = /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])$/i;

/** A name without its NIfTI extension, reduced to characters every file system takes. */
function stemOf(name: string): string {
  const base = name.replace(IMAGE, '');
  const printable = [...base].map((ch) => (ch.charCodeAt(0) < 32 ? '_' : ch)).join('');
  // Windows also drops trailing dots and spaces from a name.
  const stem = printable.replace(/[\\/:*?"<>|]+/g, '_').replace(/^\.+/, '_').replace(/[. ]+$/, '') || 'image';
  return RESERVED.test(stem.split('.')[0]!.trim()) ? `_${stem}` : stem;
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

/** Files of a folder a run skips: masks and labels files (an earlier run's, or a person's own). */
export function skippedOutputs(names: readonly string[]): number {
  return names.filter((n) => OUTPUT.test(n) && !n.startsWith('.')).length;
}

/** What is in the output folder already, as far as a run is concerned. */
export interface OutputFolderState {
  /** Every top-level file name in the folder. */
  existing: ReadonlySet<string>;
  /**
   * Files an earlier run of "Label a folder" wrote there and that are unchanged
   * since: listed in a record of that run, and not newer than the record.
   */
  ours: ReadonlySet<string>;
}

/** Where a run writes, so it never writes over a file it did not write. */
export interface OutputPlan {
  cases: PrelabelCase[];
  /** The run's record: prelabel.json, unless a file of that name is not one of ours. */
  recordName: string;
  /** Files of an earlier run that this run writes again. */
  replaces: string[];
  /** Files already there that this run did not write: kept, and the run takes another name. */
  kept: string[];
}

const lower = (s: ReadonlySet<string>) => new Set([...s].map((n) => n.toLowerCase()));

/**
 * The names a run writes into a folder that holds `state`: a case keeps its
 * names when they are free or an earlier run's; otherwise it takes the next
 * free `-2`, `-3`… (the rule for two images with one stem). Names compare
 * without case, as on macOS and Windows.
 */
export function planOutput(cases: readonly PrelabelCase[], state: OutputFolderState): OutputPlan {
  const existing = lower(state.existing);
  const ours = lower(state.ours);
  const usable = (n: string) => !existing.has(n.toLowerCase()) || ours.has(n.toLowerCase());
  const taken = new Set<string>();
  const kept = new Set<string>();
  const out: PrelabelCase[] = [];
  for (const c of cases) {
    const stem = c.maskName.replace(/\.seg\.nii\.gz$/, '');
    let s = stem;
    for (let n = 2; ; n++) {
      const mask = `${s}.seg.nii.gz`;
      const labels = `${s}.seg.labels.json`;
      const free = [mask, labels].every((x) => usable(x) && !taken.has(x.toLowerCase()));
      if (free) break;
      for (const x of [mask, labels]) if (!usable(x)) kept.add([...state.existing].find((e) => e.toLowerCase() === x.toLowerCase())!);
      s = `${stem}-${n}`;
    }
    const next = { imageName: c.imageName, maskName: `${s}.seg.nii.gz`, labelsName: `${s}.seg.labels.json` };
    taken.add(next.maskName.toLowerCase());
    taken.add(next.labelsName.toLowerCase());
    out.push(next);
  }
  let recordName = PRELABEL_FILE;
  for (let n = 2; !usable(recordName) || taken.has(recordName.toLowerCase()); n++) {
    if (!usable(recordName)) kept.add([...state.existing].find((e) => e.toLowerCase() === recordName.toLowerCase())!);
    recordName = `prelabel-${n}.json`;
  }
  const writes = [...out.flatMap((c) => [c.maskName, c.labelsName]), recordName];
  return { cases: out, recordName, replaces: writes.filter((n) => existing.has(n.toLowerCase())), kept: [...kept] };
}
