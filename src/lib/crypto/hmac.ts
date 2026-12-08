/**
 * Salted pseudonyms: HMAC-SHA-256 keyed by a profile's salt (`profileSalt` in
 * workspace/profiles), which never leaves the device. Without the salt a
 * pseudonym cannot be recomputed from a guessed name, record number or UID,
 * unlike a plain hash; with the same salt the same value always gives the same
 * pseudonym, so exports of one profile stay linkable to each other.
 */

/** Shortest salt accepted (the profile salt is 64 hex characters). */
const MIN_SALT_LENGTH = 16;

const keys = new Map<string, Promise<CryptoKey>>();

function hmacKey(salt: string): Promise<CryptoKey> {
  if (typeof salt !== 'string' || salt.length < MIN_SALT_LENGTH) {
    return Promise.reject(new Error(`A pseudonym needs a salt of at least ${MIN_SALT_LENGTH} characters.`));
  }
  let key = keys.get(salt);
  if (!key) {
    key = crypto.subtle.importKey('raw', new TextEncoder().encode(salt), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    keys.set(salt, key);
  }
  return key;
}

/** HMAC-SHA-256 of `message` keyed by the UTF-8 bytes of `salt`, as lower-case hex. */
export async function hmacSha256Hex(salt: string, message: string): Promise<string> {
  const sig = await crypto.subtle.sign('HMAC', await hmacKey(salt), new TextEncoder().encode(message));
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, '0')).join('');
}
