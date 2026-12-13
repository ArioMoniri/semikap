/**
 * The radiology example that ships inside the app: ONE descriptor.
 *
 * To ship another study, change this file only (and the numbers the specs
 * expect, in e2e/fixtures/example-ct.ts): the image import, its names and
 * lines of text, its source and licence, and the manifest of the model paired
 * with it. Everything else (Home's "CT scan", the empty viewer's "Open the
 * example", the first row of Open › Examples, "Try with example data",
 * Settings › About, the precache entry in vite.config.ts, which takes any
 * bundled NIfTI) reads it from here.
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

export const SHIPPED_EXAMPLE = {
  /** Stable id: recent files and "Open again" name the example by it. */
  id: 'chest-ct',
  /** File name, as the top bar and recent files show it. */
  fileName: 'chest_ct.nii.gz',
  /** Same-origin asset (precached by the service worker). */
  imageUrl,
  /** Size of the file in bytes (tests/shipped-example.test.ts checks it). */
  bytes: 2_467_347,
  /** Row title in Open › Examples. */
  name: 'Chest CT',
  /**
   * The credit line, shown wherever the example is offered: what it is, where
   * it is from, its licence, and that it was changed. At most 120 characters.
   */
  summary: 'Chest CT: Lung-PET-CT-Dx (Li et al. 2020, TCIA) via NCI Imaging Data Commons, CC BY 4.0, modified.',
  /** The attribution in full (Manage downloads, Settings › About, examples/real/README.md). */
  credit:
    'Chest CT from the collection Lung-PET-CT-Dx (Li, Wang, Li, Lu, HuangFu and Wang, 2020, The Cancer Imaging ' +
    'Archive, https://doi.org/10.7937/TCIA.2020.NNC2-0461), obtained from the NCI Imaging Data Commons. Licensed ' +
    'under CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/). Changes were made: one CT series was ' +
    'converted from DICOM to NIfTI; values below -1024 HU (padding outside the round field of view) were set to ' +
    '-1024 HU; the slices were cropped to rows 56-447 of 512 (the body and the table top), 41 of the 52 slices ' +
    'were kept (the six lowest and the five highest, which include the chin, were left out), and each 2 x 2 ' +
    'in-plane block was averaged to one voxel.',
  noEndorsement:
    'The creators of the collection, The Cancer Imaging Archive and the NCI Imaging Data Commons do not endorse ' +
    'TAMIAS or this use.',
  /** The model paired with it: the threshold graph of the test kit, set for this image. */
  model: {
    fileName: 'threshold_demo.onnx',
    hint: 'example:threshold-demo',
    url: modelUrl,
    manifest: modelManifest,
    /** Under "Run the example model". */
    helper: 'Marks every voxel over 150 HU: bone, and vessels with contrast. Not a clinical model.',
  },
} as const;

/** Path hint of an example's study: `example:<id>` (recent files reopen it by this). */
export const exampleHint = (id: string): string => `example:${id}`;
