/**
 * The radiology example that ships inside the app: ONE descriptor.
 *
 * To ship another study, change this file and the words beside it
 * (lib/fs/shipped-example-text.ts), and the numbers the specs expect
 * (e2e/fixtures/example-ct.ts): the image import and the manifest of the
 * model paired with it are here; its names, lines of text, source and licence
 * are in the words file, which imports no file so that code loaded outside
 * Vite (lib/ui/commands.ts) can read them. Everything else (Home's "CT scan",
 * the empty viewer's "Open the example", the first row of Open › Examples,
 * "Try with example data", Settings › About, the precache entry in
 * vite.config.ts, which takes any bundled NIfTI) reads it from here.
 *
 * Today: examples/real/chest_ct.nii.gz, a real chest CT with contrast in
 * Hounsfield units, derived from one series of the collection Lung-PET-CT-Dx
 * (The Cancer Imaging Archive, read from the NCI Imaging Data Commons),
 * licence CC BY 4.0. CC BY asks for the credit to be shown where the image is
 * offered: `summary` and `credit` are the short and the full attribution of
 * examples/real/SOURCES.json, word for word (tests/shipped-example.test.ts
 * compares them), and `noEndorsement` is its no-endorsement line.
 */
import imageUrl from '../../../examples/real/chest_ct.nii.gz?url&no-inline';
import modelUrl from '../../../examples/threshold_seg.onnx?url&inline';
import modelManifest from '../../../examples/offline/threshold_demo_chest.json';
import { SHIPPED_EXAMPLE_TEXT, exampleHint, shippedShortCredit } from './shipped-example-text';

export const SHIPPED_EXAMPLE = {
  ...SHIPPED_EXAMPLE_TEXT,
  /** `summary` without its leading "Chest CT: ", where the image has just been named. */
  shortCredit: shippedShortCredit(),
  /** Same-origin asset (precached by the service worker). */
  imageUrl,
  /** The model paired with it: the threshold graph of the test kit, set for this image. */
  model: {
    ...SHIPPED_EXAMPLE_TEXT.model,
    url: modelUrl,
    manifest: modelManifest,
  },
} as const;

export { exampleHint };
