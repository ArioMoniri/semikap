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

/** The model part of the worker's inputs. `tta` applies to ensembles only. */
export function modelRunInputs(
  model: Omit<RunnableModel, 'hash'>,
  opts: { tta?: boolean } = {}
): { modelBytes: Bytes; manifest: ModelManifest; memberBytes?: Bytes[]; ensembleTta?: boolean } {
  if (!model.manifest.ensemble) return { modelBytes: model.bytes, manifest: model.manifest };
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
