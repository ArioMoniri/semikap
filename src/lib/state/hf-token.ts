/**
 * The Hugging Face access token of each profile, kept in the profile's own
 * localStorage namespace (`profileScope`): another profile on the same
 * browser sees "Not set", and deleting a profile removes its token (the
 * suffix sweep in `deleteProfileAndData`). Only SAM weight downloads from
 * huggingface.co and Settings' "Test" read it (src/lib/sam/loader.ts).
 *
 * The profile switch (`startProfileSwitchReset`) calls `showProfile` for the
 * active profile at start and on every change.
 */
import { create } from 'zustand';
import { sessionKV, type SyncKV } from '../fs/storage-probe';
import { profileScope } from '../workspace/profiles';

const BASE_KEY = 'tamias.hfToken.v1';

/** The storage key of a profile's token. */
export const hfTokenKey = (profileId: string) => profileScope(profileId).key(BASE_KEY);

/** A profile's token; '' when none is set. */
export function loadHfToken(profileId: string | null, kv: SyncKV = sessionKV()): string {
  if (!profileId) return '';
  try {
    return kv.getItem(hfTokenKey(profileId))?.trim() ?? '';
  } catch {
    return '';
  }
}

/** Set a profile's token, or remove it with ''. */
export function saveHfToken(
  profileId: string | null,
  token: string,
  kv: SyncKV = sessionKV()
): void {
  if (!profileId) return;
  const value = token.trim();
  if (value) kv.setItem(hfTokenKey(profileId), value);
  else kv.removeItem(hfTokenKey(profileId));
}

interface HfTokenState {
  /** The profile whose token is held. */
  profileId: string | null;
  token: string;
  setToken(token: string): void;
  showProfile(profileId: string | null): void;
}

export const useHfTokenStore = create<HfTokenState>((set, get) => ({
  profileId: null,
  token: '',
  setToken(token) {
    saveHfToken(get().profileId, token);
    set({ token: token.trim() });
  },
  showProfile(profileId) {
    set({ profileId, token: loadHfToken(profileId) });
  },
}));
