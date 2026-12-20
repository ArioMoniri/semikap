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
 *  - The pathology example: a real H&E section from a public collection and a
 *    tissue-mask model (see the Pathology part below).
 */

import type { Bytes, ModelManifest } from '../../types';
import { asBytes } from '../../types';
import { parseManifest } from '../inference/manifest';
import { sha256Hex } from './opfs';
import type { PickedFile } from './filesystem';
import { SHIPPED_EXAMPLE, exampleHint } from './shipped-example';
import slideUrl from '../../../examples/pathology/colon_he_cptac_coad.jpg?url&no-inline';
import slideSidecar from '../../../examples/pathology/colon_he_cptac_coad.json';
import tissueModelUrl from '../../../examples/pathology/tissue_mask.onnx?url&inline';
import tissueManifest from '../../../examples/pathology/tissue_mask.json?raw';
import bandUrl from '../../../examples/liver_vessel_band.onnx?url&inline';
import bandManifest from '../../../examples/offline/vessel_band_demo_chest.json';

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
 * The second model of the example comparison (#155, lib/benchmark/image-example.ts): the
 * kit's band-pass graph, set for the chest CT, checked against its manifest's SHA-256.
 */
export async function bundledBandModel(): Promise<Omit<BundledModel, 'source'>> {
  const bytes = await readAsset(bandUrl, 'example model');
  const manifest = parseManifest(bandManifest);
  const hash = await sha256Hex(bytes);
  if (manifest.sha256 && manifest.sha256.toLowerCase() !== hash) throw new Error('The example model does not match its manifest.');
  return { bytes, hash, manifest };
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

/** File name of the bundled slide, as the viewer, exports and recent files show it. */
export const BUNDLED_SLIDE_NAME = 'colon_he_cptac_coad.jpg';

/** Path hint of the bundled slide: how the pathology panel knows the open slide is the example. */
const BUNDLED_SLIDE_HINT = 'example:colon-he';

/**
 * What the example's row says (Review › Pathology › Open › Examples). Source,
 * licence and credit are read from the sidecar that ships beside the image
 * (examples/pathology/colon_he_cptac_coad.json), so the app, the README and
 * the file cannot disagree.
 */
export const BUNDLED_SLIDE = {
  title: 'Colon tissue slide',
  summary: 'A real H&E section of colon tissue at low power, with a simple tissue-mask model.',
  size: 'Comes with the app',
  source: `${slideSidecar.source.collection}, ${slideSidecar.source.archive.split(',')[0]}`,
  license: slideSidecar.license.replace(/^CC-BY-/, 'CC BY '),
  licenseUrl: slideSidecar.licenseUrl,
  attribution: slideSidecar.attribution,
  dimensions: `${slideSidecar.width.toLocaleString('en')} × ${slideSidecar.height.toLocaleString('en')} px, ${slideSidecar.mpp} µm/px`,
} as const;

/**
 * The example's credit in parts, for the result file of a run on it (CC BY
 * 4.0 asks for creators, title, the licence and what was changed). Read from
 * the sidecar's attribution sentence, so there is one source for the credit.
 */
export const BUNDLED_SLIDE_CREDIT = (() => {
  const a = slideSidecar.attribution;
  const m = /^(.+?) \((\d{4})\)\. (.+?) \[Data set\]\. .+? https:\/\/doi\.org\/(\S+?)\. Licensed under .+?\. (Changed: .+)$/.exec(a);
  return {
    title: m?.[3] ?? null,
    creators: m?.[1] ?? null,
    year: m ? Number(m[2]) : null,
    doi: m?.[4] ?? slideSidecar.source.doi,
    license: BUNDLED_SLIDE.license,
    licenseUrl: BUNDLED_SLIDE.licenseUrl,
    changes: m?.[5] ?? null,
    attribution: a,
  };
})();

/**
 * The slide's credit in one line, shown where it is offered beside the CT's
 * (Home's Get started): what it is, collection, archive, licence, and that it
 * was changed. Built from the sidecar's fields, like the row's source and licence.
 */
export const BUNDLED_SLIDE_SHORT_CREDIT = `Tissue slide: ${BUNDLED_SLIDE.source}, ${BUNDLED_SLIDE.license}, modified.`;

/** True when the open slide is the bundled example. */
export function isBundledSlide(slide: { hint: string } | null): boolean {
  return slide?.hint === BUNDLED_SLIDE_HINT;
}

/**
 * The pathology example: a 2560 × 1024 px region of a real H&E slide (colon
 * tissue, CPTAC-COAD collection of the public archive IDC, CC BY 4.0;
 * made by scripts/build_pathology_example.py, 4 µm/px from its sidecar) and
 * the 457-byte tissue-mask model with its manifest. Bundled like the CT.
 */
export async function bundledPathologyExample(): Promise<{
  slide: { name: string; hint: string; bytes: Bytes; mpp: number | null };
  model: { name: string; bytes: Bytes; manifest: Bytes };
}> {
  const [slide, model] = await Promise.all([
    readAsset(slideUrl, 'example slide'),
    readAsset(tissueModelUrl, 'example model'),
  ]);
  const mpp = typeof slideSidecar.mpp === 'number' && slideSidecar.mpp > 0 ? slideSidecar.mpp : null;
  return {
    slide: { name: BUNDLED_SLIDE_NAME, hint: BUNDLED_SLIDE_HINT, bytes: slide, mpp },
    model: { name: 'tissue_mask.onnx', bytes: model, manifest: asBytes(new TextEncoder().encode(tissueManifest)) },
  };
}
