/**
 * One-time move of data that used to be shared by every profile into the
 * default Local profile (the profile everyone used until then):
 *
 *  - the recent-files list (one shared localStorage key until now);
 *  - foundation models stored from Hugging Face (one shared OPFS cache with
 *    no per-profile list): every folder found becomes Local's;
 *  - segmentation models cached before profiles had their own lists: those
 *    no profile lists become Local's (lib/state/model-cache-index.ts), so a
 *    profile that loads one later, then is deleted, does not take Local's
 *    copy with it.
 *
 * Every step is safe to run again. Recent files are merged without
 * duplicates and the old key is removed, so there is nothing left to move
 * the next time (it stays while the browser refuses to keep Local's list,
 * so a full storage never loses it). Stored models are added to Local's list without
 * duplicates, and only by the first run that could list the cache (it marks
 * itself done), so a model another profile downloads later is never handed
 * to Local. The same holds for cached segmentation models.
 * Started once from main.tsx, before the first profile is shown.
 */

import { listCachedModelKeys } from '../foundation/cache';
import { addStoredFoundationModels } from '../foundation/profile-state';
import { listCachedModels } from '../fs/opfs';
import { sessionKV, type SyncKV } from '../fs/storage-probe';
import { DEFAULT_PROFILE_ID } from '../workspace/profiles';
import { claimLegacyModels } from './model-cache-index';
import { loadRecentFiles, mergeRecentFiles, parseRecentFiles, RECENT_FILES_KEY, recentFilesKey, saveRecentFiles } from './recent-files';

const FOUNDATION_DONE = 'tamias.migrated.foundationCache.v1';
const MODEL_CACHE_DONE = 'tamias.migrated.modelCache.v1';

/** Move the shared recent files to Local. Returns how many entries were moved. */
export function migrateRecentFiles(kv: SyncKV = sessionKV()): number {
  const raw = kv.getItem(RECENT_FILES_KEY);
  if (raw === null) return 0;
  const own = loadRecentFiles(DEFAULT_PROFILE_ID, kv);
  const merged = mergeRecentFiles(own, parseRecentFiles(raw));
  saveRecentFiles(DEFAULT_PROFILE_ID, merged, kv);
  if (kv.persists(recentFilesKey(DEFAULT_PROFILE_ID))) kv.removeItem(RECENT_FILES_KEY);
  return merged.length - own.length;
}

/**
 * Give the foundation models stored so far to Local. `listCache` returns the
 * stored folders, or null when the cache cannot be read; then nothing is
 * marked done and the next start tries again. Returns how many were added.
 */
export async function migrateFoundationCache(
  listCache: () => Promise<string[] | null> = listCachedModelKeys,
  kv: SyncKV = sessionKV(),
): Promise<number> {
  if (kv.getItem(FOUNDATION_DONE) !== null) return 0;
  const keys = await listCache();
  if (keys === null) return 0;
  const added = addStoredFoundationModels(DEFAULT_PROFILE_ID, keys, kv);
  kv.setItem(FOUNDATION_DONE, '1');
  return added;
}

/**
 * Give the segmentation models cached before per-profile lists to Local.
 * Runs once; an empty or unreadable cache is not marked done, so the next
 * start looks again. Returns how many were added.
 */
export async function migrateModelCache(
  listCache: () => Promise<readonly { hash: string }[]> = listCachedModels,
  kv: SyncKV = sessionKV(),
): Promise<number> {
  if (kv.getItem(MODEL_CACHE_DONE) !== null) return 0;
  const cached = await listCache();
  if (cached.length === 0) return 0;
  const added = claimLegacyModels(
    cached.map((m) => m.hash),
    kv,
  );
  kv.setItem(MODEL_CACHE_DONE, '1');
  return added;
}

/**
 * Run every step. Recent files move before this returns (the first profile
 * shown must see them); the model-cache listings finish later.
 */
export function migrateSharedProfileData(
  opts: {
    kv?: SyncKV;
    listFoundationCache?: () => Promise<string[] | null>;
    listModelCache?: () => Promise<readonly { hash: string }[]>;
  } = {},
): Promise<void> {
  const kv = opts.kv ?? sessionKV();
  try {
    migrateRecentFiles(kv);
  } catch (e) {
    console.warn('[TAMIAS] Could not move the shared recent files to the Local profile:', e);
  }
  const foundation = migrateFoundationCache(opts.listFoundationCache, kv).then(
    () => undefined,
    (e) => console.warn('[TAMIAS] Could not list the stored foundation models:', e),
  );
  const models = migrateModelCache(opts.listModelCache, kv).then(
    () => undefined,
    (e) => console.warn('[TAMIAS] Could not list the cached models:', e),
  );
  return Promise.all([foundation, models]).then(() => undefined);
}
