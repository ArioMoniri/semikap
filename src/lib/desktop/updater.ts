/**
 * Desktop auto-update glue.
 *
 * `isTauri()` only returns true when the page is loaded inside the Tauri
 * WebView shell — never in the plain browser PWA. We dynamic-import the
 * plugin so the browser bundle does not pay any cost for code it never runs.
 */

export function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

/**
 * What the desktop shell tells the page before any script runs
 * (`window.__TAMIAS_DESKTOP__`, set in src-tauri/src/lib.rs). Null in the
 * browser and in desktop builds older than this field.
 */
export interface DesktopInfo {
  /** A debug build (`tauri build --debug`, `tauri dev`): no update checks. */
  debugBuild: boolean;
  /** The http://127.0.0.1 origin the app is served from, null if it is not. */
  origin: string | null;
  /** The fixed local port was taken, so the page runs from tauri://localhost. */
  portBusy: boolean;
  port: number;
}

export function desktopInfo(): DesktopInfo | null {
  if (typeof window === 'undefined') return null;
  const info = (window as Window & { __TAMIAS_DESKTOP__?: DesktopInfo }).__TAMIAS_DESKTOP__;
  return info && typeof info === 'object' ? info : null;
}

export interface DesktopUpdateInfo {
  available: boolean;
  /** Semver of the available update, when one exists. */
  version?: string;
  /** Markdown release notes, when the manifest provides them. */
  notes?: string;
  /** Release-time ISO timestamp (server-supplied). */
  pubDate?: string;
  /** The version running now, as the updater sees it. */
  currentVersion?: string;
  /**
   * Imperative: download + install + restart the app. `onProgress` hears the
   * bytes downloaded so far and the size, once the server has said it.
   */
  apply?: (onProgress?: (downloaded: number, total: number | null) => void) => Promise<void>;
  /** Set when no check was made: debug builds never offer updates. */
  skipped?: 'debug-build';
}

/**
 * Check the configured update endpoint(s). Returns `{available: false}` in
 * the browser PWA and in debug desktop builds (no request is made). In the desktop build, when an update is published, the
 * caller can present a UI and invoke `apply()` to download + install +
 * restart. Errors (network, missing manifest, signature mismatch) are
 * swallowed and surfaced as `available: false`; the caller decides whether
 * to log them.
 */
export async function checkDesktopUpdate(): Promise<DesktopUpdateInfo> {
  if (!isTauri()) return { available: false };
  // A debug build is never the published version: every check would offer
  // the latest release as an "update" (and installing it would replace the
  // build under test).
  if (desktopInfo()?.debugBuild) return { available: false, skipped: 'debug-build' };
  try {
    const updaterMod = await import('@tauri-apps/plugin-updater');
    const processMod = await import('@tauri-apps/plugin-process');

    const update = await updaterMod.check();
    if (!update?.available) return { available: false };

    const apply = async (onProgress?: (downloaded: number, total: number | null) => void) => {
      let downloaded = 0;
      let total: number | null = null;
      await update.downloadAndInstall((event) => {
        if (event.event === 'Started') total = event.data.contentLength ?? null;
        else if (event.event === 'Progress') downloaded += event.data.chunkLength;
        else if (total) downloaded = total;
        onProgress?.(downloaded, total);
      });
      await processMod.relaunch();
    };

    const out: DesktopUpdateInfo = {
      available: true,
      apply,
      ...(update.version ? { version: update.version } : {}),
      ...(update.currentVersion ? { currentVersion: update.currentVersion } : {}),
      ...(update.body ? { notes: update.body } : {}),
      ...(update.date ? { pubDate: update.date } : {}),
    };
    return out;
  } catch (err) {
    console.warn('[TAMIAS] Desktop update check failed:', err);
    return { available: false };
  }
}
