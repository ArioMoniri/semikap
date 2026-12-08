/**
 * Deterministic DICOM UIDs for series TAMIAS converts from NIfTI / NRRD.
 *
 * Each UID is a UUID-derived OID (`2.25.<128-bit integer>`, ITU-T X.667)
 * whose 128 bits come from SHA-256 of the source file and the UID's position,
 * with the UUID version (8, custom) and variant bits set. The same file
 * always converts to the same Study / Series / SOP Instance UIDs, so a
 * DICOM-SEG written against the viewer series references a series that can
 * be regenerated from the file (and exported next to it).
 */

async function sha256(bytes: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>));
}

/** `2.25.` and the UUID in `bytes` (16 of them) with its version and the RFC 9562 variant set. */
function oidOf(bytes: Uint8Array, version: 4 | 8): string {
  const b = bytes.slice(0, 16);
  b[6] = (b[6]! & 0x0f) | (version << 4);
  b[8] = (b[8]! & 0x3f) | 0x80; // RFC 9562 variant
  let n = 0n;
  for (const x of b) n = (n << 8n) | BigInt(x);
  return `2.25.${n.toString()}`;
}

const uuidOid = (hash: Uint8Array): string => oidOf(hash, 8);

/**
 * A new random UID: `2.25.` and the decimal value of a random (version 4)
 * UUID (ITU-T X.667, PS3.5 B.2). At most 39 digits after the root, so at
 * most 44 characters, no leading zeros, and always below 2^128 — unlike
 * dcmjs's `DicomMetaDictionary.uid()`, which writes 39 random digits and is
 * above 2^128 about three times in four.
 */
export function randomUid(): string {
  return oidOf(crypto.getRandomValues(new Uint8Array(16)), 4);
}

/**
 * `count` UIDs derived from `content` (and `salt`, e.g. the modality the file
 * was converted as), in a fixed order.
 */
export async function contentUids(content: Uint8Array, count: number, salt = ''): Promise<string[]> {
  const seed = Array.from(await sha256(content), (x) => x.toString(16).padStart(2, '0')).join('') + salt;
  const enc = new TextEncoder();
  const out: string[] = [];
  for (let i = 0; i < count; i++) out.push(uuidOid(await sha256(enc.encode(`tamias-dicom-uid:${seed}:${i}`))));
  return out;
}
