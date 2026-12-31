/**
 * Get a one-click model of the pathology catalogue (./model-catalog.ts) and
 * add it to the profile's Library (issue #372).
 *
 * The only network access: one GET to huggingface.co at the pinned revision
 * (fetchPinned, ../catalogue/download.ts), the file refused unless its size
 * and SHA-256 are the pinned ones. A copy already in this browser (the shared
 * model cache, by SHA-256) is used instead. Nothing about the slides on this
 * device is sent.
 */

import { catalogueFileUrl, type PinnedFile } from '../catalogue/models';
import { fetchPinned } from '../catalogue/download';
import { loadCachedModelBytes } from '../fs/opfs';
import { asBytes, type Bytes } from '../../types';
import { buildModelRecord, type PathologyModelRecord } from './model-record';
import { catalogueLicenceGate, type DownloadEntry } from './model-catalog';
import type { PathologyModelSource } from '../registry/pathology-models';

type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export interface CatalogueGetOptions {
  /** The profile's licence acceptances (license-ack.ts listLicenseAcks). */
  accepted: readonly string[];
  token?: string | null;
  signal?: AbortSignal;
  onProgress?: (loaded: number, total: number) => void;
  fetchImpl?: FetchLike;
  cached?: (sha256: string) => Promise<Bytes | null>;
}

/** The provenance kept with the model in Library. */
export function sourceOf(e: DownloadEntry): PathologyModelSource {
  return { catalogueId: e.id, repo: e.repo, revision: e.revision, path: e.onnx.path, licenceUrl: e.licence.url, licenceChecked: e.licence.checked };
}

/** The model's bytes (checked) and its record, ready for addPathologyModel. */
export async function getCatalogueModel(e: DownloadEntry, opts: CatalogueGetOptions): Promise<PathologyModelRecord> {
  if (!catalogueLicenceGate(e, opts.accepted).canDownload) throw new Error(`Accept the licence of ${e.name} first.`);
  const pin: PinnedFile = e.onnx;
  const kept = await (opts.cached ?? loadCachedModelBytes)(pin.sha256).catch(() => null);
  const bytes =
    kept && kept.byteLength === pin.bytes
      ? kept
      : await fetchPinned(catalogueFileUrl(e, pin), pin, {
          ...(opts.signal ? { signal: opts.signal } : {}),
          ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
          ...(opts.token ? { token: opts.token } : {}),
          onProgress: (n) => opts.onProgress?.(n, pin.bytes),
        });
  const manifest = new TextEncoder().encode(JSON.stringify(e.manifest));
  // buildModelRecord checks the manifest's sha256 against the bytes once more.
  return buildModelRecord(`${e.id}.onnx`, asBytes(bytes), manifest);
}
