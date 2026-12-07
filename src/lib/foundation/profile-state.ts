/**
 * Foundation-model state that belongs to one profile.
 *
 *  - Settings: the model picked under Run, the device to load on, and the
 *    benchmark mode, models, k and folds. Kept in the profile's localStorage
 *    namespace (memory for the session where the browser refuses).
 *  - Stored copies: which models in the shared Hugging Face download cache
 *    (OPFS `tamias-foundation`, see ./cache.ts) the profile downloaded. The
 *    bytes are stored once; like the segmentation model cache
 *    (lib/state/model-cache-index.ts), the list of what a profile may use is
 *    per profile, so a second user cannot see what the first one fetched.
 *  - Embeddings: the last embeddings computed under Run. They are derived from
 *    the user's images, so they stay in memory only (lib/foundation/store.ts).
 *
 * Loaded weights live in the worker and are unloaded when the profile changes
 * (lib/state/profile-switch.ts).
 */

import { sessionKV, type SyncKV } from '../fs/storage-probe';
import { listProfiles, profileScope } from '../workspace/profiles';
import type { Device } from './engines/device';

export type BenchmarkMode = 'encoder' | 'vqa' | 'world-model' | 'hallucination';

export interface FoundationSettings {
  /** Identity (SHA-256 or fingerprint) of the model picked under Run; the first loaded model when null. */
  runModel: string | null;
  /** Device asked for when loading a model. */
  device: Device;
  benchmark: {
    mode: BenchmarkMode;
    /** Identities of the models ticked for the benchmark. */
    models: string[];
    /** Neighbours for kNN. */
    k: number;
    /** Cross-validation folds for the linear probe. */
    folds: number;
  };
}

/** Embeddings of a set of images, as shown under Run. */
export interface CachedEmbedding {
  /** Label of the model that produced them. */
  model: string;
  ids: string[];
  names: string[];
  n: number;
  d: number;
  /** n × d, row major. */
  data: Float32Array;
  msPerImage: number;
  pooling?: string;
}

const SETTINGS_KEY = 'tamias.foundation.settings.v1';
const STORED_KEY = 'tamias.foundation.stored.v1';

export function defaultFoundationSettings(): FoundationSettings {
  return { runModel: null, device: 'auto', benchmark: { mode: 'encoder', models: [], k: 5, folds: 5 } };
}

const DEVICES: readonly Device[] = ['auto', 'webgpu', 'wasm'];
const MODES: readonly BenchmarkMode[] = ['encoder', 'vqa', 'world-model', 'hallucination'];
const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');
const count = (v: unknown, min: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= 1000;

/** Stored settings, field by field; anything unexpected reads as the default. */
function parseSettings(raw: string | null): FoundationSettings {
  const d = defaultFoundationSettings();
  if (!raw) return d;
  let v: Partial<Record<keyof FoundationSettings, unknown>>;
  try {
    v = JSON.parse(raw);
    if (!v || typeof v !== 'object') return d;
  } catch {
    return d;
  }
  const b = (v.benchmark && typeof v.benchmark === 'object' ? v.benchmark : {}) as Record<string, unknown>;
  return {
    runModel: typeof v.runModel === 'string' ? v.runModel : null,
    device: DEVICES.includes(v.device as Device) ? (v.device as Device) : d.device,
    benchmark: {
      mode: MODES.includes(b.mode as BenchmarkMode) ? (b.mode as BenchmarkMode) : d.benchmark.mode,
      models: strings(b.models) ? b.models : [],
      k: count(b.k, 1) ? b.k : d.benchmark.k,
      folds: count(b.folds, 2) ? b.folds : d.benchmark.folds,
    },
  };
}

/** A profile's settings; the defaults without a profile. */
export function loadFoundationSettings(profileId: string | null, kv: SyncKV = sessionKV()): FoundationSettings {
  return profileId ? parseSettings(kv.getItem(profileScope(profileId).key(SETTINGS_KEY))) : defaultFoundationSettings();
}

export function saveFoundationSettings(profileId: string, settings: FoundationSettings, kv: SyncKV = sessionKV()): void {
  kv.setItem(profileScope(profileId).key(SETTINGS_KEY), JSON.stringify(settings));
}

// --- Stored copies --------------------------------------------------------------

/** Cache keys (./cache.ts `cacheKey`) of the stored models the profile may use, newest first. */
export function storedFoundationModels(profileId: string, kv: SyncKV = sessionKV()): string[] {
  try {
    const v = JSON.parse(kv.getItem(profileScope(profileId).key(STORED_KEY)) ?? '[]') as unknown;
    return strings(v) ? v : [];
  } catch {
    return [];
  }
}

function writeStored(profileId: string, keys: readonly string[], kv: SyncKV): void {
  const key = profileScope(profileId).key(STORED_KEY);
  if (keys.length === 0) kv.removeItem(key);
  else kv.setItem(key, JSON.stringify(keys));
}

/** Record that the profile stored (downloaded) a model. */
export function addStoredFoundationModel(profileId: string, cacheKey: string, kv: SyncKV = sessionKV()): void {
  writeStored(profileId, [cacheKey, ...storedFoundationModels(profileId, kv).filter((k) => k !== cacheKey)], kv);
}

/** Add several keys at once (keeps the order of those already listed). Returns how many were new. */
export function addStoredFoundationModels(profileId: string, cacheKeys: readonly string[], kv: SyncKV = sessionKV()): number {
  const own = storedFoundationModels(profileId, kv);
  const added = [...new Set(cacheKeys)].filter((k) => !own.includes(k));
  if (added.length > 0) writeStored(profileId, [...own, ...added], kv);
  return added.length;
}

function heldByOthers(profileId: string, kv: SyncKV): Set<string> {
  const out = new Set<string>();
  for (const p of listProfiles(kv)) if (p.id !== profileId) for (const k of storedFoundationModels(p.id, kv)) out.add(k);
  return out;
}

/**
 * Take a stored model off a profile's list. `usedElsewhere` says whether
 * another profile still lists it (only then must the bytes stay).
 */
export function removeStoredFoundationModel(profileId: string, cacheKey: string, kv: SyncKV = sessionKV()): { usedElsewhere: boolean } {
  writeStored(
    profileId,
    storedFoundationModels(profileId, kv).filter((k) => k !== cacheKey),
    kv,
  );
  return { usedElsewhere: heldByOthers(profileId, kv).has(cacheKey) };
}

/** The stored models no other profile lists: their bytes go when this profile is deleted. */
export function storedOnlyBy(profileId: string, kv: SyncKV = sessionKV()): string[] {
  const others = heldByOthers(profileId, kv);
  return storedFoundationModels(profileId, kv).filter((k) => !others.has(k));
}

/**
 * Download a model for the profile that asked for it. The owner is the active
 * profile when the download starts: the stored copy joins that profile's list
 * even when the user switches profile during the download. The model is
 * loaded only while that profile is still the active one; otherwise this
 * throws and nothing is loaded (it would appear in the next user's profile).
 */
export async function downloadForProfile<F>(opts: {
  activeProfile: () => string | null;
  cacheKey: string;
  download: () => Promise<F>;
  load: (files: F) => Promise<void>;
  kv?: SyncKV;
}): Promise<void> {
  const owner = opts.activeProfile();
  const files = await opts.download();
  if (owner) addStoredFoundationModel(owner, opts.cacheKey, opts.kv);
  if (opts.activeProfile() !== owner) {
    throw new Error(
      'The profile changed while the model was downloading. It was stored for the profile that asked for it, but not loaded.',
    );
  }
  await opts.load(files);
}
