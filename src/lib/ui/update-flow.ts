/**
 * The update banner and the update page: which version the banner offers,
 * "Later" for one version only (kept across restarts), and what the download
 * says while it runs or after it failed. Pure, so it is unit-tested
 * (tests/update-flow.test.ts); the banner is src/components/UpdateBanner.tsx.
 */

/** localStorage: the version "Later" was chosen for. A newer version brings the banner back. */
export const LATER_KEY = 'tamias-update-later';

interface KeyStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function defaultStore(): KeyStore | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

const SEMVER = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

/** Semver order: numbers as numbers, a pre-release before its release, build metadata ignored. */
export function compareVersions(a: string, b: string): number {
  const pa = SEMVER.exec(a.trim());
  const pb = SEMVER.exec(b.trim());
  if (!pa || !pb) return a.localeCompare(b);
  for (let i = 1; i <= 3; i++) {
    const d = Number(pa[i]) - Number(pb[i]);
    if (d) return d;
  }
  const ra = pa[4];
  const rb = pb[4];
  if (!ra || !rb) return ra ? -1 : rb ? 1 : 0;
  const xa = ra.split('.');
  const xb = rb.split('.');
  for (let i = 0; i < Math.max(xa.length, xb.length); i++) {
    const ia = xa[i];
    const ib = xb[i];
    if (ia === undefined) return -1;
    if (ib === undefined) return 1;
    const na = /^\d+$/.test(ia);
    const nb = /^\d+$/.test(ib);
    if (na && nb) {
      const d = Number(ia) - Number(ib);
      if (d) return d;
    } else if (na !== nb) return na ? -1 : 1;
    else if (ia !== ib) return ia < ib ? -1 : 1;
  }
  return 0;
}

/** Whether the banner offers `version`, given the version "Later" was chosen for. */
export function showBanner(version: string | undefined, later: string | null): boolean {
  if (!version) return false;
  return later === null || compareVersions(version, later) > 0;
}

export function readLater(store: KeyStore | null = defaultStore()): string | null {
  try {
    const v = store?.getItem(LATER_KEY) ?? null;
    return v && SEMVER.test(v) ? v : null;
  } catch {
    return null;
  }
}

export function storeLater(version: string, store: KeyStore | null = defaultStore()): void {
  try {
    store?.setItem(LATER_KEY, version);
  } catch {
    /* nothing kept: the banner comes back after a restart */
  }
}

/** Bytes downloaded so far, and the size once the server has said it. */
export interface DownloadProgress {
  downloaded: number;
  total: number | null;
}

export function progressPercent({ downloaded, total }: DownloadProgress): number | null {
  if (!total) return null;
  return Math.min(100, Math.floor((downloaded / total) * 100));
}

const mb = (bytes: number) => (bytes / 1_000_000).toFixed(1);

export function progressText(p: DownloadProgress): string {
  if (!p.total && !p.downloaded) return 'Starting the download…';
  if (!p.total) return `${mb(p.downloaded)} MB downloaded`;
  return `${mb(p.downloaded)} of ${mb(p.total)} MB`;
}

/** What the page says when the download or the install failed. The raw error goes to the console only. */
export function installErrorText(err: unknown): string {
  const text = (err instanceof Error ? err.message : String(err)).toLowerCase();
  if (/signature|minisign|pubkey/.test(text)) {
    return 'The downloaded update did not match its signature, so it was not installed. Try again later.';
  }
  if (/request|network|connect|timed? ?out|dns|offline|unreachable|http/.test(text)) {
    return 'The update could not be downloaded. Check the connection and try again.';
  }
  return 'The update could not be installed. Try again.';
}
