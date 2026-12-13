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
import { parseManifest } from '../src/lib/inference/manifest';
import { preparePreprocessing } from '../src/lib/inference/preprocess';
import { guessModality } from '../src/lib/ohif/nifti-to-dicom';
import { readNifti } from '../src/lib/ohif/volume-readers';

const FILE = `examples/${SHIPPED_EXAMPLE.fileName}`;
const gz = new Uint8Array(readFileSync(FILE));
const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

describe('shipped example: one descriptor', () => {
  it('names a file of this repository, with its real size', () => {
    expect(FILE).toBe(EXAMPLE_CT.repoPath);
    expect(SHIPPED_EXAMPLE.bytes).toBe(gz.byteLength);
    expect(SHIPPED_EXAMPLE.fileName).toBe(EXAMPLE_CT.fileName);
    expect(SHIPPED_EXAMPLE.name).toBe(EXAMPLE_CT.rowName);
    expect(exampleHint(SHIPPED_EXAMPLE.id)).toBe(`example:${SHIPPED_EXAMPLE.id}`);
  });

  it('is the first row of Open › Examples and needs no download', () => {
    expect(EXAMPLES[0]).toMatchObject({ id: SHIPPED_EXAMPLE.id, image: { kind: 'shipped' }, model: { kind: 'shipped' }, files: [] });
  });

  it('says what it is, where it is from and under which licence, in one line', () => {
    expect(SHIPPED_EXAMPLE.summary.length).toBeLessThanOrEqual(120);
    expect(SHIPPED_EXAMPLE.summary).toMatch(/^Real CT/);
    expect(SHIPPED_EXAMPLE.summary).toContain('niivue-demo-images');
    expect(SHIPPED_EXAMPLE.summary).toContain('BSD 2-Clause');
    expect(SHIPPED_EXAMPLE.credit).toContain('github.com/niivue/niivue-demo-images');
    expect(SHIPPED_EXAMPLE.credit).toContain('© 2022 Chris Rorden');
    // The licence the old README claimed was never the repository's.
    expect(`${SHIPPED_EXAMPLE.summary} ${SHIPPED_EXAMPLE.credit}`).not.toMatch(/CC[- ]BY/i);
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
      descrip: 'https://github.com/IbisNeuronav/PRISMDatabase',
      aux_file: '',
      intent_name: '',
    });
  });

  it('holds nothing but the header and the voxels', () => {
    const dims = [1, 2, 3].map((i) => view.getInt16(40 + 2 * i, true));
    expect(dims).toEqual([...EXAMPLE_CT.dims]);
    expect(view.getInt16(70, true)).toBe(2); // unsigned 8-bit
    expect(nii.byteLength).toBe(352 + dims[0]! * dims[1]! * dims[2]!);
  });
});

describe('shipped example: the numbers the specs expect', () => {
  // 9.5 million voxels: read once, and allow for a busy machine.
  const read = readNifti(gz);

  it('opens as a CT on the stated grid', async () => {
    const vol = await read;
    expect(vol.dims).toEqual([...EXAMPLE_CT.dims]);
    expect(guessModality(vol.voxels, SHIPPED_EXAMPLE.fileName)).toBe('CT');
    expect([vol.affineRas[0]![0], vol.affineRas[1]![1], vol.affineRas[2]![2]]).toEqual([...EXAMPLE_CT.spacing]);
    expect(EXAMPLE_CT.dimsText).toBe(EXAMPLE_CT.dims.join(' × '));
  }, 60_000);

  it('the example model runs on the image grid as it is and marks 157,535 voxels, 81.76 mL', async () => {
    const vol = await read;
    const manifest = parseManifest(SHIPPED_EXAMPLE.model.manifest);
    const input = preparePreprocessing(vol.voxels, [...vol.dims] as [number, number, number], [...EXAMPLE_CT.spacing], manifest);
    // No resampling: the model sees the voxels of the file.
    expect(input.dims).toEqual([...EXAMPLE_CT.dims]);
    // The graph labels input > 0.5 (tests/example-phantom.test.ts).
    let marked = 0;
    for (let i = 0; i < input.data.length; i++) if (input.data[i]! > 0.5) marked++;
    expect(marked).toBe(EXAMPLE_CT.model.voxels);
    expect(marked.toLocaleString('en-US')).toBe(EXAMPLE_CT.model.voxelsText);
    const ml = (marked * EXAMPLE_CT.spacing[0] * EXAMPLE_CT.spacing[1] * EXAMPLE_CT.spacing[2]) / 1000;
    expect(ml).toBeCloseTo(EXAMPLE_CT.model.volumeMl, 2);
    expect(EXAMPLE_CT.model.volumeText).toBe(`${ml.toFixed(2)} mL`);
    // A sensible share of the image, so the overlay is visible and not the whole head.
    expect(marked / input.data.length).toBeGreaterThan(0.005);
    expect(marked / input.data.length).toBeLessThan(0.05);
  }, 60_000);
});
