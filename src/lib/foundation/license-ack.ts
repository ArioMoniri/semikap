/**
 * Licence gate for loading foundation models.
 *
 * A model whose licence is non-commercial (for example the V-JEPA 2 ONNX mirror, CC
 * BY-NC 4.0) can only be loaded after the user states that they will use it for
 * non-commercial research. The gate covers every load path: download from Hugging Face,
 * local files and the copy stored in this browser. The acknowledgement is kept per
 * profile (in that profile's localStorage namespace, see `profileScope`, so deleting the
 * profile removes it; in memory for the session where localStorage refuses) and per
 * model and revision, so a new revision of the weights asks again.
 */

import { sessionKV } from '../fs/storage-probe';
import { profileScope, type KVStore } from '../workspace/profiles';
import type { FoundationManifest, LicenseInfo } from './manifest';

/** The ways the loader can get a model's files. */
export type LoadPath = 'hub' | 'files' | 'cache';

export interface LicenseGate {
  /** The licence is non-commercial, so loading needs an acknowledgement. */
  needsAck: boolean;
  /** This model and revision were acknowledged in the profile. */
  acknowledged: boolean;
  /** Whether each load path may be used. */
  allowed: Record<LoadPath, boolean>;
}

const ACK_KEY = 'tamias.foundation.license-ack.v1';

/** Model and revision an acknowledgement applies to: "<hf repo>@<revision>", else "<name>@<version>". */
export function licenseAckKey(m: FoundationManifest): string {
  return m.source ? `${m.source.hfRepo}@${m.source.revision ?? m.version}` : `${m.name}@${m.version}`;
}

/** The statement the user ticks before loading a non-commercial model. */
export function licenseAckLabel(license: LicenseInfo): string {
  return `I will use this model only for non-commercial research (licence: ${license.spdx ?? license.name})`;
}

/**
 * Which load paths are open for a model, given the acknowledgements stored for the
 * profile. A non-commercial model is closed on every path until acknowledged; a gated
 * model can be downloaded here only with the user's Hugging Face access token (its terms
 * are accepted on the hub with that account; ./hf-token.ts), else its files are loaded
 * from disk.
 */
export function licenseGate(m: FoundationManifest, acknowledged: readonly string[], opts: { hasToken?: boolean } = {}): LicenseGate {
  const needsAck = m.license.nonCommercial;
  const acked = acknowledged.includes(licenseAckKey(m));
  const ok = !needsAck || acked;
  return {
    needsAck,
    acknowledged: acked,
    allowed: { hub: ok && (!m.license.gated || !!opts.hasToken), files: ok, cache: ok },
  };
}

/** The model/revision keys acknowledged in a profile. */
export function listLicenseAcks(profileId: string, store: KVStore | null = sessionKV()): string[] {
  if (!store) return [];
  try {
    const parsed: unknown = JSON.parse(store.getItem(profileScope(profileId).key(ACK_KEY)) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/**
 * Record (or, with `acknowledged` false, withdraw) the profile's acknowledgement of this
 * model's licence. Returns the profile's acknowledgements afterwards.
 */
export function setLicenseAck(
  profileId: string,
  m: FoundationManifest,
  acknowledged: boolean,
  store: KVStore | null = sessionKV(),
): string[] {
  return setLicenseAckKey(profileId, licenseAckKey(m), acknowledged, store);
}

/** setLicenseAck by key, for a model known before its manifest exists (the pathology catalogue). */
export function setLicenseAckKey(
  profileId: string,
  key: string,
  acknowledged: boolean,
  store: KVStore | null = sessionKV(),
): string[] {
  const acks = listLicenseAcks(profileId, store);
  if (acks.includes(key) === acknowledged) return acks;
  const next = acknowledged ? [...acks, key] : acks.filter((k) => k !== key);
  try {
    store?.setItem(profileScope(profileId).key(ACK_KEY), JSON.stringify(next));
  } catch {
    /* quota or sandbox: the caller keeps the answer for this session */
  }
  return next;
}
