/**
 * Download a catalogue model (./models.ts), every file checked against its pin before it is
 * returned (ported from v0.16.2's catalogue fetch; issue #192, slice S8).
 *
 * The only network access of the catalogue: one GET per file, to huggingface.co at the
 * pinned revision, without cookies, from the Add model sheet's Download button. A redirect
 * may go to the Hugging Face storage hosts only (the ones both Content-Security-Policies
 * already allow). A file is refused when its size or SHA-256 is not the pinned one; nothing
 * about the images on this device is sent or used.
 *
 * A network the browser already keeps (the shared model cache, by SHA-256) is used instead of
 * a download: the cache checks the hash when it reads a file, and the size is checked here.
 */

import { describeFetchFailure, isHfHost } from '../foundation/hub';
import { hubAuthHeaders } from '../foundation/hf-token';
import { loadCachedModelBytes } from '../fs/opfs';
import { ensembleDigestInput, parseManifest } from '../inference/manifest';
import { asBytes, type Bytes, type ModelManifest } from '../../types';
import { catalogueDownloadBytes, catalogueFileUrl, catalogueNetworks, type CatalogueModel, type PinnedFile } from './models';

type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export interface FetchPinnedOptions {
  signal?: AbortSignal;
  /** Bytes of this file read so far. */
  onProgress?: (loaded: number) => void;
  /** The network (default: the browser's fetch). */
  fetchImpl?: FetchLike;
  /**
   * The user's Hugging Face token, for a gated or private repository: sent as
   * an Authorization header to huggingface.co only (../foundation/hf-token.ts).
   */
  token?: string | null;
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>));
  return Array.from(d, (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * The one network request of the catalogue (no cookies). Turns the browser's bare
 * "Failed to fetch" into a message naming the host when the Content-Security-Policy
 * blocked a redirect.
 */
async function catalogueFetch(url: string, file: string, fetchImpl: FetchLike, signal?: AbortSignal, token?: string | null): Promise<Response> {
  const blocked: string[] = [];
  const onViolation = (e: SecurityPolicyViolationEvent) => blocked.push(e.blockedURI);
  const doc = typeof document !== 'undefined' ? document : null;
  doc?.addEventListener('securitypolicyviolation', onViolation);
  try {
    const headers = hubAuthHeaders(url, token);
    return await fetchImpl(url, { signal, credentials: 'omit', ...(Object.keys(headers).length ? { headers } : {}) });
  } catch (e) {
    await new Promise((r) => setTimeout(r, 0)); // violation events are queued as separate tasks
    throw new Error(describeFetchFailure(e, file, blocked));
  } finally {
    doc?.removeEventListener('securitypolicyviolation', onViolation);
  }
}

/** One pinned file from huggingface.co: its bytes, once their size and SHA-256 are the pinned ones. */
export async function fetchPinned(url: string, pin: PinnedFile, opts: FetchPinnedOptions = {}): Promise<Bytes> {
  if (new URL(url).host !== 'huggingface.co') throw new Error(`${pin.path}: catalogue files are read from huggingface.co only.`);
  const res = await catalogueFetch(url, pin.path, opts.fetchImpl ?? ((u, i) => fetch(u, i)), opts.signal, opts.token);
  if (res.status === 401 || res.status === 403) {
    throw new Error(
      opts.token
        ? `${pin.path}: Hugging Face refused the access token (HTTP ${res.status}). Check that you accepted the model's terms with that account.`
        : `${pin.path} is gated or private (HTTP ${res.status}). Accept its terms on huggingface.co and enter an access token.`
    );
  }
  if (!res.ok || !res.body) throw new Error(`Download of ${pin.path} failed (HTTP ${res.status}).`);
  const host = new URL(res.url || url).host;
  if (!isHfHost(host)) throw new Error(`Download of ${pin.path} was redirected to ${host}, which is not a Hugging Face host.`);
  const said = res.headers.get('content-length');
  if (said !== null && Number(said) !== pin.bytes) {
    await res.body.cancel().catch(() => undefined);
    throw new Error(`${pin.path} is ${Number(said)} bytes, not the ${pin.bytes} the catalogue pins; it was not kept.`);
  }
  // The size is known: read straight into one buffer of that size.
  const out = new Uint8Array(new ArrayBuffer(pin.bytes));
  const reader = res.body.getReader();
  let loaded = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (loaded + value.length > pin.bytes) {
        await reader.cancel().catch(() => undefined);
        throw new Error(`${pin.path} is more than the ${pin.bytes} bytes the catalogue pins; it was not kept.`);
      }
      out.set(value, loaded);
      loaded += value.length;
      opts.onProgress?.(loaded);
    }
  } catch (e) {
    if (e instanceof Error && e.message.includes('the catalogue pins')) throw e;
    throw new Error(describeFetchFailure(e, pin.path, []));
  }
  if (loaded !== pin.bytes) throw new Error(`${pin.path} is ${loaded} bytes, not the ${pin.bytes} the catalogue pins; it was not kept.`);
  if ((await sha256Hex(out)) !== pin.sha256) throw new Error(`${pin.path} does not match its pinned SHA-256; it was not kept.`);
  return asBytes(out);
}

