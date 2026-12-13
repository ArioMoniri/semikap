/**
 * The examples that ship inside the app (UX spec §4). Unlike the downloads in
 * examples.ts, these files are part of the build: same-origin assets the
 * service worker precaches and the desktop app bundles, so they need no
 * download. In the browser, showing them needs the viewer and running a model
 * needs the ONNX Runtime binary, both cached on first use or by Settings ›
 * "Make available offline" (lib/offline/assets.ts).
 *
 *  - The radiology example: one real study and the model paired with it,
 *    described in one place, shipped-example.ts (its words in
 *    shipped-example-text.ts). Swap the example there.
 *  - The pathology example: an H&E image and a tissue-mask model.
 */

import type { Bytes, ModelManifest } from '../../types';
import { asBytes } from '../../types';
import { parseManifest } from '../inference/manifest';
import { sha256Hex } from './opfs';
import type { PickedFile } from './filesystem';
import { SHIPPED_EXAMPLE, exampleHint } from './shipped-example';
import slideUrl from '../../../examples/pathology/synthetic_he_512.png?url&no-inline';
import slideSidecar from '../../../examples/pathology/synthetic_he_512.json';
import tissueModelUrl from '../../../examples/pathology/tissue_mask.onnx?url&inline';
import tissueManifest from '../../../examples/pathology/tissue_mask.json?raw';

/** File name of the bundled study, as the viewer and recent files show it. */
export const BUNDLED_STUDY_NAME = SHIPPED_EXAMPLE.fileName;

/** Path hint of the bundled study: Home's recent files reopen it from Examples. */
export const BUNDLED_STUDY_HINT = exampleHint(SHIPPED_EXAMPLE.id);

/** Fetch a bundled asset (the service worker answers offline). */
async function readAsset(url: string, what: string): Promise<Bytes> {
  let resp: Response;
  try {
    resp = await fetch(url);
  } catch {
    throw new Error(`The ${what} that comes with the app could not be read. Reload the page and try again.`);
  }
  if (!resp.ok) throw new Error(`The ${what} that comes with the app could not be read (HTTP ${resp.status}).`);
  return asBytes(new Uint8Array(await resp.arrayBuffer()));
}

/**
 * The study that ships with the app, ready for openLocalFiles. `hint` names
 * the example it is opened as (another example can show the same image).
 */
export async function bundledStudy(hint: string = BUNDLED_STUDY_HINT): Promise<PickedFile> {
  const bytes = await readAsset(SHIPPED_EXAMPLE.imageUrl, 'example scan');
  return { name: BUNDLED_STUDY_NAME, hint, bytes };
}

/** True when the open study is the example that ships with the app. */
export function isBundledStudy(v: { source: { hint: string } | null } | null): boolean {
  return v?.source?.hint === BUNDLED_STUDY_HINT;
}

/** True when the open study came from Open › Examples (shipped or downloaded). */
export function isExampleStudy(v: { source: { hint: string } | null } | null): boolean {
  return v?.source?.hint.startsWith('example:') === true;
}

export interface BundledModel {
  source: PickedFile;
  bytes: Bytes;
  hash: string;
  manifest: ModelManifest;
}

const bundledManifest = (): ModelManifest => parseManifest(SHIPPED_EXAMPLE.model.manifest);

/**
 * True for the threshold demo's file (by the SHA-256 in its manifest): it comes
 * with the app, so Library can load it without browser storage.
 */
export function isBundledModelHash(hash: string): boolean {
  return hash.toLowerCase() === bundledManifest().sha256?.toLowerCase();
}

/** The threshold demo model and its manifest, checked against the manifest's SHA-256. */
export async function bundledModel(): Promise<BundledModel> {
  const bytes = await readAsset(SHIPPED_EXAMPLE.model.url, 'example model');
  const manifest = bundledManifest();
  const hash = await sha256Hex(bytes);
  if (manifest.sha256 && manifest.sha256.toLowerCase() !== hash) {
    throw new Error('The example model does not match its manifest.');
  }
  return {
    source: { name: SHIPPED_EXAMPLE.model.fileName, hint: SHIPPED_EXAMPLE.model.hint, bytes },
    bytes,
    hash,
    manifest,
  };
}

/**
 * Load the example model unless it is the model already loaded, so "Run the
 * example model" or "Try with example data" clicked again keeps the same model
 * (and its result) instead of loading a copy. True when it loaded the model.
 */
export async function ensureBundledModel(
  current: () => { hash: string } | null,
  set: (m: BundledModel) => void,
): Promise<boolean> {
  if (current()?.hash === bundledManifest().sha256?.toLowerCase()) return false;
  set(await bundledModel());
  return true;
}

// --- Pathology ---------------------------------------------------------------


/**
 * The pathology example: a 512 × 512 synthetic H&E image (CC0, made by
 * scripts/build-pathology-sample.mjs, 0.5 µm/px from its sidecar) and the
 * 448-byte tissue-mask model with its manifest. Bundled like the CT phantom.
 */
export async function bundledPathologyExample(): Promise<{
  slide: { name: string; bytes: Bytes; mpp: number | null };
  model: { name: string; bytes: Bytes; manifest: Bytes };
}> {
  const [slide, model] = await Promise.all([
    readAsset(slideUrl, 'example slide'),
    readAsset(tissueModelUrl, 'example model'),
  ]);
  const mpp = typeof slideSidecar.mpp === 'number' && slideSidecar.mpp > 0 ? slideSidecar.mpp : null;
  return {
    slide: { name: 'synthetic_he_512.png', bytes: slide, mpp },
    model: { name: 'tissue_mask.onnx', bytes: model, manifest: asBytes(new TextEncoder().encode(tissueManifest)) },
  };
}
