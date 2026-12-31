/**
 * Pathology model catalogue (issue #372): where each model comes from, under
 * which licence, at which resolution, and how the user gets it.
 *
 * Three ways in:
 *   - `download`  permissive models with ONNX files on huggingface.co: one
 *                 click, every file pinned by revision, size and SHA-256
 *                 (fetchPinned in ../catalogue/download.ts checks them all
 *                 before anything is kept);
 *   - `export`    models published as PyTorch weights only (patch classifiers
 *                 trained on CC0 / CC BY data, and the foundation encoders):
 *                 the user runs scripts/export_pathology_onnx.py on their own
 *                 computer, under their own Hugging Face account for gated
 *                 repositories, and adds the ONNX file it writes. Nothing is
 *                 redistributed, so licences that forbid sharing adapted
 *                 material are kept.
 *
 * Non-commercial or no-derivatives entries need the user's acceptance of the
 * licence, per profile and per revision, before they can be used
 * (catalogueLicenceGate; stored with the foundation licence acknowledgements,
 * ../foundation/license-ack.ts, under the key the loader checks).
 *
 * Every licence below was read on the date in `checked`, from the URL given:
 * the repository's model card (its `license` field and, for gated
 * repositories, the terms shown before access). Read them again before
 * changing an entry.
 */

import type { PathologyManifest } from '../../types';
import { parsePathologyManifest } from './manifest';
import type { PinnedFile } from '../catalogue/models';

export interface CatalogueLicence {
  /** SPDX identifier, or "LicenseRef-…" for a licence that has none. */
  spdx: string;
  /** As shown to the user. */
  name: string;
  /** Where the licence (or the model card stating it) was read. */
  url: string;
  /** Day it was read (YYYY-MM-DD). */
  checked: string;
  nonCommercial: boolean;
  noDerivatives: boolean;
  /** Access needs the user to accept terms on huggingface.co (and a token here). */
  gated: boolean;
  /** One line of the terms the user should know (research use, attribution …). */
  terms: string;
  /** The training data's licence, when the card names it. */
  data?: { name: string; url: string };
}

interface EntryBase {
  /** Stable id; the export preset of scripts/export_pathology_onnx.py for `export` entries. */
  id: string;
  name: string;
  version: string;
  summary: string;
  /** Hugging Face repository and the commit it was read at. */
  repo: string;
  revision: string;
  /** Microns per pixel the model expects. */
  mpp: number;
  /** Input patch, width × height in pixels. */
  patch: [number, number];
  licence: CatalogueLicence;
  citation: string;
}

/** ONNX on huggingface.co: one click. */
export interface DownloadEntry extends EntryBase {
  kind: 'download';
  role: 'patch-model';
  onnx: PinnedFile;
  /** The TAMIAS pathology manifest the file runs with (`sha256` is the pinned one). */
  manifest: PathologyManifest;
}

/** PyTorch weights only: exported by the user with scripts/export_pathology_onnx.py. */
export interface ExportEntry extends EntryBase {
  kind: 'export';
  role: 'patch-model' | 'encoder';
  /** Embedding size of an encoder. */
  dim?: number;
  /** Parameters, millions: ViT-L class (about 300 M) runs in a browser, larger ones in the desktop app. */
  paramsM: number;
  /** Name and version the export script writes into the manifest (the licence acceptance key). */
  manifestName: string;
}

export type PathologyCatalogueEntry = DownloadEntry | ExportEntry;

const CHECKED = '2026-12-31';

const NC_ND = (url: string, gated: boolean, terms: string): CatalogueLicence => ({
  spdx: 'CC-BY-NC-ND-4.0',
  name: 'CC BY-NC-ND 4.0',
  url,
  checked: CHECKED,
  nonCommercial: true,
  noDerivatives: true,
  gated,
  terms,
});

const CX_MANIFEST = parsePathologyManifest({
  name: 'CxTissueSeg tissue detection',
  version: '14d6036',
  license: 'Apache-2.0',
  sha256: '3a30565a64ebcee8fbac11eb794a534283965236d59961d08351329ed6061893',
  mpp: 40,
  patch: [512, 512],
  stride: [448, 448],
  channelOrder: 'rgb',
  // The publisher's tiling library feeds RGB / 255 with no mean or std (conflux-segmentation 0.5.0, ToFloat32).
  normalization: { type: 'minmax', min: 0, max: 1 },
  activation: 'sigmoid',
  padColor: '#ffffff',
  output: { type: 'heatmap', label: 'tissue', color: '#22c55e' },
  preferredEP: 'auto',
});

const TIA_CITATION =
  'Pocock J, Graham S, Vu QD, et al. TIAToolbox as an end-to-end library for advanced tissue image analytics. ' +
  'Communications Medicine 2, 120 (2022). doi:10.1038/s43856-022-00186-5';

