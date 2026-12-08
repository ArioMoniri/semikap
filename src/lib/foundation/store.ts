/**
 * Foundation-model state of the active profile, shared by the foundation
 * panels: the models loaded in the worker (weights stay in the worker; this
 * store keeps what the UI needs to label, compare and record them), the
 * profile's settings and its last embeddings.
 *
 * Everything here belongs to `profileId`. `showProfile` swaps it on a profile
 * change (lib/state/profile-switch.ts): loaded models are dropped (the caller
 * unloads them from the worker), settings are read from the next profile's
 * storage, and its embeddings, kept in memory for this session only, come back.
 */

import { create } from 'zustand';
import type { LoadedModel } from '../../workers/foundation.worker';
import type { FoundationModelRef } from './eval/records';
import type { FoundationManifest } from './manifest';
import {
  defaultFoundationSettings,
  loadFoundationSettings,
  saveFoundationSettings,
  type CachedEmbedding,
  type FoundationSettings,
} from './profile-state';

export interface LoadedFoundationModel {
  /** Worker key. */
  id: string;
  manifest: FoundationManifest;
  info: LoadedModel;
  /** "name version (dtype)". */
  label: string;
}

function dtypeOf(m: FoundationManifest): string | undefined {
  if ('dtype' in m && m.dtype) return typeof m.dtype === 'string' ? m.dtype : Object.values(m.dtype).join('/');
  if (m.runtime === 'ort') {
    const main = m.files.find((f) => f.role === 'encoder') ?? m.files[0];
    return main?.dtype;
  }
  return undefined;
}

/** "Name version (dtype)"; the dtype is left out when the version already ends with it. */
export function modelLabel(m: FoundationManifest): string {
  const dt = dtypeOf(m);
  const named = dt && m.version.toLowerCase().endsWith(dt.toLowerCase());
  return `${m.name} ${m.version}${dt && !named ? ` (${dt})` : ''}`;
}

export function modelRef(m: LoadedFoundationModel): FoundationModelRef {
  const ref: FoundationModelRef = {
    name: m.manifest.name,
    version: m.manifest.version,
    sha256: m.info.sha256,
    runtime: m.info.runtime,
    provider: m.info.provider,
  };
  const dt = dtypeOf(m.manifest);
  if (dt) ref.dtype = dt;
  if (m.info.hashKind) ref.hashKind = m.info.hashKind;
  return ref;
}

/**
 * Two loads share an embedding space when they are checkpoints or quantisations of one
 * model: the same Hugging Face repo, or the same manifest name. Only then are
 * per-image cosine similarities between their embeddings meaningful.
 */
export function sameEmbeddingSpace(a: FoundationManifest, b: FoundationManifest): boolean {
  if (a.source && b.source) return a.source.hfRepo.toLowerCase() === b.source.hfRepo.toLowerCase();
  return a.name.trim().toLowerCase() === b.name.trim().toLowerCase();
}

let counter = 0;

/** A fresh worker key for a manifest (several quantisations of one model can be loaded together). */
export function newModelId(m: FoundationManifest): string {
  counter += 1;
  return `${m.name.replace(/[^\w.-]+/g, '_')}-${m.version}-${counter}`;
}

interface FoundationState {
  /** The profile this state belongs to; null when signed out. */
  profileId: string | null;
  models: LoadedFoundationModel[];
  add(m: LoadedFoundationModel): void;
  remove(id: string): void;
  settings: FoundationSettings;
  /** Change settings; kept in the profile's storage. */
  setSettings(patch: Partial<FoundationSettings>): void;
  /** Last embeddings computed under Run (memory only). */
  embedding: CachedEmbedding | null;
  setEmbedding(e: CachedEmbedding | null): void;
  /** Show another profile's state. Returns the models that were loaded, for the caller to unload. */
  showProfile(id: string | null): LoadedFoundationModel[];
  /** Forget what memory holds for a deleted profile. */
  forgetProfile(id: string): void;
}

/** Embeddings per profile, for this session (never written to storage). */
const embeddings = new Map<string, CachedEmbedding>();

/**
 * Fired on window when the foundation runtime's worker is discarded
 * (lib/foundation/runtime.ts); `detail` lists the model ids it held. They are
 * gone with the worker, so the store drops them.
 */
export const FOUNDATION_RUNTIME_LOST = 'tamias:foundation-runtime-lost';

export const useFoundationStore = create<FoundationState>((set, get) => ({
  profileId: null,
  models: [],
  add: (m) => set((s) => ({ models: [...s.models.filter((x) => x.id !== m.id), m] })),
  remove: (id) => set((s) => ({ models: s.models.filter((x) => x.id !== id) })),
  settings: defaultFoundationSettings(),
  setSettings: (patch) =>
    set((s) => {
      const settings = { ...s.settings, ...patch };
      if (s.profileId) saveFoundationSettings(s.profileId, settings);
      return { settings };
    }),
  embedding: null,
  setEmbedding: (e) =>
    set((s) => {
      if (s.profileId) {
        if (e) embeddings.set(s.profileId, e);
        else embeddings.delete(s.profileId);
      }
      return { embedding: e };
    }),
  showProfile: (id) => {
    const s = get();
    if (id === s.profileId) return [];
    set({
      profileId: id,
      models: [],
      settings: loadFoundationSettings(id),
      embedding: id ? (embeddings.get(id) ?? null) : null,
    });
    return s.models;
  },
  forgetProfile: (id) => {
    embeddings.delete(id);
    if (get().profileId === id) set({ embedding: null });
  },
}));

if (typeof window !== 'undefined') {
  window.addEventListener(FOUNDATION_RUNTIME_LOST, (e) => {
    const ids = (e as CustomEvent<string[]>).detail ?? [];
    if (ids.length) useFoundationStore.setState((s) => ({ models: s.models.filter((m) => !ids.includes(m.id)) }));
  });
}
