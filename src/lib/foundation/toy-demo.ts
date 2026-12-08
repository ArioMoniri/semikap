/**
 * "Try with example data" for Foundation models (UX spec §8.1): a toy demo
 * that runs end to end on this device with nothing to download. Two tiny
 * made-up encoders and 24 synthetic images of a bright square in one of
 * three places, labelled by place. Not real foundation models: the results
 * only show how the pages work.
 */

import manifestA from '../../../examples/foundation/toy_encoder.json';
import manifestB from '../../../examples/foundation/toy_encoder_b.json';
import { parseFoundationManifest, type FoundationManifest } from './manifest';
import { foundationRuntime, type Device } from './runtime';
import { modelLabel, newModelId, useFoundationStore, type LoadedFoundationModel } from './store';

/** Said next to every toy-demo result. */
export const TOY_DEMO_NOTE =
  'Toy demo: tiny made-up encoders on 24 synthetic images. Not real foundation models.';

const MANIFESTS = [manifestA, manifestB].map((m) => parseFoundationManifest(m));

/** True for the toy demo encoders (by name and their "synthetic test fixture" licence). */
export function isToyDemo(m: FoundationManifest): boolean {
  return MANIFESTS.some((t) => t.name === m.name && t.version === m.version && t.license.name === m.license.name);
}

export interface ToyDemo {
  models: LoadedFoundationModel[];
  images: File[];
  /** file,label for the images. */
  labels: File;
}

/**
 * Load the toy encoders (the first `count`) into the foundation runtime and
 * the active profile, and return them with the example images. Throws if the
 * profile changes meanwhile (the models are unloaded, as for any load).
 */
export async function loadToyDemo(count: 1 | 2, device: Device): Promise<ToyDemo> {
  const { toyDemoFiles } = await import('./toy-demo-data');
  const data = toyDemoFiles();
  const owner = useFoundationStore.getState().profileId;
  const models: LoadedFoundationModel[] = [];
  for (const [i, manifest] of MANIFESTS.slice(0, count).entries()) {
    const id = newModelId(manifest);
    const path = manifest.files?.[0]?.path;
    if (!path) throw new Error('The toy demo manifest names no model file.');
    const info = await foundationRuntime().load(id, manifest, { [path]: data.encoders[i]! }, device);
    if (useFoundationStore.getState().profileId !== owner) {
      await foundationRuntime().unload(id);
      throw new Error('The profile changed while the toy demo was loading, so it was not kept.');
    }
    const loaded = { id, manifest, info, label: modelLabel(manifest) };
    useFoundationStore.getState().add(loaded);
    models.push(loaded);
  }
  return { models, images: data.images, labels: data.labels };
}
