/**
 * What a caller of the inference worker gives it for a model, and the identity a run is
 * recorded under (issue #192, slice S8). One network: its bytes. An ensemble: every member's
 * bytes too, and, when the reader chose, whether its mirror TTA runs. Review › Run, the
 * Batch tool and Pre-label all go through here, so an ensemble runs the same way in each.
 */
import type { Bytes, ModelManifest } from '../../types';
import { ensembleDigestInput, ensembleRunName } from './manifest';

interface RunnableModel {
  bytes: Bytes;
  manifest: ModelManifest;
  /** Ensembles: the members, in manifest order. */
  members?: Bytes[];
  hash: string;
}

/**
 * The model part of the worker's inputs. `tta` applies to ensembles only. With the Library's
 * `hash` (the SHA-256 of the file) a single network also gets it as `modelKey`, by which the
 * worker keeps its session between runs (#162).
 */
export function modelRunInputs(
  model: Omit<RunnableModel, 'hash'> & { hash?: string },
  opts: { tta?: boolean } = {}
): { modelBytes: Bytes; manifest: ModelManifest; memberBytes?: Bytes[]; ensembleTta?: boolean; modelKey?: string } {
  if (!model.manifest.ensemble) return { modelBytes: model.bytes, manifest: model.manifest, ...(model.hash ? { modelKey: model.hash } : {}) };
  return {
    modelBytes: model.bytes,
    manifest: model.manifest,
    memberBytes: model.members ?? [],
    ...(opts.tta !== undefined ? { ensembleTta: opts.tta } : {}),
  };
}

async function sha256Hex(text: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  return Array.from(d, (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * The name, version and SHA-256 a run is recorded under. An ensemble's SHA-256 is its member
 * digest with or without the TTA marker (as the v0.16.2 benchmark records), and its name says
 * "(+mirror TTA)" when TTA ran, so the two runs are never counted as one model.
 */
export async function modelRunIdentity(model: RunnableModel, opts: { tta?: boolean } = {}): Promise<{ name: string; version: string; sha256: string }> {
  const spec = model.manifest.ensemble;
  if (!spec) return { name: model.manifest.name, version: model.manifest.version, sha256: model.hash };
  const tta = opts.tta ?? spec.tta === 'mirror';
  const asAdded = tta === (spec.tta === 'mirror');
  return {
    name: ensembleRunName(model.manifest, tta),
    version: model.manifest.version,
    sha256: asAdded ? model.hash : await sha256Hex(ensembleDigestInput(spec, tta)),
  };
}

/** The name, version and SHA-256 a result is recorded under. */
export interface RunIdentity {
  name: string;
  version: string;
  sha256: string;
}

/**
 * What a Review run keeps with its result (store `runMeta.model`): the identity it is recorded
 * under, the Library model it ran (`modelHash`, to tell a kept run from another model's) and,
 * for an ensemble, whether its mirror TTA ran.
 */
export interface RecordedRun extends RunIdentity {
  modelHash: string;
  tta?: boolean;
}

/** The {@link RecordedRun} of a run of `model` with the given TTA choice. */
export async function recordedRun(model: RunnableModel, opts: { tta?: boolean } = {}): Promise<RecordedRun> {
  const spec = model.manifest.ensemble;
  const id = await modelRunIdentity(model, opts);
  return { ...id, modelHash: model.hash, ...(spec ? { tta: opts.tta ?? spec.tta === 'mirror' } : {}) };
}

/**
 * The identity a result of `model` is recorded under (Evaluate › Score, Export, Details): the
 * kept run's when it was a run of this model, else the model as added (an ensemble with the
 * TTA its manifest asks for).
 */
export function runModelOf(model: Pick<RunnableModel, 'manifest' | 'hash'> | null, recorded: RecordedRun | null | undefined): RunIdentity | null {
  if (!model) return null;
  if (recorded && recorded.modelHash === model.hash) return { name: recorded.name, version: recorded.version, sha256: recorded.sha256 };
  const spec = model.manifest.ensemble;
  return {
    name: spec ? ensembleRunName(model.manifest, spec.tta === 'mirror') : model.manifest.name,
    version: model.manifest.version,
    sha256: model.hash,
  };
}

/**
 * Review › Run's mirror TTA switch for `model`: undefined when its manifest has no mirror TTA;
 * otherwise the reader's choice when it was made for this model, else on (the manifest's
 * default), so choosing another model starts from that model's default.
 */
export function ttaFor(choice: { hash: string; on: boolean } | null, model: Pick<RunnableModel, 'manifest' | 'hash'> | null): boolean | undefined {
  if (model?.manifest.ensemble?.tta !== 'mirror') return undefined;
  return choice && choice.hash === model.hash ? choice.on : true;
}
