/**
 * Embedding sets for drift monitoring: the vectors one image encoder produced
 * for a set of images (a folder, the series open in Radiology), with the model
 * that made them. Sets can be kept in the profile's local registry
 * (`saveEmbeddingSet` in `state/profile-data.ts`) so a reference window stays
 * available for later comparisons. A set keeps the vectors, the model and a
 * name, never the image file names or pixels. Pure.
 */

export interface EmbeddingModelId {
  /** "name version (dtype)", as the foundation panels show it. */
  label: string;
  name: string;
  version: string;
  /** Hugging Face repository, when the manifest names one. */
  hfRepo?: string;
  /** SHA-256 of the main weights file, or a folder fingerprint. */
  sha256?: string;
}

export interface EmbeddingSet {
  key: string;
  name: string;
  /** Where the images came from: "folder", "series", ... */
  source: string;
  model: EmbeddingModelId;
  n: number;
  d: number;
  /** n × d, row-major. */
  data: Float32Array;
  createdAt: string;
  /**
   * Slice order the images were read in. "display": NIfTI / NRRD slices as
   * the viewer draws them (A at the top, R on the left; issue #150). Absent
   * on sets saved by earlier versions, which read them in file order.
   */
  sliceOrder?: 'display';
  /** TAMIAS version that computed the set, when known. */
  appVersion?: string;
}

/**
 * The encoder as a model and revision, for stop-rule events and the audit log:
 * the Hugging Face repository (else the manifest name), and the version with
 * the first 12 hex digits of the weights hash when there is one.
 */
export function encoderVersion(m: EmbeddingModelId): { model: string; swVersion: string } {
  return { model: m.hfRepo ?? m.name, swVersion: m.sha256 ? `${m.version}+sha256:${m.sha256.slice(0, 12)}` : m.version };
}

export type EmbeddingSide = 'reference' | 'current';

/**
 * The name a set is shown, saved and reported under: what the user typed, else
 * "Reference" or "Current". Never a folder, file or series name, which can
 * carry patient names or accession numbers.
 */
export function embeddingSetName(typed: string, side: EmbeddingSide): string {
  return typed.trim().replace(/\s+/g, ' ') || (side === 'reference' ? 'Reference' : 'Current');
}

let counter = 0;

export function embeddingSet(
  s: Omit<EmbeddingSet, 'key' | 'createdAt' | 'sliceOrder'> & { key?: string; createdAt?: string }
): EmbeddingSet {
  if (!Number.isInteger(s.n) || !Number.isInteger(s.d) || s.data.length !== s.n * s.d) {
    throw new Error(`An embedding set of ${s.n} × ${s.d} needs ${s.n * s.d} values, got ${s.data.length}.`);
  }
  counter += 1;
  return {
    ...s,
    sliceOrder: 'display',
    key: s.key ?? `emb-${Date.now().toString(36)}-${counter}`,
    createdAt: s.createdAt ?? new Date().toISOString(),
  };
}

function sameModel(a: EmbeddingModelId, b: EmbeddingModelId): boolean {
  if (a.sha256 && b.sha256) return a.sha256 === b.sha256;
  return a.label === b.label && a.name === b.name && a.version === b.version;
}

/** Why two sets cannot be compared, or null when they can. */
export function comparableSets(a: EmbeddingSet, b: EmbeddingSet): string | null {
  if (a.d !== b.d) return `The sets have different embedding widths (${a.d} and ${b.d}).`;
  if (!sameModel(a.model, b.model)) {
    return `The sets come from different models (${a.model.label} and ${b.model.label}); embeddings of different models are not comparable.`;
  }
  return null;
}

/** A stored value that is a usable set (structured clone keeps the Float32Array). */
export function isEmbeddingSet(v: unknown): v is EmbeddingSet {
  if (!v || typeof v !== 'object') return false;
  const s = v as Partial<EmbeddingSet>;
  return (
    typeof s.key === 'string' &&
    typeof s.name === 'string' &&
    typeof s.n === 'number' &&
    typeof s.d === 'number' &&
    s.data instanceof Float32Array &&
    s.data.length === s.n * s.d &&
    !!s.model &&
    typeof s.model.label === 'string'
  );
}

/**
 * A one-line note when one set of a comparison was computed from the open
 * series before NIfTI / NRRD slices were stored in display order (issue #150;
 * such sets carry no `sliceOrder`) and the other was computed since, from a
 * file whose slices that changed (`seriesReordered`). Null otherwise: DICOM
 * series, files already in display order, folders, two sets of the same era.
 */
export function orientationNote(a: EmbeddingSet, b: EmbeddingSet, seriesReordered: boolean): string | null {
  if (!seriesReordered) return null;
  const before = (s: EmbeddingSet) => s.source === 'series' && s.sliceOrder === undefined;
  const since = (s: EmbeddingSet) => s.sliceOrder === 'display';
  if (!((before(a) && since(b)) || (before(b) && since(a)))) return null;
  return 'One set was computed before NIfTI slices were shown A at the top, R on the left; the drift may be only that.';
}
