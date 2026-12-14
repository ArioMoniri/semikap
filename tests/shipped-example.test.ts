/**
 * The radiology example that ships with the app (lib/fs/shipped-example.ts,
 * issues #140 and #143): a real, public image, described in one place.
 *
 *  - the descriptor matches the file in the repository;
 *  - the file carries no patient name, id or birth date (NIfTI has no such
 *    fields; its free-text fields are empty or name the public source);
 *  - the numbers the Playwright specs expect (e2e/fixtures/example-ct.ts) are
 *    recomputed here from the file with the app's own reader.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { EXAMPLE_CT } from '../e2e/fixtures/example-ct';
import { SHIPPED_EXAMPLE, exampleHint } from '../src/lib/fs/shipped-example';
import { EXAMPLES } from '../src/lib/fs/examples';
import { formatMl, mlDecimals } from '../src/lib/export/stats';
import { parseManifest } from '../src/lib/inference/manifest';
import { affineSpacing } from '../src/lib/inference/orientation';
import { preparePreprocessing } from '../src/lib/inference/preprocess';
import { guessModality } from '../src/lib/ohif/nifti-to-dicom';
import { readNifti } from '../src/lib/ohif/volume-readers';

const FILE = EXAMPLE_CT.repoPath;
const gz = new Uint8Array(readFileSync(FILE));
const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

describe('shipped example: one descriptor', () => {
  it('names a file of this repository, with its real size', () => {
    expect(FILE.endsWith(`/${SHIPPED_EXAMPLE.fileName}`)).toBe(true);
    expect(SHIPPED_EXAMPLE.bytes).toBe(gz.byteLength);
    expect(SHIPPED_EXAMPLE.fileName).toBe(EXAMPLE_CT.fileName);
    expect(SHIPPED_EXAMPLE.name).toBe(EXAMPLE_CT.rowName);
    expect(exampleHint(SHIPPED_EXAMPLE.id)).toBe(`example:${SHIPPED_EXAMPLE.id}`);
  });

  it('is the first row of Open › Examples and needs no download', () => {
    expect(EXAMPLES[0]).toMatchObject({ id: SHIPPED_EXAMPLE.id, image: { kind: 'shipped' }, model: { kind: 'shipped' }, files: [] });
  });

  it('carries the credit CC BY asks for, word for word as examples/real/SOURCES.json gives it', () => {
    const sources = JSON.parse(readFileSync('examples/real/SOURCES.json', 'utf8')) as {
      images: Array<{ file: string; license: { short_name: string }; attribution: { text: string; short_text: string; no_endorsement: string } }>;
    };
    const src = sources.images.find((i) => i.file === SHIPPED_EXAMPLE.fileName)!;
    expect(src.license.short_name).toBe('CC BY 4.0');
    // The short line is the row's one line: what it is, the source, the licence, and that it was changed.
    expect(SHIPPED_EXAMPLE.summary).toBe(src.attribution.short_text);
    expect(SHIPPED_EXAMPLE.summary.length).toBeLessThanOrEqual(120);
    expect(SHIPPED_EXAMPLE.summary).toContain('CC BY 4.0');
    expect(SHIPPED_EXAMPLE.summary).toContain('modified');
    expect(SHIPPED_EXAMPLE.credit).toBe(src.attribution.text);
    expect(SHIPPED_EXAMPLE.credit).toContain('https://doi.org/10.7937/TCIA.2020.NNC2-0461');
    expect(SHIPPED_EXAMPLE.credit).toContain('https://creativecommons.org/licenses/by/4.0/');
    expect(SHIPPED_EXAMPLE.credit).toContain('Changes were made');
    expect(SHIPPED_EXAMPLE.noEndorsement).toBe(src.attribution.no_endorsement);
    expect(`${SHIPPED_EXAMPLE.summary} ${SHIPPED_EXAMPLE.name}`).not.toMatch(/synthetic|phantom|made up/i);
  });

  it('pairs the image with the threshold graph of the test kit, named as an example', () => {
    const m = parseManifest(SHIPPED_EXAMPLE.model.manifest);
    expect(m.name).toBe(EXAMPLE_CT.model.name);
    expect(m.sha256).toBe(sha256(new Uint8Array(readFileSync('examples/threshold_seg.onnx'))));
    expect(m.output.labels).toEqual({ 0: 'background', 1: EXAMPLE_CT.model.label });
    expect(SHIPPED_EXAMPLE.model.helper.length).toBeLessThanOrEqual(120);
    expect(SHIPPED_EXAMPLE.model.helper).toContain('Not a clinical model');
  });
});

describe('shipped example: the file carries no patient details', () => {
  const nii = new Uint8Array(gunzipSync(gz));
  const view = new DataView(nii.buffer, nii.byteOffset, nii.byteLength);
  const text = (from: number, len: number) => new TextDecoder('latin1').decode(nii.subarray(from, from + len)).replace(/\0+$/, '');

  it('is a NIfTI-1 file with a plain 348-byte header and no extension block', () => {
    expect(view.getInt32(0, true)).toBe(348);
    expect(text(344, 4)).toBe('n+1');
    // vox_offset 352: the voxels follow the header directly, so there is no
    // extension (where a converter could have kept DICOM tags).
    expect(view.getFloat32(108, true)).toBe(352);
    expect([...nii.subarray(348, 352)]).toEqual([0, 0, 0, 0]);
  });

  it('has empty free-text fields, except a description that names the public source', () => {
    // NIfTI-1 has no patient name, id or birth date. These are all the
    // fields that can hold free text.
    const fields = {
      data_type: text(4, 10),
      db_name: text(14, 18),
      descrip: text(148, 80),
      aux_file: text(228, 24),
      intent_name: text(328, 16),
    };
    expect(fields).toEqual({
      data_type: '',
      db_name: '',
      descrip: 'CT chest, IDC Lung-PET-CT-Dx, CC BY 4.0, modified',
      aux_file: '',
      intent_name: '',
    });
  });

  it('holds nothing but the header and the voxels', () => {
    const dims = [1, 2, 3].map((i) => view.getInt16(40 + 2 * i, true));
    expect(dims).toEqual([...EXAMPLE_CT.dims]);
    expect(view.getInt16(70, true)).toBe(4); // signed 16-bit: Hounsfield units
    expect(nii.byteLength).toBe(352 + 2 * dims[0]! * dims[1]! * dims[2]!);
  });
});

describe('shipped example: the numbers the specs expect', () => {
  // Read once, and allow for a busy machine.
  const read = readNifti(gz);

  it('opens as a CT on the stated grid', async () => {
    const vol = await read;
    expect(vol.dims).toEqual([...EXAMPLE_CT.dims]);
    expect(guessModality(vol.voxels, SHIPPED_EXAMPLE.fileName)).toBe('CT');
    expect(affineSpacing(vol.affineRas)).toEqual([...EXAMPLE_CT.spacing]);
    expect(EXAMPLE_CT.dimsText).toBe(EXAMPLE_CT.dims.join(' × '));
  }, 60_000);

  it('the example model runs on the image grid as it is and marks the 89,644 voxels over 150 HU, 776.73 mL', async () => {
    const vol = await read;
    const manifest = parseManifest(SHIPPED_EXAMPLE.model.manifest);
    // The settings the coordinator of #143 named: the image's own spacing, a 150 HU cut, and a
    // patch no taller than the 41 slices (issue #148: a patch larger than the volume goes wrong).
    expect(manifest.spacing).toEqual([1.316406, 1.316406, 5]);
    expect(manifest.normalization).toEqual({ type: 'window', level: 150, width: 100 });
    expect(manifest.inference).toMatchObject({ type: 'sliding_window', patch: [64, 64, 32] });
    for (let a = 0; a < 3; a++) expect(manifest.inference.patch[a]!).toBeLessThanOrEqual(EXAMPLE_CT.dims[a]!);
    const input = preparePreprocessing(vol.voxels, [...vol.dims] as [number, number, number], [...EXAMPLE_CT.spacing], manifest);
    // No resampling: the model sees the voxels of the file.
    expect(input.dims).toEqual([...EXAMPLE_CT.dims]);
    // The graph labels input > 0.5 (tests/example-phantom.test.ts): over 150 HU with this window.
    let marked = 0;
    for (let i = 0; i < input.data.length; i++) if (input.data[i]! > 0.5) marked++;
    let over150 = 0;
    for (let i = 0; i < vol.voxels.length; i++) if (vol.voxels[i]! > 150) over150++;
    expect(marked).toBe(over150);
    expect(marked).toBe(EXAMPLE_CT.model.voxels);
    expect(marked.toLocaleString('en-US')).toBe(EXAMPLE_CT.model.voxelsText);
    const ml = (marked * EXAMPLE_CT.spacing[0] * EXAMPLE_CT.spacing[1] * EXAMPLE_CT.spacing[2]) / 1000;
    expect(ml).toBeCloseTo(EXAMPLE_CT.model.volumeMl, 2);
    expect(EXAMPLE_CT.model.volumeText).toBe(`${ml.toFixed(2)} mL`);
    // What Export's "Label volumes" table shows for it.
    expect(formatMl(ml, mlDecimals([ml]))).toBe(EXAMPLE_CT.model.volumeCell);
    // A sensible share of the image: bone and contrast, not the whole chest.
    expect(marked / input.data.length).toBeGreaterThan(0.02);
    expect(marked / input.data.length).toBeLessThan(0.08);
  }, 60_000);
});
