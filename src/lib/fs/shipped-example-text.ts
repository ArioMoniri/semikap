/**
 * The words of the radiology example that ships inside the app: its id, its
 * names, its lines of text, its source and licence. No file is imported here.
 *
 * Kept apart from lib/fs/shipped-example.ts, which adds the image and the
 * model, because the command registry (lib/ui/commands.ts) needs the id and
 * is also loaded outside Vite: e2e/settings.spec.ts imports it in Playwright's
 * Node process, where an import of a .nii.gz is read as JavaScript and fails.
 * Anything the registry loads takes the words from here;
 * tests/commands-no-assets.test.ts walks its imports and fails if one of them
 * reaches an image, slide or model file.
 *
 * `summary` and `credit` are the short and the full attribution of
 * examples/real/SOURCES.json, word for word (tests/shipped-example.test.ts
 * compares them), and `noEndorsement` is its no-endorsement line. CC BY asks
 * for the credit to be shown where the image is offered.
 */
export const SHIPPED_EXAMPLE_TEXT = {
  /** Stable id: recent files and "Open again" name the example by it. */
  id: 'chest-ct',
  /** File name, as the top bar and recent files show it. */
  fileName: 'chest_ct.nii.gz',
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
    /** Under "Run the example model". */
    helper: 'Marks every voxel over 150 HU: bone, and vessels with contrast. Not a clinical model.',
  },
} as const;

/**
 * The short credit without its leading "Chest CT: ", for places that have
 * just named the image (the row titled "Chest CT", "The example is a chest
 * CT.").
 */
export const shippedShortCredit = (): string => {
  const { name, summary } = SHIPPED_EXAMPLE_TEXT;
  return summary.startsWith(`${name}: `) ? summary.slice(name.length + 2) : summary;
};

/** Path hint of an example's study: `example:<id>` (recent files reopen it by this). */
export const exampleHint = (id: string): string => `example:${id}`;
