/**
 * Review › Radiology › Open: where the user chose a study from last (Local,
 * Examples or the public archive), so a second visit starts there. Kept in
 * the profile's own localStorage namespace (`profileScope`), so profiles do
 * not share it and deleting a profile removes it. Storage is injectable
 * (tests/open-source.test.ts).
 */
import { DEFAULT_PROFILE_ID, profileScope, type KVStore } from '../workspace/profiles';

export const OPEN_SOURCES = ['local', 'examples', 'idc'] as const;
export type OpenSource = (typeof OPEN_SOURCES)[number];

const BASE_KEY = 'tamias.radiology.openSource.v1';

export const openSourceKey = (profileId: string | null) => profileScope(profileId ?? DEFAULT_PROFILE_ID).key(BASE_KEY);

function defaultStore(): KVStore | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null; // reading the property throws where storage is blocked
  }
}

/** The source used last, or Local when nothing (or nothing valid) is kept. */
export function readOpenSource(profileId: string | null, store: KVStore | null = defaultStore()): OpenSource {
  try {
    const v = store?.getItem(openSourceKey(profileId));
    return (OPEN_SOURCES as readonly string[]).includes(v ?? '') ? (v as OpenSource) : 'local';
  } catch {
    return 'local';
  }
}

export function writeOpenSource(profileId: string | null, source: OpenSource, store: KVStore | null = defaultStore()): void {
  try {
    store?.setItem(openSourceKey(profileId), source);
  } catch {
    /* storage full or blocked: the choice still holds for this session */
  }
}
