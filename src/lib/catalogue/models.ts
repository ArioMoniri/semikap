/**
 * Model catalogue: published segmentation models the app can download and add to Library
 * in one step (ported from v0.16.2's src/lib/catalog/catalog.ts; issue #192, slice S8).
 *
 * The original checkpoints are PyTorch weights on Zenodo, which a browser cannot run. The
 * export workflow of the v0.16.2 line converted each to ONNX with a parity check and
 * published the ONNX files and their manifests (release zenodo-models-v1), mirrored byte for
 * byte to a Hugging Face repository. The app downloads from that mirror only: huggingface.co
 * and its storage hosts are already allowed by both Content-Security-Policies; the GitHub
 * release and Zenodo are not, and are named here as provenance only.
 *
 * Every file is pinned by SHA-256 and size, and the repository by revision, so a download is
 * checked before anything is kept or loaded (./download.ts), whoever serves it.
 *
 * Left out, for now:
 *   - LightningMedSeg3D (Zenodo 21037952): the redistribution of its exports waits on an owner
 *     decision (weights CC-BY-4.0, code AGPL-3.0; #192, owner decision 3);
 *   - the per-user mirror account and token of v0.16.2 (5d7d9af): no per-person settings;
 *   - catalogue datasets and batch runs (#192, S9).
 */

import { hfResolveUrl } from '../foundation/hub';
import type { EnsembleAggregation } from '../../types';

/** A file of the catalogue: its name in the repository, SHA-256 (lower-case hex) and size in bytes. */
export interface PinnedFile {
  path: string;
  sha256: string;
  bytes: number;
}

interface CatalogueBase {
  /** Stable id (the export workflow's model id). */
  id: string;
  name: string;
  /** One line: what it segments and how it runs. */
  summary: string;
  /** Hugging Face repository and the revision (commit) every file is read at. */
  repo: string;
  revision: string;
  /** The TAMIAS manifest (.json). */
  manifest: PinnedFile;
  license: string;
  citation: string;
  doi: string;
  /** Where the original weights are published (shown, never fetched). */
  sourceUrl: string;
  codeUrl: string;
  intendedUse: string;
  limitations: string;
}

export interface CatalogueSingle extends CatalogueBase {
  kind: 'single';
  onnx: PinnedFile;
}

export interface CatalogueEnsemble extends CatalogueBase {
  kind: 'ensemble';
  /** Member networks, in the manifest's member order. */
  members: PinnedFile[];
  aggregation: EnsembleAggregation;
  tta: 'mirror' | null;
  /**
   * The run's identity as the export workflow published it (results store it as the
   * model's SHA-256): SHA-256 over the member SHA-256 values, with and without mirror TTA
   * (src/lib/inference/manifest.ts `ensembleDigestInput`).
   */
  runSha256: { mirror: string; plain: string };
}

export type CatalogueModel = CatalogueSingle | CatalogueEnsemble;

const REPO = 'Aralario/tamias-zenodo-liver-models';
/** The mirror's commit holding the zenodo-models-v1 files. */
const REVISION = '598a7a5b680f730105c6e74c5f53f58a77b53c6e';

const NNUNET_BYTES = 124_809_221;
const fold = (id: string, sha256: string): PinnedFile => ({ path: `${id}.onnx`, sha256, bytes: NNUNET_BYTES });
const FOLDS: PinnedFile[] = [
  fold('nnunet_liver_lits', '803176c487041d9186f757e9f3b660d428a158a44a1d2207fe5c182643efe5e7'),
  fold('nnunet_liver_lits_f1', '1843c1a706bae45b16401997f40569148a2e6f5773275a589aa326db694cf292'),
  fold('nnunet_liver_lits_f2', '03494e90147f71e3872fda193bb449c14b9d7c9ba85a348e4ba218d9a80e3779'),
  fold('nnunet_liver_lits_f3', '2a55510b270785fb55047cde3453fbad3b93eb79dee1ac6f46afb32538414044'),
  fold('nnunet_liver_lits_f4', '6c1b84c2d0c8d02f9ce01172b6d3d5b5b596076b11ee8f190852265ee3a1c59d'),
];

