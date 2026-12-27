/**
 * Recent-files history, one list per profile.
 *
 * Settings → Files lists the images, masks and models a profile opened, so
 * on a shared workstation each user sees only their own. Only metadata is
 * kept (name, kind, size, time, and the path where the desktop app knows
 * it); file contents are never stored. The list lives in the profile's
 * localStorage namespace, or in memory for the session where the browser
 * refuses (see `sessionKV`). Without a profile (signed out) nothing is kept.
 */

import { sessionKV, type SyncKV } from '../fs/storage-probe';
import { profileScope } from '../workspace/profiles';

/** One entry in the recent-files history. */
export interface RecentFile {
  /** Stable id (timestamp + name). */
  id: string;
  /** What this file is; drives the Settings panel grouping. */
  kind: 'image' | 'mask' | 'model' | 'sam-model';
  /** Display name, typically the file name. */
  name: string;
  /** Absolute path in the desktop app; the file name in the browser, which does not expose paths. */
  path: string;
  /** Size in bytes (informational). */
  bytes: number;
  /** ISO timestamp when the file was loaded. */
  loadedAt: string;
  /** The workspace it was opened in. Older entries lack it: see `recentWorkspace`. */
  workspace?: 'radiology' | 'pathology';
  /** A model's SHA-256, which finds it in browser storage (lib/fs/opfs.ts) to load it again. */
  hash?: string;
}

/**
 * Where a recent file was opened. Entries saved before `workspace` existed
 * tell pathology apart by their id: slides and slide models were saved as
 * `<time>-slide-…` and `<time>-pathmodel-…` (components/pathology/PathologyShell.tsx).
 */
export function recentWorkspace(f: Pick<RecentFile, 'id' | 'workspace'>): 'radiology' | 'pathology' {
  if (f.workspace === 'radiology' || f.workspace === 'pathology') return f.workspace;
  return /^\d+-(?:slide|pathmodel)-/.test(f.id) ? 'pathology' : 'radiology';
}

/**
 * How a slide of one's own is listed (#262): its format and size, e.g.
 * "SVS slide (2,560 × 1,024 px)". Its file name (often an accession number)
 * is not kept.
 */
export function neutralSlideLabel(format: string, width: number, height: number): string {
  return `${format} slide (${width.toLocaleString('en')} × ${height.toLocaleString('en')} px)`;
}

/** A pathology entry listed by `neutralSlideLabel`, not by a file name. */
export function isNeutralSlideEntry(f: Pick<RecentFile, 'id' | 'kind' | 'name' | 'workspace'>): boolean {
  return f.kind === 'image' && recentWorkspace(f) === 'pathology' && /^\S[^()]* slide \([\d,]+ × [\d,]+ px\)$/.test(f.name);
}

/** Base key, namespaced per profile. The same name without a profile was the old shared list. */
export const RECENT_FILES_KEY = 'tamias.recentFiles.v1';
const MAX_RECENT = 50;

/** Entries that look right; anything else is dropped so a corrupt entry cannot break the panel. */
export function parseRecentFiles(raw: string | null): RecentFile[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return (parsed as Partial<RecentFile>[]).filter(
      (x): x is RecentFile =>
        typeof x?.id === 'string' && typeof x?.kind === 'string' && typeof x?.name === 'string' && typeof x?.bytes === 'number',
    );
  } catch {
    return [];
  }
}

const sameFile = (a: RecentFile, b: RecentFile) => a.kind === b.kind && a.name === b.name && a.bytes === b.bytes;

/** Put a file on top; the same file opened again moves up instead of appearing twice. */
export function withRecentFile(list: readonly RecentFile[], f: RecentFile): RecentFile[] {
  return [f, ...list.filter((x) => !sameFile(x, f))].slice(0, MAX_RECENT);
}

/** Two lists as one, newest first, without duplicates. */
export function mergeRecentFiles(a: readonly RecentFile[], b: readonly RecentFile[]): RecentFile[] {
  const all = [...a, ...b].sort((x, y) => (x.loadedAt < y.loadedAt ? 1 : x.loadedAt > y.loadedAt ? -1 : 0));
  const out: RecentFile[] = [];
  for (const f of all) if (!out.some((x) => x.id === f.id || sameFile(x, f))) out.push(f);
  return out.slice(0, MAX_RECENT);
}

/** Where a profile's list is kept. */
export const recentFilesKey = (profileId: string) => profileScope(profileId).key(RECENT_FILES_KEY);

export function loadRecentFiles(profileId: string | null, kv: SyncKV = sessionKV()): RecentFile[] {
  return profileId ? parseRecentFiles(kv.getItem(recentFilesKey(profileId))) : [];
}

export function saveRecentFiles(profileId: string | null, list: readonly RecentFile[], kv: SyncKV = sessionKV()): void {
  if (!profileId) return;
  if (list.length === 0) kv.removeItem(recentFilesKey(profileId));
  else kv.setItem(recentFilesKey(profileId), JSON.stringify(list));
}
