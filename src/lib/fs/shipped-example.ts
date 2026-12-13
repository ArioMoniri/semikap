/**
 * The radiology example that ships inside the app: ONE descriptor.
 *
 * To ship another study, change this file only (and the numbers the specs
 * expect, in e2e/fixtures/example-ct.ts): the image import, its names and
 * lines of text, its source and licence, and the manifest of the model paired
 * with it. Everything else (Home's "CT scan", the empty viewer's "Open the
 * example", the first row of Open › Examples, "Try with example data", the
 * precache entry in vite.config.ts, which takes any bundled NIfTI) reads it
 * from here.
 *
 * Today: CT_AVM.nii.gz, a real CT angiogram of the head with everything but
 * the vessels removed, from niivue-demo-images (BSD 2-Clause for that
 * repository; it names IbisNeuronav/PRISMDatabase as the origin, which states
 * no terms of its own). See examples/README.md.
 */
import imageUrl from '../../../examples/CT_AVM.nii.gz?url&no-inline';
import modelUrl from '../../../examples/threshold_seg.onnx?url&inline';
import modelManifest from '../../../examples/offline/threshold_demo_cta.json';

export const SHIPPED_EXAMPLE = {
  /** Stable id: recent files and "Open again" name the example by it. */
  id: 'head-cta',
  /** File name, as the top bar and recent files show it. */
  fileName: 'CT_AVM.nii.gz',
  /** Same-origin asset (precached by the service worker). */
  imageUrl,
  /** Size of the file in bytes (tests/shipped-example.test.ts checks it). */
  bytes: 474_370,
  /** Row title in Open › Examples. */
  name: 'Head CT angiogram',
  /** One line: what it is, where it is from, its licence. At most 120 characters. */
  summary: 'Real CT angiogram of the head, vessels only. From niivue-demo-images, BSD 2-Clause.',
  /** Source, licence and attribution in full (Manage downloads, examples/README.md). */
  credit:
    'CT_AVM.nii.gz from github.com/niivue/niivue-demo-images (BSD 2-Clause, © 2022 Chris Rorden). ' +
    'That repository names github.com/IbisNeuronav/PRISMDatabase as its origin.',
  /** The model paired with it: the threshold graph of the test kit, set for this image. */
  model: {
    fileName: 'threshold_demo.onnx',
    hint: 'example:threshold-demo',
    url: modelUrl,
    manifest: modelManifest,
    /** Under "Run the example model". */
    helper: 'Marks the brightest voxels: the larger vessels. Not a clinical model.',
  },
} as const;

/** Path hint of an example's study: `example:<id>` (recent files reopen it by this). */
export const exampleHint = (id: string): string => `example:${id}`;