const NNUNET = {
  repo: REPO,
  revision: REVISION,
  license: 'CC-BY-4.0 (weights), Apache-2.0 (nnU-Net code)',
  citation:
    'Murugesan GK, Van Oss J, McCrumb D. Pretrained model for 3D semantic image segmentation of the liver and ' +
    'liver lesions from CT scan (nnU-Net v2 Dataset006_Liver). Zenodo, 2024. doi:10.5281/zenodo.11582728',
  doi: '10.5281/zenodo.11582728',
  sourceUrl: 'https://zenodo.org/records/11582728',
  codeUrl: 'https://github.com/MIC-DKFZ/nnUNet',
  intendedUse: 'Research: liver and liver lesion segmentation on abdominal CT, and comparing models.',
};

const NNUNET_LIMITS =
  'Research use only, not for diagnosis. Training data stated as LiTS 2017 (MSD Task03 imagesTr is a subset of it). ' +
  'Ten output classes (abdominal organs, liver 8, lesion 9; class 7 is unnamed). No nnU-Net post-processing.';

export const MODEL_CATALOGUE: readonly CatalogueModel[] = [
  {
    ...NNUNET,
    id: 'nnunet_liver_lits',
    kind: 'single',
    name: 'nnU-Net v2 liver and lesions, fold 0',
    summary: 'One cross-validation fold of the published model (3d_fullres). About 125 MB.',
    manifest: { path: 'nnunet_liver_lits.json', sha256: '88141244e1eae2c06673f69185efd5558a282779dd923da820ebe69e93af38dd', bytes: 1032 },
    onnx: FOLDS[0]!,
    limitations: `${NNUNET_LIMITS} One fold of five, without the ensemble.`,
  },
  {
    ...NNUNET,
    id: 'nnunet_liver_lits_ens5',
    kind: 'ensemble',
    name: 'nnU-Net v2 liver and lesions, 5-fold ensemble with mirror TTA',
    summary:
      'All five folds, averaged as nnUNetv2_predict does, on each patch and its 7 mirrored copies: ' +
      "nnU-Net's published way of running it. About 625 MB, and 40 runs per patch: slow without the desktop app.",
    manifest: { path: 'nnunet_liver_lits_ens5.json', sha256: '878259716f892637d6221827e762fef2a1d1b4adf5fa54375e3062887e48822e', bytes: 1941 },
    members: FOLDS,
    aggregation: 'logit-mean',
    tta: 'mirror',
    runSha256: {
      mirror: '6ef01766ec11e531fb4332e78cb95c6f93a3093c9902fd676c57f52433baf34b',
      plain: '91c76beb2ca89dfe5665dde305115a8cd6a48844330755324ffc948cb1211f05',
    },
    limitations: `${NNUNET_LIMITS} Each fold was exported and parity-checked on its own.`,
  },
];

export function catalogueModel(id: string): CatalogueModel | undefined {
  return MODEL_CATALOGUE.find((m) => m.id === id);
}

/** The files of a catalogue model's networks, in run order. */
export function catalogueNetworks(m: CatalogueModel): PinnedFile[] {
  return m.kind === 'single' ? [m.onnx] : m.members;
}

/** Where a catalogue file is read: the mirror at the pinned revision. */
export function catalogueFileUrl(m: Pick<CatalogueModel, 'repo' | 'revision'>, f: PinnedFile): string {
  return hfResolveUrl(m.repo, f.path, m.revision);
}

/** Bytes a full download takes: the manifest and every network. */
export function catalogueDownloadBytes(m: CatalogueModel): number {
  return m.manifest.bytes + catalogueNetworks(m).reduce((s, f) => s + f.bytes, 0);
}
