// A loaded pathology model: ONNX bytes plus the validated manifest.

import { sha256Hex } from '../fs/opfs';
import { asBytes, type PathologyManifest } from '../../types';
import { parsePathologyManifest } from './manifest';

export interface PathologyModelRecord {
  fileName: string;
  bytes: Uint8Array;
  /** SHA-256 of the ONNX bytes, recorded in exports and the audit log. */
  hash: string;
  manifest: PathologyManifest;
}

/** Parse the manifest, check the optional sha256 and build the record. */
export async function buildModelRecord(
  fileName: string,
  bytes: Uint8Array,
  manifestBytes: Uint8Array
): Promise<PathologyModelRecord> {
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder().decode(manifestBytes));
  } catch {
    throw new Error('The manifest is not valid JSON.');
  }
  const manifest = parsePathologyManifest(json);
  const hash = await sha256Hex(asBytes(bytes));
  if (manifest.sha256 && manifest.sha256.toLowerCase() !== hash.toLowerCase()) {
    throw new Error(
      `The model file does not match the manifest's sha256 (expected ${manifest.sha256.slice(0, 12)}…, got ${hash.slice(0, 12)}…).`
    );
  }
  return { fileName, bytes, hash, manifest };
}
