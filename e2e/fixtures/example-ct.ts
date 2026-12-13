/**
 * What the specs expect of the radiology example that ships with the app
 * (src/lib/fs/shipped-example.ts). Kept in one place: when another study is
 * shipped, change the descriptor and these numbers, nothing else.
 *
 * The numbers are computed from the file, not read off the screen:
 * tests/shipped-example.test.ts recomputes them from examples/CT_AVM.nii.gz
 * with the app's own reader and the example model's settings.
 */
export const EXAMPLE_CT = {
  /** File name, as the top bar and recent files show it. */
  fileName: 'CT_AVM.nii.gz',
  /** Row title in Open › Examples. */
  rowName: 'Head CT angiogram',
  /** Path in the repository (specs that drop it as a local file read it from here). */
  repoPath: 'examples/CT_AVM.nii.gz',
  /** Grid, as the status bar and the export summary write it. */
  dims: [256, 242, 154] as const,
  dimsText: '256 × 242 × 154',
  /** Voxel spacing in mm, from the NIfTI header. */
  spacing: [0.719942569732666, 0.7209135890007019, 1] as const,
  /** The example model paired with it. */
  model: {
    name: 'Example model: threshold demo',
    label: 'bright_voxels',
    /** Voxels over half of the 0 to 255 window (stored value over 127.5). */
    voxels: 157_535,
    voxelsText: '157,535',
    /** voxels × 0.719942569732666 × 0.7209135890007019 × 1 mm³. */
    volumeMl: 81.76,
    volumeText: '81.76 mL',
  },
} as const;
