/**
 * What the summary of a "Label a folder" run says about its output (pure):
 * where the files are, naming only what was written, and what went wrong
 * with the folder or the zip, in plain words.
 */
import type { CaseEntry } from './report';
import { count } from '../ui/format';
import { marginText } from '../inference/margins';

/** The parts of a run's result the summary reads. */
export interface RunOutcome {
  entries: readonly CaseEntry[];
  outputProblem: string | null;
  recordProblem: string | null;
  recordWritten: boolean;
  recordName: string;
  leftBehind: readonly string[];
}

/** Names in a sentence: "a, b and c", or the first few and how many more. */
export function nameList(names: readonly string[], show = 4): string {
  const shown = names.slice(0, names.length > show ? show - 1 : show);
  const rest = names.length - shown.length;
  if (rest > 0) return `${shown.join(', ')} and ${rest} more`;
  return shown.length > 1 ? `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}` : (shown[0] ?? '');
}

/** Where the files are; `folder` is null for the zip. */
export function whereText(r: RunOutcome, folder: string | null): string {
  const done = r.entries.filter((e) => e.status === 'done').length;
  const record = r.recordWritten ? r.recordName : null;
  const what = done > 0 ? `Masks and labels files${record ? ` and ${record}` : ''}` : record;
  if (!what) return folder !== null ? `Nothing was written to ${folder}.` : 'Nothing was written.';
  const verb = done > 0 || !record ? 'are' : 'is';
  return folder !== null ? `${what} ${verb} in ${folder}.` : `${what} ${verb} in the zip.`;
}

/** What went wrong with the output, or null when nothing did. */
export function problemText(r: RunOutcome, folder: string | null): string | null {
  const parts: string[] = [];
  if (r.outputProblem) {
    parts.push(
      folder !== null
        ? `${folder} stopped taking files: ${r.outputProblem}. Choose another folder and run again.`
        : `The zip could not take more files: ${r.outputProblem}. Choose a folder to save into instead.`
    );
  } else if (r.recordProblem) {
    parts.push(
      `Every mask and labels file was written, but ${r.recordName} could not be saved at the end: ${r.recordProblem}.` +
        (folder !== null ? ` The one in ${folder} still shows the run as not finished.` : '')
    );
  }
  if (r.leftBehind.length > 0) {
    const it = r.leftBehind.length === 1 ? 'it' : 'them';
    parts.push(`${nameList(r.leftBehind)} could not be removed after the failed write: delete ${it} by hand.`);
  }
  return parts.length ? parts.join(' ') : null;
}

/** What step 1 says about the chosen folder, from its counts (null: none chosen yet). */
export function imagesText(f: { folder: string; images: number; skipped: number; subfolders: number; dicom: number } | null): string {
  if (!f) return 'NIfTI images (.nii, .nii.gz) at the top of a folder.';
  const parts = [f.images > 0 ? `${count(f.images, 'NIfTI image')} in ${f.folder}.` : `No NIfTI images (.nii, .nii.gz) at the top of ${f.folder}.`];
  if (f.skipped > 0) parts.push(`${count(f.skipped, 'mask or labels file', 'masks or labels files')} left out.`);
  const notRead = [f.subfolders > 0 ? count(f.subfolders, 'subfolder') : '', f.dicom > 0 ? count(f.dicom, 'DICOM file') : ''].filter(Boolean);
  if (notRead.length) parts.push(`${notRead.join(' and ')} not read: only NIfTI images at the top of the folder are.`);
  return parts.join(' ');
}

/** The mean margin of a done case, or null (not done, not available, or nothing labelled). */
function marginOf(e: CaseEntry): number | null {
  return e.status === 'done' && e.margin?.available ? e.margin.mean : null;
}

/** Whether "least sure first" can sort these cases: at least one has a margin. */
export function canSortLeastSure(entries: readonly CaseEntry[]): boolean {
  return entries.some((e) => marginOf(e) !== null);
}

/**
 * The cases least sure first: by the case's mean margin between the top two class scores,
 * lowest first (ties in run order), then every case without one, in run order.
 */
export function leastSureFirst<T extends CaseEntry>(entries: readonly T[]): T[] {
  const withIndex = entries.map((e, i) => ({ e, i, m: marginOf(e) }));
  return withIndex
    .sort((a, b) => (a.m === null ? (b.m === null ? a.i - b.i : 1) : b.m === null ? -1 : a.m - b.m || a.i - b.i))
    .map((x) => x.e);
}

/** A row's margin in words: the score and the least sure slice, or why there is none; '' when the run did not ask. */
export function marginRowText(e: CaseEntry): string {
  if (e.status !== 'done' || !e.margin) return '';
  const m = e.margin;
  if (!m.available) return 'margin not available';
  if (m.mean === null) return 'nothing labelled, so no margin';
  const v = marginText(m.mean);
  return m.leastSureSlice !== null ? `margin ${v}, least sure on slice ${m.leastSureSlice}` : `margin ${v}`;
}
