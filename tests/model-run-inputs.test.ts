/**
 * What every caller of the inference worker gives it for a model (issue #192, slice S8):
 * one network, or an ensemble's members with the TTA choice, and the identity a run is
 * recorded under (an ensemble without its mirror TTA is another run than with it).
 *
 * The "networks" are MADE UP bytes: nothing runs here.
 */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { modelRunInputs, modelRunIdentity } from '../src/lib/inference/run-inputs';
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
  it('one network: its bytes and manifest, nothing else', () => {
    expect(modelRunInputs(single)).toEqual({ modelBytes: nets[0], manifest: single.manifest });
    expect(modelRunInputs(single, { tta: false })).toEqual({ modelBytes: nets[0], manifest: single.manifest });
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
