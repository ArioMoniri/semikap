/**
 * The key a case is kept under when readers are compared and when a model is
 * scored, so the two can be matched without keeping a file name.
 *
 * The identity is, in order of preference: the SeriesInstanceUID of a DICOM
 * series (from IDC or a local DICOM folder); the SHA-256 of the image file
 * (NIfTI, NRRD and the like, whose series UID is made up on every open); the
 * series UID the viewer gave it (stable for the session); the name as a last
 * resort. Two series with the same description but different UIDs get
 * different keys. Only the HMAC-SHA-256 pseudonym of the identity under the
 * profile's salt (`pseudonym(salt, 'case', …)` from export-privacy) is kept.
 */
import type { SourceFormat } from '../../types';
import { pseudonym } from '../benchmark/export-privacy';

export interface CaseIdentityInput {
  origin?: 'local' | 'idc';
  sourceFormat?: SourceFormat;
  seriesInstanceUID?: string;
  /** SHA-256 of the image file's bytes, when the case came from a file. */
  imageSha256?: string;
  name?: string;
}

/** The stable identity of a case before pseudonymisation; null when there is nothing to key it on. */
export function caseIdentity(v: CaseIdentityInput): string | null {
  const uid = v.seriesInstanceUID?.trim();
  if (uid && (v.origin === 'idc' || v.sourceFormat === 'dicom')) return `series:${uid}`;
  if (v.imageSha256 && /^[0-9a-f]{64}$/.test(v.imageSha256)) return `sha256:${v.imageSha256}`;
  if (uid) return `series:${uid}`;
  const name = v.name?.trim();
  return name ? `name:${name}` : null;
}

/** The pseudonymous key of an identity under a profile's salt. */
export function caseKeyOf(salt: string, identity: string): Promise<string> {
  return pseudonym(salt, 'case', identity);
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>);
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, '0')).join('');
}

const fileHashes = new WeakMap<Uint8Array, Promise<string>>();

/** The case key of a study open in the viewer; null when none is open. */
export async function volumeCaseKey(
  salt: string,
  volume: { name: string; origin: 'local' | 'idc'; sourceFormat: SourceFormat; seriesInstanceUID: string; source: { bytes: Uint8Array } | null } | null
): Promise<string | null> {
  if (!volume) return null;
  let imageSha256: string | undefined;
  if (volume.sourceFormat !== 'dicom' && volume.source) {
    const bytes = volume.source.bytes;
    let h = fileHashes.get(bytes);
    if (!h) fileHashes.set(bytes, (h = sha256Hex(bytes)));
    imageSha256 = await h;
  }
  const identity = caseIdentity({
    origin: volume.origin,
    sourceFormat: volume.sourceFormat,
    seriesInstanceUID: volume.seriesInstanceUID,
    ...(imageSha256 ? { imageSha256 } : {}),
    name: volume.name,
  });
  return identity ? caseKeyOf(salt, identity) : null;
}
