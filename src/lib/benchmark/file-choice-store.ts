/**
 * Where the Leaderboard keeps which results files it counts (result-sets.ts,
 * issue #87): one key per profile in localStorage, inside the profile's own
 * namespace (`profileScope`), so deleting the profile removes it. The value
 * holds set keys only (`import:<id>`, `name:<hash>`), never a file name. Nothing
 * is written until the person chooses files in the dialog or answers an offer.
 */

import { parseFileChoice, type FileChoice } from './result-sets';
import { DEFAULT_PROFILE_ID, profileScope, type KVStore } from '../workspace/profiles';

const BASE_KEY = 'tamias.leaderboard-files.v1';

function defaultStore(): KVStore | null {
  try {
    if (typeof localStorage !== 'undefined') return localStorage;
  } catch {
    /* access can throw in sandboxed contexts */
  }
  return null;
}

function keyOf(profileId: string | null): string {
  return profileScope(profileId ?? DEFAULT_PROFILE_ID).key(BASE_KEY);
}

/** The profile's stored choice, or null (none yet, or storage blocked). */
export function readFileChoice(profileId: string | null, store: KVStore | null = defaultStore()): FileChoice | null {
  try {
    return parseFileChoice(store?.getItem(keyOf(profileId)) ?? null);
  } catch {
    return null;
  }
}

/** Keep the person's choice, or forget it (null: every task back on its default). */
export function writeFileChoice(profileId: string | null, choice: FileChoice | null, store: KVStore | null = defaultStore()): void {
  try {
    if (choice) store?.setItem(keyOf(profileId), JSON.stringify(choice));
    else store?.removeItem(keyOf(profileId));
  } catch {
    /* storage full or blocked: the choice still holds for this session */
  }
}
