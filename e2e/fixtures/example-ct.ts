/**
 * What the specs expect of the radiology example that ships with the app
 * (src/lib/fs/shipped-example.ts). Kept in one place: when another study is
 * shipped, change the descriptor and these numbers, nothing else.
 *
 * The numbers are computed from the file, not read off the screen:
 * tests/shipped-example.test.ts recomputes them from
 * examples/real/chest_ct.nii.gz with the app's own reader and the example
 * model's settings (tests/real-example-ct.test.ts has the same 89,644 voxels
 * from the app's sliding-window code). Nothing here says which way up the
 * image is drawn: no spec asserts orientation (issue #150).
 */
export const EXAMPLE_CT = {
  /** File name, as the top bar and recent files show it. */
  fileName: 'chest_ct.nii.gz',
  /** Row title in Open › Examples. */
  rowName: 'Chest CT',
  /** Path in the repository (specs that drop it as a local file read it from here). */
  repoPath: 'examples/real/chest_ct.nii.gz',
  /** Grid, as the status bar and the export summary write it. */
  dims: [256, 196, 41] as const,
  dimsText: '256 × 196 × 41',
  /** Voxel spacing in mm, as the NIfTI header holds it (32-bit floats). */
  spacing: [1.3164060115814209, 1.3164060115814209, 5] as const,
  /** The example model paired with it. */
  model: {
    name: 'Example model: threshold demo',
    label: 'over_150_HU',
    /** Voxels over 150 HU. */
    voxels: 89_644,
    voxelsText: '89,644',
    /** voxels × 1.316406 × 1.316406 × 5 mm³. */
    volumeMl: 776.73,
    volumeText: '776.73 mL',
    /** As Export's "Label volumes" table writes it: one decimal from 100 mL up (lib/export/stats.ts, formatMl). */
    volumeCell: '776.7',
  },
} as const;
