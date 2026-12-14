/**
 * Ensemble manifests (ported from v0.16.2, commit 3caeff8, with logit-mean from 8df696b; issue
 * #192, slice S8). The manifest is the one the export workflow published for the 5-fold nnU-Net
 * (nnunet_liver_lits_ens5.json), with its real member SHA-256 values; the run digests are the ones
 * the Python exporter wrote into the release index (zenodo-models-index.json, `ensembles[0]`).
 */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { ensembleDigestInput, ensembleMemberFile, ensembleRunName, parseManifest } from '../src/lib/inference/manifest';

const IDS = ['nnunet_liver_lits', 'nnunet_liver_lits_f1', 'nnunet_liver_lits_f2', 'nnunet_liver_lits_f3', 'nnunet_liver_lits_f4'];
const SHAS = [
  '803176c487041d9186f757e9f3b660d428a158a44a1d2207fe5c182643efe5e7',
  '1843c1a706bae45b16401997f40569148a2e6f5773275a589aa326db694cf292',
  '03494e90147f71e3872fda193bb449c14b9d7c9ba85a348e4ba218d9a80e3779',
  '2a55510b270785fb55047cde3453fbad3b93eb79dee1ac6f46afb32538414044',
  '6c1b84c2d0c8d02f9ce01172b6d3d5b5b596076b11ee8f190852265ee3a1c59d',
];
/** From the release index, computed by scripts/zenodo/export_onnx.py on the old line. */
const PY_DIGEST_MIRROR = '6ef01766ec11e531fb4332e78cb95c6f93a3093c9902fd676c57f52433baf34b';
const PY_DIGEST_PLAIN = '91c76beb2ca89dfe5665dde305115a8cd6a48844330755324ffc948cb1211f05';

function ens5(overrides: Record<string, unknown> = {}) {
  return {
    name: 'nnU-Net v2 Liver+Lesion 5-fold ensemble',
    version: '1.0.0',
    license: 'CC-BY-4.0',
    modality: 'CT',
    spacing: [0.767578125, 0.767578125, 1.0],
    orientation: 'RAS',
    normalization: { type: 'zscore_volume' },
    inference: { type: 'sliding_window', patch: [128, 128, 128], overlap: 0.5 },
    output: { type: 'segmentation', labels: { '0': 'background', '8': 'liver', '9': 'tumor' } },
    preferredEP: 'auto',
    ensemble: {
      members: IDS.map((id, i) => ({ id, file: `${id}.onnx`, sha256: SHAS[i] })),
      aggregation: 'logit-mean',
      tta: 'mirror',
      ...overrides,
    },
  };
}

const sha256 = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

describe('ensemble manifests', () => {
  it("parses the exporter's nnunet_liver_lits_ens5.json", () => {
    const m = parseManifest(ens5());
    expect(m.ensemble?.members.map((x) => x.id)).toEqual(IDS);
    expect(m.ensemble?.members.map((x) => x.sha256)).toEqual(SHAS);
    expect(m.ensemble?.aggregation).toBe('logit-mean');
    expect(m.ensemble?.tta).toBe('mirror');
    expect(m.sha256).toBeUndefined();
    expect(ensembleMemberFile(m.ensemble!.members[1]!)).toBe('nnunet_liver_lits_f1.onnx');
    expect(ensembleMemberFile({ id: 'a', sha256: SHAS[0]! })).toBe('a.onnx');
  });

  it('keeps softmax-mean, and an ensemble without TTA', () => {
    expect(parseManifest(ens5({ aggregation: 'softmax-mean' })).ensemble?.aggregation).toBe('softmax-mean');
    expect(parseManifest(ens5({ tta: undefined })).ensemble?.tta).toBeUndefined();
    expect(parseManifest(ens5({ tta: null })).ensemble?.tta).toBeUndefined();
  });

  it('a single-model manifest has no ensemble block', () => {
    const { ensemble: _e, ...single } = ens5();
    expect(parseManifest({ ...single, sha256: SHAS[0] }).ensemble).toBeUndefined();
  });

  it('refuses path-like ids and files, bad SHA-256, repeats and unknown aggregation or TTA', () => {
    const bad = (members: unknown) => () => parseManifest(ens5({ members }));
    expect(bad([{ id: '../x', sha256: SHAS[0] }])).toThrow(/plain model id/);
    expect(bad([{ id: 'a', file: '../a.onnx', sha256: SHAS[0] }])).toThrow(/file/);
    expect(bad([{ id: 'a', file: 'a.bin', sha256: SHAS[0] }])).toThrow(/file/);
    expect(bad([{ id: 'a', sha256: 'abc' }])).toThrow(/64 hex/);
    expect(bad([{ id: 'a', sha256: SHAS[0] }, { id: 'a', sha256: SHAS[1] }])).toThrow(/unique/);
    expect(bad([])).toThrow(/non-empty/);
    expect(bad('x')).toThrow(/non-empty/);
    expect(() => parseManifest(ens5({ aggregation: 'vote' }))).toThrow(/aggregation/);
    expect(() => parseManifest(ens5({ tta: 'flip-x' }))).toThrow(/tta/);
    expect(() => parseManifest({ ...ens5(), ensemble: 3 })).toThrow(/ensemble/);
  });

  it('refuses an ensemble that is not run with a sliding window', () => {
    expect(() => parseManifest({ ...ens5(), inference: { type: 'whole' } })).toThrow(/sliding_window/);
  });

  it('member SHA-256 values are kept lower case', () => {
    const m = parseManifest(ens5({ members: [{ id: 'a', sha256: SHAS[0]!.toUpperCase() }] }));
    expect(m.ensemble?.members[0]?.sha256).toBe(SHAS[0]);
  });

  it('the run digest is the one the Python exporter published, with and without mirror TTA', () => {
    const spec = parseManifest(ens5()).ensemble!;
    expect(ensembleDigestInput(spec, false)).toBe(SHAS.join('\n'));
    expect(ensembleDigestInput(spec, true)).toBe(`${SHAS.join('\n')}\ntta=mirror`);
    expect(sha256(ensembleDigestInput(spec))).toBe(PY_DIGEST_MIRROR);
    expect(sha256(ensembleDigestInput(spec, false))).toBe(PY_DIGEST_PLAIN);
  });

  it('names a TTA run apart from a plain one', () => {
    const m = parseManifest(ens5());
    expect(ensembleRunName(m, true)).toBe('nnU-Net v2 Liver+Lesion 5-fold ensemble (+mirror TTA)');
    expect(ensembleRunName(m, false)).toBe('nnU-Net v2 Liver+Lesion 5-fold ensemble');
  });
});
