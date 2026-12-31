/**
 * The user's Hugging Face access token, for gated or private repositories
 * (issue #372).
 *
 * - The user types it; nothing reads it from anywhere else.
 * - It is never logged, never put in an error message or a stored record, and
 *   never written to localStorage, IndexedDB or a file.
 * - In a browser it is kept in memory for this session only, per profile.
 * - In the desktop app the user may keep it in the system keychain, one entry
 *   per profile (src-tauri/src/secrets.rs); when no keychain answers, the app
 *   keeps it for the session and says so.
 * - It is sent only as an `Authorization: Bearer` header to https://huggingface.co.
 *   A redirect to a storage host carries a signed URL and no header (the
 *   browser drops `Authorization` on a cross-origin redirect).
 */

import { isTauri } from '../desktop/updater';

export type TokenPlace = 'keychain' | 'session';

type Invoke = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;

export interface TokenStoreOptions {
  /** Tauri's invoke; default: @tauri-apps/api/core in the desktop app, none in a browser. */
  invoke?: Invoke | null;
}

const session = new Map<string, string>();
const PROFILE_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** Printable ASCII without spaces, 8 to 256 characters (src-tauri/src/secrets.rs `plausible_token`). */
export function plausibleToken(token: string): boolean {
  return token.length >= 8 && token.length <= 256 && /^[\x21-\x7e]+$/.test(token);
}

async function defaultInvoke(): Promise<Invoke | null> {
  if (!isTauri()) return null;
  const m = await import('@tauri-apps/api/core');
  return m.invoke as unknown as Invoke;
}

async function invokerOf(opts: TokenStoreOptions): Promise<Invoke | null> {
  return opts.invoke === undefined ? defaultInvoke() : opts.invoke;
}

function checkProfile(profileId: string): void {
  if (!PROFILE_RE.test(profileId)) throw new Error('Not a profile id.');
}

/** The token of this profile and where it is kept, or null. The keychain is read once per session. */
export async function loadToken(
  profileId: string,
  opts: TokenStoreOptions = {}
): Promise<{ token: string; place: TokenPlace } | null> {
  checkProfile(profileId);
  const held = session.get(profileId);
  const invoke = await invokerOf(opts);
  if (invoke) {
    try {
      const stored = (await invoke('hf_token_get', { profile: profileId })) as string | null;
      if (typeof stored === 'string' && stored) {
        session.set(profileId, stored);
        return { token: stored, place: 'keychain' };
      }
    } catch {
      /* no keychain: the session copy, if any */
    }
  }
  return held ? { token: held, place: 'session' } : null;
}

/**
 * Keep a token for this profile. With `keychain` (desktop only) it is also
 * written to the system keychain; the answer says where it ended up.
 */
export async function saveToken(
  profileId: string,
  token: string,
  opts: TokenStoreOptions & { keychain?: boolean } = {}
): Promise<TokenPlace> {
  checkProfile(profileId);
  const t = token.trim();
  if (!plausibleToken(t)) throw new Error('That does not look like an access token.');
  session.set(profileId, t);
  if (!opts.keychain) return 'session';
  const invoke = await invokerOf(opts);
  if (!invoke) return 'session';
  try {
    await invoke('hf_token_set', { profile: profileId, token: t });
    return 'keychain';
  } catch {
    return 'session';
  }
}

/** Forget the token of this profile, in memory and in the keychain. */
export async function forgetToken(profileId: string, opts: TokenStoreOptions = {}): Promise<void> {
  checkProfile(profileId);
  session.delete(profileId);
  const invoke = await invokerOf(opts);
  if (invoke) await invoke('hf_token_delete', { profile: profileId }).catch(() => undefined);
}

/** The token held in memory for this profile (after loadToken / saveToken), or null. */
export function heldToken(profileId: string): string | null {
  return session.get(profileId) ?? null;
}

/** Headers for a request: the token only when the URL is https://huggingface.co itself. */
export function hubAuthHeaders(url: string, token: string | null | undefined): Record<string, string> {
  if (!token) return {};
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' || u.host !== 'huggingface.co') return {};
  } catch {
    return {};
  }
  return { Authorization: `Bearer ${token}` };
}

/** A message with every copy of the token replaced, for anything shown or kept. */
export function withoutToken(message: string, token: string | null | undefined): string {
  return token ? message.split(token).join('[token]') : message;
}

/** Test hook: forget every session token. */
export function clearSessionTokens(): void {
  session.clear();
}
