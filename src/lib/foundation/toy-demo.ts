/**
 * "Try with example data" for Foundation models (UX spec §8.1): a toy demo
 * that runs end to end on this device with nothing to download. Two tiny
 * made-up encoders and 24 real image patches, 8 each of lung and bone (cut
 * from the chest CT that ships with the app) and of colon tissue (cut from
 * the H&E slide that ships with it), labelled by what they show
 * (examples/foundation/SOURCES.json, scripts/build_foundation_images.py).
 * Not real foundation models: the results only show how the pages work.
 */

import manifestA from '../../../examples/foundation/toy_encoder.json';
import manifestB from '../../../examples/foundation/toy_encoder_b.json';
import { parseFoundationManifest, type FoundationManifest } from './manifest';
import { OfflineAssetsError, offlineExplanation } from '../offline/assets';
import { foundationRuntime, type Device } from './runtime';
import { modelLabel, newModelId, useFoundationStore, type LoadedFoundationModel } from './store';

/** Said next to every toy-demo result. */
export const TOY_DEMO_NOTE =
  'Toy demo: tiny made-up encoders on 24 real image patches (chest CT and colon H&E). Not real foundation models.';

/**
 * The dataset name benchmark records, reports and exports carry (it is the
 * label file's name, see toy-demo-data.ts). Model names end in "(toy demo)",
 * so a stored or exported toy result always says what it is.
 */
export const TOY_DATASET_NAME = 'Toy demo (real image patches, not real models)';
const TOY_SUFFIX = ' (toy demo)';

const FIXTURES = [manifestA, manifestB].map((m) => parseFoundationManifest(m));
const MANIFESTS = FIXTURES.map((m) => ({ ...m, name: `${m.name}${TOY_SUFFIX}` }));

/** The toy encoders as the demo loads them, named "… (toy demo)". */
export function toyDemoManifests(): FoundationManifest[] {
  return MANIFESTS;
}

/**
 * True for the toy demo encoders, as the demo loads them or as their manifests
 * in examples/foundation/ (by name, version and the encoders' "synthetic test fixture" licence).
 */
export function isToyDemo(m: FoundationManifest): boolean {
  return FIXTURES.some(
    (t) =>
      (m.name === t.name || m.name === `${t.name}${TOY_SUFFIX}`) &&
      t.version === m.version &&
      t.license.name === m.license.name,
  );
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
  const { toyDemoFiles } = await import('./toy-demo-data').catch(async (e: unknown) => {
    if (await offlineExplanation(e)) throw new OfflineAssetsError();
    throw e;
  });
  const data = toyDemoFiles();
  const owner = useFoundationStore.getState().profileId;
  const models: LoadedFoundationModel[] = [];
  for (const [i, manifest] of MANIFESTS.slice(0, count).entries()) {
    const id = newModelId(manifest);
    const path = manifest.files?.[0]?.path;
    if (!path) throw new Error('The toy demo manifest names no model file.');
    let info;
    try {
      info = await foundationRuntime().load(id, manifest, { [path]: data.encoders[i]! }, device);
    } catch (e) {
      // Offline before the model runtime was ever downloaded: say so plainly.
      if (await offlineExplanation(e)) throw new OfflineAssetsError();
      throw e;
    }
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
