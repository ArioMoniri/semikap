/**
 * What every caller of the inference worker gives it for a model (issue #192, slice S8):
 * one network, or an ensemble's members with the TTA choice, and the identity a run is
 * recorded under (an ensemble without its mirror TTA is another run than with it).
 *
 * The "networks" are MADE UP bytes: nothing runs here.
 */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { modelRunInputs, modelRunIdentity, recordedRun, runModelOf, ttaFor } from '../src/lib/inference/run-inputs';
import { parseManifest } from '../src/lib/inference/manifest';
import type { Bytes } from '../src/types';

const sha = (b: Uint8Array | string) => createHash('sha256').update(b).digest('hex');
const nets = [new Uint8Array([1]), new Uint8Array([2])] as Bytes[];
const base = {
  name: 'Toy',
  version: '1.0.0',
  license: 'MIT',
  modality: 'CT',
  spacing: [1, 1, 1],
  orientation: 'RAS',
  normalization: { type: 'none' },
  inference: { type: 'sliding_window', patch: [4, 4, 4], overlap: 0.5 },
  output: { type: 'segmentation', labels: { '0': 'background', '1': 'a' } },
};
const single = { bytes: nets[0]!, hash: sha(nets[0]!), manifest: parseManifest(base) };
const spec = { members: nets.map((b, i) => ({ id: `m${i}`, sha256: sha(b) })), aggregation: 'logit-mean', tta: 'mirror' };
const ens = { bytes: nets[0]!, members: nets, hash: sha(`${sha(nets[0]!)}\n${sha(nets[1]!)}\ntta=mirror`), manifest: parseManifest({ ...base, ensemble: spec }) };

describe('modelRunInputs', () => {
  it('one network: its bytes, manifest and the Library hash as the key of its kept session (#162), nothing else', () => {
    expect(modelRunInputs(single)).toEqual({ modelBytes: nets[0], manifest: single.manifest, modelKey: single.hash });
    expect(modelRunInputs(single, { tta: false })).toEqual({ modelBytes: nets[0], manifest: single.manifest, modelKey: single.hash });
    // Without a hash, no key: the worker hashes the bytes itself.
    expect(modelRunInputs({ bytes: single.bytes, manifest: single.manifest })).toEqual({ modelBytes: nets[0], manifest: single.manifest });
  });

  it('an ensemble: its members, and the TTA choice when one is made', () => {
    expect(modelRunInputs(ens)).toEqual({ modelBytes: nets[0], manifest: ens.manifest, memberBytes: nets });
    expect(modelRunInputs(ens, { tta: false })).toEqual({ modelBytes: nets[0], manifest: ens.manifest, memberBytes: nets, ensembleTta: false });
  });
});

describe('modelRunIdentity', () => {
  it('one network: its name, version and hash', async () => {
    expect(await modelRunIdentity(single)).toEqual({ name: 'Toy', version: '1.0.0', sha256: single.hash });
  });

  it('an ensemble with its TTA: the Library identity; without: the plain digest and a plain name', async () => {
    expect(await modelRunIdentity(ens)).toEqual({ name: 'Toy (+mirror TTA)', version: '1.0.0', sha256: ens.hash });
    expect(await modelRunIdentity(ens, { tta: true })).toEqual({ name: 'Toy (+mirror TTA)', version: '1.0.0', sha256: ens.hash });
    expect(await modelRunIdentity(ens, { tta: false })).toEqual({ name: 'Toy', version: '1.0.0', sha256: sha(`${sha(nets[0]!)}\n${sha(nets[1]!)}`) });
  });
});

describe('the identity a Review run keeps, for Score, Export and Details', () => {
  const plain = sha(`${sha(nets[0]!)}\n${sha(nets[1]!)}`);

  it('is kept with the run: the run identity, the Library model it ran and, for an ensemble, whether TTA ran', async () => {
    expect(await recordedRun(ens, { tta: false })).toEqual({ name: 'Toy', version: '1.0.0', sha256: plain, modelHash: ens.hash, tta: false });
    expect(await recordedRun(ens, {})).toEqual({ name: 'Toy (+mirror TTA)', version: '1.0.0', sha256: ens.hash, modelHash: ens.hash, tta: true });
    expect(await recordedRun(single, { tta: false })).toEqual({ name: 'Toy', version: '1.0.0', sha256: single.hash, modelHash: single.hash });
  });

  it('a result scored from a run without TTA has another name and SHA-256 than one with it', async () => {
    const off = runModelOf(ens, await recordedRun(ens, { tta: false }))!;
    const on = runModelOf(ens, await recordedRun(ens, { tta: true }))!;
    expect(off.sha256).not.toBe(on.sha256);
    expect(off.name).not.toBe(on.name);
    expect(off).toEqual({ name: 'Toy', version: '1.0.0', sha256: plain });
    expect(on).toEqual({ name: 'Toy (+mirror TTA)', version: '1.0.0', sha256: ens.hash });
  });

  it('with no run of this model kept: the model as added (an ensemble with its TTA)', async () => {
    expect(runModelOf(ens, null)).toEqual({ name: 'Toy (+mirror TTA)', version: '1.0.0', sha256: ens.hash });
    // The kept run is of another model: not used.
    expect(runModelOf(single, await recordedRun(ens, { tta: false }))).toEqual({ name: 'Toy', version: '1.0.0', sha256: single.hash });
    expect(runModelOf(null, null)).toBeNull();
  });
});

describe('ttaFor: the Run switch', () => {
  const plainEnsemble = { ...ens, manifest: parseManifest({ ...base, ensemble: { ...spec, tta: undefined } }) };

  it('follows the manifest until turned off, and only for the model it was turned off for', () => {
    expect(ttaFor(null, ens)).toBe(true);
    expect(ttaFor({ hash: ens.hash, on: false }, ens)).toBe(false);
    // Another model chosen: back to that model's default.
    const other = { ...ens, hash: 'f'.repeat(64) };
    expect(ttaFor({ hash: ens.hash, on: false }, other)).toBe(true);
  });

  it('no switch for a model without mirror TTA', () => {
    expect(ttaFor(null, single)).toBeUndefined();
    expect(ttaFor({ hash: single.hash, on: true }, single)).toBeUndefined();
    expect(ttaFor(null, plainEnsemble)).toBeUndefined();
    expect(ttaFor(null, null)).toBeUndefined();
  });
});
