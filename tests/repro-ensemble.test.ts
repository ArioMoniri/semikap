/**
 * Review › Export › Run details (the reproducibility bundle, src/lib/export/repro.ts) for an
 * ensemble (issue #192, slice S8): the bundle names the run identity (the ensemble digest,
 * with the TTA marker when mirror TTA ran), says whether TTA ran, and lists every member's
 * SHA-256, so a run is repeated the same way. One network keeps its file's SHA-256, and fold 0
 * alone never shares a bundle hash with the ensemble it is member 1 of.
 *
 * The member "networks" are MADE UP bytes; the result is a made-up 2 × 2 × 1 mask.
 */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { buildReproducibilityBundle } from '../src/lib/export/repro';
import { parseManifest } from '../src/lib/inference/manifest';
import type { Bytes, RunResult } from '../src/types';

const sha = (b: Uint8Array | string) => createHash('sha256').update(b).digest('hex');
const nets = [new Uint8Array([1, 2, 3]), new Uint8Array([4, 5, 6])] as Bytes[];
const netSha = nets.map(sha);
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
const single = parseManifest(base);
const ensemble = parseManifest({
  ...base,
  ensemble: { members: netSha.map((s, i) => ({ id: `fold${i}`, sha256: s })), aggregation: 'logit-mean', tta: 'mirror' },
});
const result: RunResult = { mask: new Uint8Array(4) as Bytes, dims: [2, 2, 1], spacing: [1, 1, 1], origin: [0, 0, 0], labelCounts: { 0: 4 }, elapsedMs: 1 };
const common = { inputFileName: 'x.nii.gz', inputBytes: new Uint8Array([9]) as Bytes, result, provider: 'wasm', attempted: ['wasm'], startedAt: '2026-12-14T00:00:00Z', appVersion: 't' };

describe('reproducibility bundle of an ensemble run', () => {
  it('one network: its file’s SHA-256, no ensemble section', async () => {
    const b = await buildReproducibilityBundle({ ...common, modelManifest: single, modelBytes: nets[0]! });
    expect(b.model.sha256).toBe(netSha[0]);
    expect(b.model).not.toHaveProperty('ensemble');
  });

  it('with mirror TTA: the run identity, TTA on, and every member', async () => {
    const b = await buildReproducibilityBundle({ ...common, modelManifest: ensemble, modelBytes: nets[0]!, members: nets, tta: true });
    expect(b.model.sha256).toBe(sha(`${netSha.join('\n')}\ntta=mirror`));
    expect(b.model.name).toBe('Toy (+mirror TTA)');
    expect(b.model.ensemble).toEqual({
      aggregation: 'logit-mean',
      tta: true,
      members: [
        { id: 'fold0', sha256: netSha[0] },
        { id: 'fold1', sha256: netSha[1] },
      ],
    });
  });

  it('without TTA: the plain digest, and TTA off, so a re-run does not apply it', async () => {
    const b = await buildReproducibilityBundle({ ...common, modelManifest: ensemble, modelBytes: nets[0]!, members: nets, tta: false });
    expect(b.model.sha256).toBe(sha(netSha.join('\n')));
    expect(b.model.name).toBe('Toy');
    expect(b.model.ensemble?.tta).toBe(false);
  });

  it('fold 0 alone and the ensemble never share a bundle model hash', async () => {
    const fold0 = await buildReproducibilityBundle({ ...common, modelManifest: single, modelBytes: nets[0]! });
    for (const tta of [true, false]) {
      const ens = await buildReproducibilityBundle({ ...common, modelManifest: ensemble, modelBytes: nets[0]!, members: nets, tta });
      expect(ens.model.sha256).not.toBe(fold0.model.sha256);
    }
  });

  it('member files that are not the manifest’s are refused: the bundle would name another model', async () => {
    await expect(
      buildReproducibilityBundle({ ...common, modelManifest: ensemble, modelBytes: nets[0]!, members: [nets[1]!, nets[0]!], tta: true })
    ).rejects.toThrow('Ensemble member 1 does not match the SHA-256 in its manifest.');
    await expect(buildReproducibilityBundle({ ...common, modelManifest: ensemble, modelBytes: nets[0]!, tta: true })).rejects.toThrow(
      'The ensemble needs 2 member models, got 0.'
    );
  });
});
