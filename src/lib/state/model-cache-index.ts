/**
 * Which cached models each profile may see.
 *
 * Model bytes live once in the browser's private file system, keyed by their
 * SHA-256 (src/lib/fs/opfs.ts), whoever loaded them. The Model picker's
 * "Cached models" list must still be per profile: on a shared workstation a
 * second user must not see which models the first one used. Each profile
 * keeps the hashes it loaded in its own localStorage namespace.
 *
 * Models cached before this list existed belong to nobody; they are shown in
 * the default Local profile only (the profile everyone used until then),
 * unless another profile has them in its registry. `claimLegacyModels` (run
 * once at start, lib/state/profile-migration.ts) writes them into Local's
 * list, so Local keeps them when another profile loads the same model, and
 * deleting that profile does not remove bytes Local still uses.
 */

import { listRegistry } from '../registry/registry';
import { DEFAULT_PROFILE_ID, listProfiles, profileScope, type KVStore } from '../workspace/profiles';

const BASE_KEY = 'tamias.cachedModels.v1';

function defaultStore(): KVStore | null {
  try {
    if (typeof localStorage !== 'undefined') return localStorage;
  } catch {
    /* sandboxed */
  }
  return null;
}

/** Hashes of the cached models a profile loaded (newest first). */
export function profileModelHashes(profileId: string, store: KVStore | null = defaultStore()): string[] {
  if (!store) return [];
  try {
    const parsed = JSON.parse(store.getItem(profileScope(profileId).key(BASE_KEY)) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((h): h is string => typeof h === 'string') : [];
  } catch {
    return [];
  }
}

function write(profileId: string, hashes: string[], store: KVStore | null): void {
  try {
    store?.setItem(profileScope(profileId).key(BASE_KEY), JSON.stringify(hashes));
  } catch {
    /* quota / privacy mode */
  }
}

/** Record that a profile loaded (and cached) a model. */
export function addProfileModel(profileId: string, hash: string, store: KVStore | null = defaultStore()): void {
  write(profileId, [hash, ...profileModelHashes(profileId, store).filter((h) => h !== hash)], store);
}

/** Hashes other profiles hold, in their cached-model lists or their registries. */
function heldByOthers(profileId: string, store: KVStore | null): Set<string> {
  const out = new Set<string>();
  for (const p of listProfiles(store)) {
    if (p.id === profileId) continue;
    for (const h of profileModelHashes(p.id, store)) out.add(h);
    for (const e of listRegistry(p.id, store)) out.add(e.hash);
  }
  return out;
}

/**
 * Take a model off a profile's list. `usedElsewhere` says whether another
 * profile still needs the shared bytes (only then must they stay cached).
 */
export function removeProfileModel(
  profileId: string,
  hash: string,
  store: KVStore | null = defaultStore()
): { usedElsewhere: boolean } {
  write(
    profileId,
    profileModelHashes(profileId, store).filter((h) => h !== hash),
    store
  );
  return { usedElsewhere: heldByOthers(profileId, store).has(hash) };
}

/**
 * Give Local the cached models no profile lists (those cached before profiles
 * had their own lists): they join Local's list, so they count as held by
 * Local from then on. Returns how many were added.
 */
export function claimLegacyModels(cachedHashes: readonly string[], store: KVStore | null = defaultStore()): number {
  const others = heldByOthers(DEFAULT_PROFILE_ID, store);
  const own = profileModelHashes(DEFAULT_PROFILE_ID, store);
  const added = [...new Set(cachedHashes)].filter((h) => !others.has(h) && !own.includes(h));
  if (added.length > 0) write(DEFAULT_PROFILE_ID, [...own, ...added], store);
  return added.length;
}

/**
 * The cached models only this profile uses: their bytes go when it is
 * deleted. `cached` is every model in the device cache; for the Local profile
 * it adds the models cached before profiles had their own lists. Those count
 * as held by Local for every other profile once `claimLegacyModels` has run.
 */
export function modelsOnlyHeldBy(
  profileId: string,
  cached: readonly { hash: string }[],
  store: KVStore | null = defaultStore()
): string[] {
  const others = heldByOthers(profileId, store);
  const own = new Set([...profileModelHashes(profileId, store), ...listRegistry(profileId, store).map((e) => e.hash)]);
  for (const m of visibleCachedModels(cached, profileId, store)) own.add(m.hash);
  return [...own].filter((h) => !others.has(h));
}

/** The cached models a profile may see, in the order given. */
export function visibleCachedModels<T extends { hash: string }>(
  all: readonly T[],
  profileId: string,
  store: KVStore | null = defaultStore()
): T[] {
  const own = new Set(profileModelHashes(profileId, store));
  if (profileId !== DEFAULT_PROFILE_ID) return all.filter((m) => own.has(m.hash));
  const others = heldByOthers(profileId, store);
  return all.filter((m) => own.has(m.hash) || !others.has(m.hash));
}
