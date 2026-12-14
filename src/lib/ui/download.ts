/**
 * How long a download's object URL stays valid after the click. WebKit (Safari,
 * and the desktop app's web view on macOS and Linux) hands a blob download to its
 * native download handler after click() returns; revoking the URL at once cancels
 * the download there. A minute covers that hand-off; the URL is freed after it.
 */
const REVOKE_AFTER_MS = 60_000;

/** Save a blob the page made as a file (no upload; stays on device). */
export function downloadBlob(name: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), REVOKE_AFTER_MS);
}

export interface DownloadTextOptions {
  /**
   * Start the file with a UTF-8 byte-order mark. Spreadsheet programs then
   * read a CSV as UTF-8, so accented and non-Latin text is not garbled.
   * Off by default: JSON, NDJSON and files other programs parse take none.
   */
  bom?: boolean;
}

/** The UTF-8 byte-order mark. */
const BOM = '\uFEFF';

/** Trigger a client-side download of a text blob (no upload; stays on device). */
export function downloadText(name: string, text: string, type: string, options: DownloadTextOptions = {}): void {
  downloadBlob(name, new Blob([options.bom ? BOM + text : text], { type }));
}
