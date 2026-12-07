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

function uuidOid(hash: Uint8Array): string {
  const b = hash.slice(0, 16);
  b[6] = (b[6]! & 0x0f) | 0x80; // version 8
  b[8] = (b[8]! & 0x3f) | 0x80; // RFC 9562 variant
  let n = 0n;
  for (const x of b) n = (n << 8n) | BigInt(x);
  return `2.25.${n.toString()}`;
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
