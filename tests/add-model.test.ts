/**
 * The Add model sheet's automatic check (PR 13): files chosen in any order
 * are told apart (Radiology manifest, Pathology manifest, foundation
 * manifest), the ONNX check runs before anything is saved, and the result is
 * said in plain lines.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { checkFailed, checkModelFiles, chosenFiles, mergeChosen } from '../src/lib/registry/add-model';
import { parseFoundationManifest } from '../src/lib/foundation/manifest';

const file = (path: string, name = path.split('/').pop()!) => new File([readFileSync(path)], name);
const text = (name: string, body: unknown) => new File([JSON.stringify(body)], name);
const json = (p: string) => JSON.parse(readFileSync(p, 'utf8'));
const check = (files: File[]) => checkModelFiles(chosenFiles(files));

describe('checkModelFiles', () => {
  it('is empty with no files', async () => {
    expect(await check([])).toEqual({ state: 'empty' });
  });

  it('checks a Radiology model and its manifest, chosen together in any order', async () => {
    const c = await check([file('examples/threshold_seg.json'), file('examples/threshold_seg.onnx')]);
    expect(c.state).toBe('ready');
    if (c.state !== 'ready' || c.family !== 'task' || c.viewer !== 'radiology') throw new Error('not a radiology model');
    expect(c.name).toBe(json('examples/threshold_seg.json').name);
    expect(c.hash).toBe(json('examples/threshold_seg.json').sha256);
    expect(c.validation.ok).toBe(true);
    expect(checkFailed(c)).toBe(false);
    expect(c.lines.length).toBeGreaterThan(0);
    for (const l of c.lines) {
      expect(l.text.length).toBeLessThanOrEqual(120);
      expect(l.text).not.toMatch(/!/);
    }
  });

  it('refuses an ensemble manifest: its several models come from Add a model › Download', async () => {
    const ENSEMBLE = 'This is an ensemble of several models. Add it from Add a model › Download.';
    // The published 5-fold manifest with a small, untrained network of another model.
    const withOnnx = await check([file('e2e/fixtures/catalogue/nnunet_liver_lits_ens5.json'), file('tests/fixtures/onnx/ens_fold0.onnx')]);
    expect(withOnnx).toEqual({ state: 'invalid', message: ENSEMBLE });
    // The manifest alone says so too, not "now add the model file".
    expect(await check([file('e2e/fixtures/catalogue/nnunet_liver_lits_ens5.json')])).toEqual({ state: 'invalid', message: ENSEMBLE });
  });

  it('says what is missing when only one of the two is there', async () => {
    const onlyModel = await check([file('examples/threshold_seg.onnx')]);
    expect(onlyModel).toMatchObject({ state: 'incomplete' });
    expect(onlyModel.state === 'incomplete' && onlyModel.message).toMatch(/manifest/);
    const onlyManifest = await check([file('examples/threshold_seg.json')]);
    expect(onlyManifest.state === 'incomplete' && onlyManifest.message).toMatch(/\.onnx/);
  });

  it('refuses a manifest that belongs to another file', async () => {
    const c = await check([file('examples/threshold_seg.json'), file('examples/pathology/tissue_mask.onnx')]);
    expect(c.state).toBe('invalid');
    expect(c.state === 'invalid' && c.message).toMatch(/does not belong to tissue_mask\.onnx/);
  });

  it('refuses a manifest that does not parse, saying why', async () => {
    const c = await check([text('broken.json', { name: 'x' }), file('examples/threshold_seg.onnx')]);
    expect(c.state).toBe('invalid');
    expect(c.state === 'invalid' && c.message).toMatch(/^The manifest was not accepted\. broken\.json: /);
  });

  it('flags a file that is not ONNX, so the sheet asks before adding it', async () => {
    const manifest = { ...json('examples/threshold_seg.json'), sha256: undefined };
    const c = await check([text('m.json', manifest), new File([new Uint8Array([1, 2, 3, 4])], 'junk.onnx')]);
    expect(c.state).toBe('ready');
    expect(checkFailed(c)).toBe(true);
  });

  it('checks a Pathology patch model by its manifest', async () => {
    const c = await check([file('examples/pathology/tissue_mask.onnx'), file('examples/pathology/tissue_mask.json')]);
    if (c.state !== 'ready' || c.family !== 'task' || c.viewer !== 'pathology') throw new Error('not a pathology model');
    expect(c.record.manifest.name).toBe(json('examples/pathology/tissue_mask.json').name);
    expect(c.what).toMatch(/^Pathology/);
    expect(checkFailed(c)).toBe(false);
  });

  it('checks a foundation model: its manifest, its files and the ONNX check of its encoder', async () => {
    const c = await check([file('examples/foundation/toy_encoder.json'), file('examples/foundation/toy_encoder.onnx')]);
    if (c.state !== 'ready' || c.family !== 'foundation') throw new Error('not a foundation model');
    expect(c.what).toBe('Image encoder');
    expect(Object.keys(c.files)).toHaveLength(1);
    expect(c.lines.some((l) => l.tone === 'ok')).toBe(true);
  });

  it('asks for the files of a foundation model chosen elsewhere (a recommended one)', async () => {
    const manifest = parseFoundationManifest(json('examples/foundation/toy_encoder.json'));
    expect(await checkModelFiles([], manifest)).toEqual({ state: 'empty' });
    const missing = await checkModelFiles(chosenFiles([file('examples/threshold_seg.onnx', 'other.onnx')]), manifest);
    expect(missing.state).toBe('incomplete');
    expect(missing.state === 'incomplete' && missing.message).toMatch(/^Missing model files/);
  });
});

describe('mergeChosen', () => {
  it('adds files chosen one after the other, a new manifest or model replacing the old one', () => {
    const a = chosenFiles([new File(['1'], 'a.onnx')]);
    const m1 = chosenFiles([new File(['{}'], 'one.json')]);
    const m2 = chosenFiles([new File(['{}'], 'two.json')]);
    const b = chosenFiles([new File(['2'], 'b.onnx')]);
    let held = mergeChosen([], a);
    held = mergeChosen(held, m1);
    expect(held.map((f) => f.name)).toEqual(['a.onnx', 'one.json']);
    held = mergeChosen(held, m2);
    expect(held.map((f) => f.name)).toEqual(['a.onnx', 'two.json']);
    held = mergeChosen(held, b);
    expect(held.map((f) => f.name)).toEqual(['two.json', 'b.onnx']);
    // A model with its external data replaces the single model file too.
    const withData = chosenFiles([new File(['x'], 'model.onnx'), new File(['y'], 'model.onnx_data')]);
    expect(mergeChosen(held, withData).map((f) => f.name)).toEqual(['two.json', 'model.onnx', 'model.onnx_data']);
    // The same path chosen again replaces the earlier copy.
    expect(mergeChosen(held, chosenFiles([new File(['3'], 'two.json')])).map((f) => f.name)).toEqual(['b.onnx', 'two.json']);
  });
});