export const PATHOLOGY_CATALOGUE: readonly PathologyCatalogueEntry[] = [
  {
    id: 'cx-tissue-seg',
    kind: 'download',
    role: 'patch-model',
    name: CX_MANIFEST.name,
    version: CX_MANIFEST.version,
    summary: 'Tissue or background on H&E, from a 40 µm/px thumbnail; a slide in well under a second. 14 MB.',
    repo: 'conflux-xyz/cx-tissue-seg',
    revision: '14d60366074bbd02a6adace63718cd4bf16da116',
    mpp: CX_MANIFEST.mpp,
    patch: CX_MANIFEST.patch,
    onnx: { path: 'model.onnx', sha256: CX_MANIFEST.sha256!, bytes: 14_356_344 },
    manifest: CX_MANIFEST,
    licence: {
      spdx: 'Apache-2.0',
      name: 'Apache 2.0',
      url: 'https://huggingface.co/conflux-xyz/cx-tissue-seg',
      checked: CHECKED,
      nonCommercial: false,
      noDerivatives: false,
      gated: false,
      terms: 'Permissive. Trained on TCGA slides with tissue masks released as CC0.',
      data: { name: 'CC0 1.0 (conflux-xyz/tcga-tissue-segmentation)', url: 'https://huggingface.co/datasets/conflux-xyz/tcga-tissue-segmentation' },
    },
    citation: 'CxTissueSeg, Conflux (2025), https://huggingface.co/conflux-xyz/cx-tissue-seg. Training slides: TCGA Research Network.',
  },
  {
    id: 'tia-resnet18-kather100k',
    kind: 'export',
    role: 'patch-model',
    name: 'ResNet-18 colorectal tissue classes (TIAToolbox, Kather100K)',
    manifestName: 'ResNet-18 colorectal tissue classes (TIAToolbox, Kather100K)',
    version: 'tiatoolbox-kather100k',
    summary: 'Nine colorectal tissue classes per 224 px patch at 0.5 µm/px; the export also writes its 512-d features as an encoder. 45 MB.',
    repo: '1aurent/resnet18.tiatoolbox-kather100k',
    revision: '3f6da3605ce396dcd5f5f9e84bd418a20d98dda1',
    mpp: 0.5,
    patch: [224, 224],
    paramsM: 11.2,
    licence: {
      spdx: 'CC-BY-4.0',
      name: 'CC BY 4.0',
      url: 'https://huggingface.co/1aurent/resnet18.tiatoolbox-kather100k',
      checked: CHECKED,
      nonCommercial: false,
      noDerivatives: false,
      gated: false,
      terms: 'Permissive with attribution (TIAToolbox lists Kather100K models as CC BY 4.0).',
      data: { name: 'NCT-CRC-HE-100K, CC BY 4.0', url: 'https://zenodo.org/records/1214456' },
    },
    citation: TIA_CITATION,
  },
  {
    id: 'tia-resnet18-pcam',
    kind: 'export',
    role: 'patch-model',
    name: 'ResNet-18 lymph node metastasis (TIAToolbox, PCam)',
    manifestName: 'ResNet-18 lymph node metastasis (TIAToolbox, PCam)',
    version: 'tiatoolbox-pcam',
    summary: 'Normal or tumour per 96 px patch at 1 µm/px, trained on PatchCamelyon. 45 MB.',
    repo: '1aurent/resnet18.tiatoolbox-pcam',
    revision: '6dc70bb7982717eb6c6d3b0ba1dbd9109d7308ae',
    mpp: 1.0,
    patch: [96, 96],
    paramsM: 11.2,
    licence: {
      spdx: 'CC0-1.0',
      name: 'CC0 1.0',
      url: 'https://huggingface.co/1aurent/resnet18.tiatoolbox-pcam',
      checked: CHECKED,
      nonCommercial: false,
      noDerivatives: false,
      gated: false,
      terms: 'Public domain dedication (TIAToolbox lists PCam models as CC0).',
      data: { name: 'PatchCamelyon, CC0 1.0', url: 'https://github.com/basveeling/pcam' },
    },
    citation: TIA_CITATION,
  },
  {
    id: 'h-optimus-0',
    kind: 'export',
    role: 'encoder',
    name: 'H-optimus-0',
    manifestName: 'H-optimus-0 features',
    version: 'c0891d9',
    summary: 'ViT-g/14 pathology encoder, 1536-d, 224 px at 0.5 µm/px. About 4.5 GB: the desktop app, or fp16 in a browser.',
    repo: 'bioptimus/H-optimus-0',
    revision: 'c0891d98f28e4c6554bae192a6ddd71751e0c03b',
    mpp: 0.5,
    patch: [224, 224],
    dim: 1536,
    paramsM: 1100,
    licence: {
      spdx: 'Apache-2.0',
      name: 'Apache 2.0',
      url: 'https://huggingface.co/bioptimus/H-optimus-0',
      checked: CHECKED,
      nonCommercial: false,
      noDerivatives: false,
      gated: true,
      terms: 'Gated: accept the terms on huggingface.co. Not reviewed by any regulator; healthcare use needs its own regulatory work.',
    },
    citation: 'Saillard C, et al. H-optimus-0. Bioptimus (2024), https://github.com/bioptimus/releases',
  },
  {
    id: 'uni',
    kind: 'export',
    role: 'encoder',
    name: 'UNI',
    manifestName: 'UNI features',
    version: 'b55a5ec',
    summary: 'ViT-L/16 pathology encoder, 1024-d, 224 px at 0.5 µm/px. About 1.2 GB: fits a browser.',
    repo: 'MahmoodLab/UNI',
    revision: 'b55a5ec6cade1a39edfe6534189a9b8ca7a022f0',
    mpp: 0.5,
    patch: [224, 224],
    dim: 1024,
    paramsM: 304,
    licence: NC_ND(
      'https://huggingface.co/MahmoodLab/UNI',
      true,
      'Non-commercial academic research only, with attribution; derivatives (including models trained on its outputs) may not be used commercially. Your Hugging Face email must match your institution.'
    ),
    citation: 'Chen RJ, et al. Towards a general-purpose foundation model for computational pathology. Nature Medicine 30, 850-862 (2024).',
  },
  {
    id: 'uni2-h',
    kind: 'export',
    role: 'encoder',
    name: 'UNI2-h',
    manifestName: 'UNI2-h features',
    version: 'd517a8d',
    summary: 'ViT-H/14 pathology encoder, 1536-d, 224 px at 0.5 µm/px. About 2.7 GB: the desktop app.',
    repo: 'MahmoodLab/UNI2-h',
    revision: 'd517a8dd47902dd7c308b3c36f63bce47e7b9a43',
    mpp: 0.5,
    patch: [224, 224],
    dim: 1536,
    paramsM: 681,
    licence: NC_ND(
      'https://huggingface.co/MahmoodLab/UNI2-h',
      true,
      'Non-commercial academic research only, with attribution; no commercial use of the model or of models trained on its outputs.'
    ),
    citation: 'Chen RJ, et al. Towards a general-purpose foundation model for computational pathology. Nature Medicine 30, 850-862 (2024).',
  },
  {
    id: 'virchow2',
    kind: 'export',
    role: 'encoder',
    name: 'Virchow2',
    manifestName: 'Virchow2 features',
    version: '3158645',
    summary: 'ViT-H/14 pathology encoder, 2560-d (class token and mean patch token), 224 px at 0.5 µm/px. About 2.5 GB: the desktop app.',
    repo: 'paige-ai/Virchow2',
    revision: '3158645804b69e3f3bc4439d4116edddf0840a72',
    mpp: 0.5,
    patch: [224, 224],
    dim: 2560,
    paramsM: 632,
    licence: NC_ND(
      'https://huggingface.co/paige-ai/Virchow2',
      true,
      'Non-commercial academic research only, with attribution; no commercial use of the model or its derivatives. Not for diagnosis.'
    ),
    citation: 'Zimmermann E, et al. Virchow2: Scaling self-supervised mixed magnification models in pathology. arXiv:2408.00738 (2024).',
  },
];