export interface DownloadedCatalogueModel {
  entry: CatalogueModel;
  manifest: ModelManifest;
  /** The networks, in run order (one for a single model, the members for an ensemble). */
  files: Bytes[];
  /**
   * The model's identity in Library and in results: the network's SHA-256, or for an
   * ensemble the SHA-256 of its member digest (with the TTA marker when it runs with TTA).
   */
  hash: string;
}

export interface CatalogueDownloadOptions {
  signal?: AbortSignal;
  /** Bytes of the whole model read so far, of `total`. */
  onProgress?: (p: { file: string; loaded: number; total: number }) => void;
  fetchImpl?: FetchLike;
  /** A network already in this browser, by SHA-256 (default: the shared model cache). */
  cached?: (sha256: string) => Promise<Bytes | null>;
}

function sameMembers(entry: CatalogueModel, manifest: ModelManifest): boolean {
  if (entry.kind !== 'ensemble') return false;
  const spec = manifest.ensemble;
  if (!spec || spec.aggregation !== entry.aggregation || (spec.tta ?? null) !== entry.tta) return false;
  return spec.members.length === entry.members.length && spec.members.every((m, i) => m.sha256 === entry.members[i]!.sha256);
}

/** The manifest and every network of a catalogue model, each checked against its pin. */
export async function downloadCatalogueModel(entry: CatalogueModel, opts: CatalogueDownloadOptions = {}): Promise<DownloadedCatalogueModel> {
  const total = catalogueDownloadBytes(entry);
  let done = 0;
  const report = (file: string, loaded: number) => opts.onProgress?.({ file, loaded: done + loaded, total });
  const get = (f: PinnedFile) =>
    fetchPinned(catalogueFileUrl(entry, f), f, {
      ...(opts.signal ? { signal: opts.signal } : {}),
      ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
      onProgress: (n) => report(f.path, n),
    });

  const raw = await get(entry.manifest);
  done += entry.manifest.bytes;
  const manifest = parseManifest(JSON.parse(new TextDecoder().decode(raw)));
  const networks = catalogueNetworks(entry);
  if (entry.kind === 'ensemble') {
    if (!sameMembers(entry, manifest)) throw new Error(`${entry.manifest.path}: its members are not the ones the catalogue pins.`);
  } else if (manifest.ensemble) {
    throw new Error(`${entry.manifest.path} describes an ensemble; the catalogue lists one network.`);
  } else if (manifest.sha256 && manifest.sha256.toLowerCase() !== entry.onnx.sha256) {
    throw new Error(`${entry.manifest.path}: the manifest names another network than the catalogue pins.`);
  }

  const cached = opts.cached ?? loadCachedModelBytes;
  const files: Bytes[] = [];
  for (const f of networks) {
    const kept = await cached(f.sha256).catch(() => null);
    const bytes = kept && kept.byteLength === f.bytes ? kept : await get(f);
    done += f.bytes;
    report(f.path, 0);
    files.push(bytes);
  }

  const hash = manifest.ensemble ? await sha256Hex(new TextEncoder().encode(ensembleDigestInput(manifest.ensemble))) : entry.kind === 'single' ? entry.onnx.sha256 : '';
  if (entry.kind === 'ensemble' && hash !== (entry.tta === 'mirror' ? entry.runSha256.mirror : entry.runSha256.plain)) {
    throw new Error(`${entry.name}: the run identity is not the one the catalogue pins.`);
  }
  return { entry, manifest, files, hash };
}
