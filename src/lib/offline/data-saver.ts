/**
 * The browser asks for less data ("Data Saver", `navigator.connection.saveData`).
 * The app then does not start the viewer in the background (#160); it is
 * loaded, and saved for offline use, when Review is first opened online or
 * by Settings › Storage › "Make available offline".
 */
export function savesData(): boolean {
  if (typeof navigator === 'undefined') return false;
  const c = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
  return c?.saveData === true;
}

/** Said in Settings › Storage while the viewer is not saved and Data Saver is on. */
export const DATA_SAVER_VIEWER =
  'Data Saver is on, so the viewer is not downloaded in the background. It is saved for offline use when you choose Make available offline, or the first time you open Review while online.';
