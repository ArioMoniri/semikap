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
 *
 * Names are compared as file systems that ignore case and Unicode form
 * (macOS, Windows) compare them: `café` written either way is one name. A
 * stem is shortened so both names fit in 255 bytes of UTF-8.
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

/** The form names are compared in: one Unicode form (NFC), no case. */
export const nameKey = (n: string): string => n.normalize('NFC').toLowerCase();

/** Most file systems take names of up to 255 bytes (UTF-8 on Linux and macOS; Windows counts UTF-16 units, fewer). */
const NAME_BYTES = 255;
const LONGEST_SUFFIX = '.seg.labels.json';
const utf8 = new TextEncoder();

/**
 * `<stem><-n>`, with the stem cut (by whole characters) so that
 * `<stem><-n>.seg.labels.json`, the longer of the two names, fits.
 */
function numbered(stem: string, n: number): string {
  const suffix = n > 1 ? `-${n}` : '';
  const room = NAME_BYTES - utf8.encode(suffix + LONGEST_SUFFIX).length;
  let cut = stem;
  if (utf8.encode(cut).length > room) {
    let bytes = 0;
    cut = '';
    for (const ch of stem) {
      const b = utf8.encode(ch).length;
      if (bytes + b > room) break;
      bytes += b;
      cut += ch;
    }
    // Cut ends lose their trailing dots and spaces too (Windows drops them).
    cut = cut.replace(/[. ]+$/, '') || 'image';
  }
  return cut + suffix;
}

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
    let s = numbered(stem, 1);
    for (let n = 2; taken.has(nameKey(s)); n++) s = numbered(stem, n);
    taken.add(nameKey(s));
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

/** A file a run wrote, as its record keeps it: name, SHA-256 and size of its bytes. */
export interface FileDigest {
  name: string;
  sha256: string;
  bytes: number;
}

/** Files of a folder that are DICOM by their name (`.dcm`, DICOMDIR): not read by a run, but counted. */
export function dicomFiles(names: readonly string[]): number {
  return names.filter((n) => /\.dcm$/i.test(n) || /^dicomdir$/i.test(n)).length;
}

/** What is in the output folder already, as far as a run is concerned. */
export interface OutputFolderState {
  /** Every top-level file name in the folder. */
  existing: ReadonlySet<string>;
  /**
   * Files an earlier run of "Label a folder" wrote there and that are unchanged
   * since: listed in a record of that run with the size and SHA-256 they
   * still have (a labels file only while its mask is ours too), and the
   * records themselves.
   */
  ours: ReadonlySet<string>;
  /** The size and SHA-256 of each of `ours` but the records, for the next record to carry. */
  digests?: ReadonlyMap<string, FileDigest>;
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

const keys = (s: ReadonlySet<string>) => new Set([...s].map(nameKey));
const RECORD = /^prelabel(-\d+)?\.json$/i;

/** True for the name of a run's record (prelabel.json, prelabel-2.json…). */
export const isRecordName = (n: string): boolean => RECORD.test(n);

/**
 * The names a run writes into a folder that holds `state`: a case keeps its
 * names when they are free or an earlier run's; otherwise it takes the next
 * free `-2`, `-3`… (the rule for two images with one stem). Names compare
 * without case or Unicode form, as on macOS and Windows.
 */
export function planOutput(cases: readonly PrelabelCase[], state: OutputFolderState): OutputPlan {
  const existing = keys(state.existing);
  const ours = keys(state.ours);
  const usable = (n: string) => !existing.has(nameKey(n)) || ours.has(nameKey(n));
  const actual = (n: string) => [...state.existing].find((e) => nameKey(e) === nameKey(n))!;
  const taken = new Set<string>();
  const kept = new Set<string>();
  const out: PrelabelCase[] = [];
  for (const c of cases) {
    const stem = c.maskName.replace(/\.seg\.nii\.gz$/, '');
    let s = numbered(stem, 1);
    for (let n = 2; ; n++) {
      const mask = `${s}.seg.nii.gz`;
      const labels = `${s}.seg.labels.json`;
      const free = [mask, labels].every((x) => usable(x) && !taken.has(nameKey(x)));
      if (free) break;
      for (const x of [mask, labels]) if (!usable(x)) kept.add(actual(x));
      s = numbered(stem, n);
    }
    const next = { imageName: c.imageName, maskName: `${s}.seg.nii.gz`, labelsName: `${s}.seg.labels.json` };
    taken.add(nameKey(next.maskName));
    taken.add(nameKey(next.labelsName));
    out.push(next);
  }
  let recordName = PRELABEL_FILE;
  for (let n = 2; !usable(recordName) || taken.has(nameKey(recordName)); n++) {
    if (!usable(recordName)) kept.add(actual(recordName));
    recordName = `prelabel-${n}.json`;
  }
  const writes = [...out.flatMap((c) => [c.maskName, c.labelsName]), recordName];
  return { cases: out, recordName, replaces: writes.filter((n) => existing.has(nameKey(n))), kept: [...kept] };
}

/**
 * The files of an earlier run that stay in the folder and that this run does
 * not write again, with their size and SHA-256: its record carries them, so
 * the next run still knows them for this tool's (and only while unchanged).
 */
export function earlierFilesOf(state: OutputFolderState, plan: OutputPlan): FileDigest[] {
  const writes = new Set([...plan.cases.flatMap((c) => [c.maskName, c.labelsName]), plan.recordName].map(nameKey));
  return [...(state.digests?.values() ?? [])]
    .filter((d) => state.ours.has(d.name) && !writes.has(nameKey(d.name)) && !isRecordName(d.name))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}
