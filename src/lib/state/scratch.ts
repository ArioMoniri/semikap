/**
 * Scratch copies: small JSON values written synchronously to `sessionKV()`
 * (localStorage), for state whose real store (IndexedDB) is asynchronous. A
 * reload or a closed tab can tear the page down before an asynchronous write
 * starts; a scratch copy survives that and is read back on the next load.
 *
 * Keys end with the profile's suffix (`profileScope`), so deleting a profile
 * removes its scratch copies with its other keys. Never throws: a storage
 * that refuses is ignored, and the real store's write still runs.
 */
import { sessionKV, type SyncKV } from '../fs/storage-probe';
import { profileScope } from '../workspace/profiles';

const keyOf = (profileId: string, name: string) => profileScope(profileId).key(name);

/** The parsed value kept under `name` for the profile, or null. */
export function readScratch(profileId: string, name: string, kv: SyncKV = sessionKV()): unknown {
  try {
    const raw = kv.getItem(keyOf(profileId, name));
    return raw ? (JSON.parse(raw) as unknown) : null;
  } catch {
    return null;
  }
}

export function writeScratch(profileId: string, name: string, value: unknown, kv: SyncKV = sessionKV()): void {
  try {
    kv.setItem(keyOf(profileId, name), JSON.stringify(value));
  } catch {
    // Ignored: the real store is the one that counts.
  }
}

export function removeScratch(profileId: string, name: string, kv: SyncKV = sessionKV()): void {
  try {
    kv.removeItem(keyOf(profileId, name));
  } catch {
    // Ignored, as above.
  }
}