export function catalogueEntry(id: string): PathologyCatalogueEntry | undefined {
  return PATHOLOGY_CATALOGUE.find((e) => e.id === id);
}

/** Whether the user must accept the licence before using the model. */
export function needsAcceptance(e: Pick<PathologyCatalogueEntry, 'licence'>): boolean {
  return e.licence.nonCommercial || e.licence.noDerivatives;
}

/**
 * The key a licence acceptance is stored under: the one the foundation loader
 * checks for the manifest the export script writes ("<name>@<version>",
 * license-ack.ts `licenseAckKey` for a manifest without a source), so one
 * acceptance covers the catalogue and loading the exported file.
 */
export function acceptanceKey(e: PathologyCatalogueEntry): string {
  return e.kind === 'export' ? `${e.manifestName}@${e.version}` : `${e.name}@${e.version}`;
}

export interface CatalogueGate {
  needsAcceptance: boolean;
  accepted: boolean;
  /** One-click download (a `download` entry whose licence is accepted or needs none). */
  canDownload: boolean;
  /** The export command may be shown. */
  canExport: boolean;
}

export function catalogueLicenceGate(e: PathologyCatalogueEntry, accepted: readonly string[]): CatalogueGate {
  const need = needsAcceptance(e);
  const ok = !need || accepted.includes(acceptanceKey(e));
  return { needsAcceptance: need, accepted: ok && need, canDownload: e.kind === 'download' && ok, canExport: e.kind === 'export' && ok };
}

/** The command that exports an `export` entry on the user's computer. */
export function exportCommand(e: ExportEntry): string {
  const token = e.licence.gated ? 'HF_TOKEN=<your token> ' : '';
  return `${token}python scripts/export_pathology_onnx.py --preset ${e.id} --out ./tamias-models`;
}

/** Where an encoder of this size runs well. */
export function whereItRuns(e: ExportEntry): string {
  return e.paramsM <= 350 ? 'browser or desktop' : 'desktop app (or fp16 in a browser)';
}
