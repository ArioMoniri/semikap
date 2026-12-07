/**
 * Foundation models loaded in the worker, shared by the foundation panels. Model
 * weights live in the worker; this store only keeps what the UI needs to label,
 * compare and record them.
 */

import { create } from 'zustand';
import type { LoadedModel } from '../../workers/foundation.worker';
import type { FoundationModelRef } from './eval/records';
import type { FoundationManifest } from './manifest';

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
  models: LoadedFoundationModel[];
  add(m: LoadedFoundationModel): void;
  remove(id: string): void;
}

export const useFoundationStore = create<FoundationState>((set) => ({
  models: [],
  add: (m) => set((s) => ({ models: [...s.models.filter((x) => x.id !== m.id), m] })),
  remove: (id) => set((s) => ({ models: s.models.filter((x) => x.id !== id) })),
}));
