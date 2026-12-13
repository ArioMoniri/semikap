/**
 * What a row of Open › Examples says about a download: its size before, bytes
 * and time left during, and one sentence when it stops. Pure, so the wording
 * is tested without a browser (tests/example-copy.test.ts).
 */
import type { DownloadFailure, DownloadProgress } from '../fs/examples';
import { formatBytes } from './format';

/** Data must have been arriving this long before a time left is said. */
export const ETA_AFTER_MS = 2_000;

/** Whole per cent done, 0 to 100. */
export function progressPercent(p: Pick<DownloadProgress, 'loaded' | 'total'>): number {
  if (p.total <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((p.loaded / p.total) * 100)));
}

/** Seconds left at the average rate so far, or null until there are 2 s of data. */
export function secondsLeft(p: Pick<DownloadProgress, 'loaded' | 'total' | 'dataMs'>): number | null {
  if (p.dataMs < ETA_AFTER_MS || p.loaded <= 0 || p.total <= p.loaded) return null;
  return Math.max(1, Math.ceil(((p.total - p.loaded) / p.loaded) * (p.dataMs / 1000)));
}

function timeLeft(seconds: number): string {
  return seconds < 60 ? `about ${seconds} s left` : `about ${Math.round(seconds / 60)} min left`;
}

const MB = 1024 * 1024;

/**
 * A size in whole units, for text that changes many times a second: "310 KB"
 * under 1 MB, "3 MB" from there. (The row's size label keeps one decimal.)
 */
function wholeBytes(n: number): string {
  return n < MB ? `${Math.round(n / 1024)} KB` : `${Math.round(n / MB)} MB`;
}

/** "310 KB of 465 KB", then ", about 5 s left" once it can be told. */
export function progressText(p: DownloadProgress): string {
  const done = `${wholeBytes(p.loaded)} of ${wholeBytes(p.total)}`;
  if (p.stalled) return `${done}. Still waiting for the server…`;
  const left = secondsLeft(p);
  return left === null ? done : `${done}, ${timeLeft(left)}`;
}

/** "465 KB download". */
export const downloadLabel = (bytes: number): string => `${formatBytes(bytes)} download`;

/** Said in place of the size while there is no network. */
export const offlineLabel = (bytes: number): string => `Needs a network connection (${formatBytes(bytes)}).`;

/**
 * One or two sentences for a download that stopped. Never a file name or an
 * address. `online` is the browser's own word (navigator.onLine): when it
 * says there is no network, the message says so instead of "connection lost".
 */
export function failureText(f: DownloadFailure, online = true): string {
  switch (f.kind) {
    case 'connection':
      if (!online) {
        return f.saved > 0
          ? `You are offline. ${f.saved} of ${f.total} files saved; connect to download the rest.`
          : 'You are offline. Connect once to download this example.';
      }
      return f.saved > 0
        ? `The connection was lost. ${f.saved} of ${f.total} files saved.`
        : 'The connection was lost before anything was saved.';
    case 'server':
      return `The download server answered ${f.status}. Try again later, or use the example that comes with the app.`;
    case 'storage':
      return `Not enough browser storage. This example needs ${formatBytes(f.bytes)}.`;
    case 'corrupt':
      return DOWNLOAD_NOT_THE_FILE;
  }
}

/** A download that is not the file the list names (wrong size or SHA-256). Nothing was kept. */
export const DOWNLOAD_NOT_THE_FILE = 'The download was not the expected file, so nothing was saved. Try again.';

/** A saved example that could not be read: its files were removed and the row offers the download again. */
export const SAVED_COPY_REMOVED = 'The saved copy could not be read and was removed. Download it again.';

/** Said once, in the viewer, when it is not saved for offline use and there is no network. */
export const VIEWER_NOT_SAVED = 'The viewer is not saved for offline use yet. Connect once, then it works offline.';

/** id of that sentence: the Open buttons it disables point to it (aria-describedby). */
export const VIEWER_OFFLINE_NOTE_ID = 'viewer-offline-note';
