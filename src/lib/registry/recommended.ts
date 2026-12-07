/**
 * Curated foundation models that run in the browser, with ready manifests and
 * licence tags. The list follows the "Recommended models" table in
 * docs/FOUNDATION_MODELS.md; every manifest goes through the same parser as a
 * user-supplied one, and the licence tags come from the same gating rules
 * (`licenseWarnings` / `licenseAttention`) the Foundation panel shows.
 *
 * Nothing is downloaded here: a picker shows the list and, on the user's click,
 * hands `manifest` to the existing Hugging Face download path.
 */

import {
  licenseAttention,
  licenseWarnings,
  parseFoundationManifest,
  type FoundationManifest,
  type LicenseInfo,
  type LicenseWarning,
} from '../foundation/manifest';

export interface RecommendedModel {
  /** Stable id, e.g. "rad-dino". */
  id: string;
  manifest: FoundationManifest;
  task: FoundationManifest['task'];
  /** Download size of the default files, MB (from the model repository). */
  sizeMb: number;
  /** One line: what it is good for. */
  note: string;
  license: LicenseInfo;
  /** Every licence warning (gated, non-commercial, no derivatives, research only …). */
  licenseWarnings: LicenseWarning[];
  /** Only the warnings that restrict use (gated, non-commercial, no derivatives): show these as badges. */
  licenseAttention: LicenseWarning[];
  /** Short tags for badges, e.g. ["Apache-2.0", "research only"]. */
  licenseTags: string[];
  /** False when the weights are gated: the user must accept terms on the hub first. */
  downloadable: boolean;
}

const RESEARCH = { nonCommercial: false, gated: false, clinicalUse: 'research-only' } as const;
const MIT = { spdx: 'MIT', name: 'MIT', ...RESEARCH };
const APACHE = { spdx: 'Apache-2.0', name: 'Apache-2.0', ...RESEARCH };
const SCHEMA = 'tamias.foundation.v1';

/** Raw manifests (validated by `parseFoundationManifest` on first use). */
const RAW: { id: string; sizeMb: number; note: string; manifest: Record<string, unknown> }[] = [
  {
    id: 'dinov2-small',
    sizeMb: 46,
    note: 'General-purpose image encoder; small and fast, a baseline for any embedding comparison.',
    manifest: {
      schema: SCHEMA,
      task: 'embedding',
      runtime: 'transformers.js',
      name: 'DINOv2 small',
      version: 'fp16',
      family: 'dino',
      license: { ...APACHE, url: 'https://huggingface.co/facebook/dinov2-small' },
      source: { hfRepo: 'onnx-community/dinov2-small-ONNX' },
      dtype: 'fp16',
      output: { pool: 'cls', dim: 384, normalize: false },
    },
  },
  {
    id: 'rad-dino',
    sizeMb: 176,
    note: 'Chest X-ray encoder (DINOv2 trained on radiographs).',
    manifest: {
      schema: SCHEMA,
      task: 'embedding',
      runtime: 'ort',
      name: 'RAD-DINO',
      version: 'fp16',
      family: 'dino',
      license: { ...MIT, url: 'https://huggingface.co/microsoft/rad-dino', notice: 'Model card restricts use to research.' },
      source: { hfRepo: 'onnx-community/rad-dino-ONNX' },
      files: [{ role: 'encoder', path: 'onnx/model_fp16.onnx', dtype: 'fp16' }],
      input: {
        kind: 'image',
        name: 'pixel_values',
        layout: 'NCHW',
        size: [518, 518],
        channels: 3,
        rescale: 1 / 255,
        mean: [0.5307, 0.5307, 0.5307],
        std: [0.2583, 0.2583, 0.2583],
      },
      output: { name: 'last_hidden_state', pool: 'cls', dim: 768, normalize: false },
    },
  },
  {
    id: 'dinov2-xray',
    sizeMb: 172,
    note: 'DINOv2 base fine-tuned on X-rays.',
    manifest: {
      schema: SCHEMA,
      task: 'embedding',
      runtime: 'transformers.js',
      name: 'DINOv2 X-ray',
      version: 'fp16',
      family: 'dino',
      license: APACHE,
      source: { hfRepo: 'onnx-community/dinov2-base-xray-224-ONNX' },
      dtype: 'fp16',
      output: { pool: 'cls', dim: 768, normalize: false },
    },
  },
  {
    id: 'biomedclip-vision',
    sizeMb: 173,
    note: 'Biomedical CLIP image tower (512-d projection), trained on PubMed figure-caption pairs.',
    manifest: {
      schema: SCHEMA,
      task: 'embedding',
      runtime: 'ort',
      name: 'BiomedCLIP (vision)',
      version: 'fp16',
      family: 'clip',
      license: { ...MIT, url: 'https://huggingface.co/microsoft/BiomedCLIP-PubMedBERT_256-vit_base_patch16_224' },
      source: { hfRepo: 'Heliosoph/biomedclip-vit-base-patch16-224-onnx' },
      files: [{ role: 'encoder', path: 'onnx/vision_model_fp16.onnx', dtype: 'fp16' }],
      input: {
        kind: 'image',
        name: 'pixel_values',
        layout: 'NCHW',
        size: [224, 224],
        channels: 3,
        rescale: 1 / 255,
        mean: [0.48145466, 0.4578275, 0.40821073],
        std: [0.26862954, 0.26130258, 0.27577711],
      },
      output: { name: 'image_embeds', pool: 'none', dim: 512, normalize: true },
    },
  },
  {
    id: 'siglip2-base',
    sizeMb: 186,
    note: 'General image-text encoder (SigLIP 2), image tower.',
    manifest: {
      schema: SCHEMA,
      task: 'embedding',
      runtime: 'transformers.js',
      name: 'SigLIP 2 base',
      version: 'fp16',
      family: 'siglip',
      license: APACHE,
      source: { hfRepo: 'onnx-community/siglip2-base-patch16-224-ONNX' },
      dtype: 'fp16',
      output: { pool: 'pooler', dim: 768, normalize: true },
    },
  },
  {
    id: 'ijepa-vith14',
    sizeMb: 358,
    note: 'I-JEPA ViT-H image encoder; non-commercial weights.',
    manifest: {
      schema: SCHEMA,
      task: 'embedding',
      runtime: 'transformers.js',
      name: 'I-JEPA ViT-H/14',
      version: 'q4f16',
      family: 'jepa',
      license: {
        spdx: 'CC-BY-NC-4.0',
        name: 'CC BY-NC 4.0',
        url: 'https://huggingface.co/facebook/ijepa_vith14_1k',
        nonCommercial: true,
        gated: false,
        clinicalUse: 'research-only',
      },
      source: { hfRepo: 'onnx-community/ijepa_vith14_1k' },
      dtype: 'q4f16',
      output: { pool: 'mean', dim: 1280, normalize: false },
    },
  },
  {
    id: 'vjepa2-vitl-encoder',
    sizeMb: 1216,
    note: 'V-JEPA 2 ViT-L video encoder on still images (each image as a 2-frame clip, 256 tokens mean-pooled). Encoder only: for latent prediction, export the predictor with scripts/vjepa2.',
    manifest: {
      schema: SCHEMA,
      task: 'embedding',
      runtime: 'ort',
      name: 'V-JEPA 2 ViT-L encoder',
      version: 'fpc2-fp32',
      family: 'jepa',
      license: {
        spdx: 'CC-BY-NC-4.0',
        name: 'CC BY-NC 4.0 (ONNX mirror)',
        url: 'https://huggingface.co/abdelstark/vjepa2-vitl-fpc2-256-onnx',
        nonCommercial: true,
        gated: false,
        clinicalUse: 'research-only',
        notice:
          "The ONNX mirror is published under CC BY-NC 4.0. Meta's original weights (facebook/vjepa2-vitl-fpc64-256) are MIT; export your own copy with scripts/vjepa2 to use them under MIT terms.",
      },
      source: { hfRepo: 'abdelstark/vjepa2-vitl-fpc2-256-onnx', revision: '8c0ddb97e7dd8b0191fb2188cd9afc1c3bb119dc' },
      files: [{ role: 'encoder', path: 'model.onnx', dtype: 'fp32', externalData: [{ path: 'model.onnx_data' }] }],
      input: {
        kind: 'image-sequence',
        name: 'pixel_values_videos',
        layout: 'NTCHW',
        frames: 2,
        tubeletSize: 2,
        size: [256, 256],
        resize: { shortestEdge: 292 },
        channels: 3,
        rescale: 1 / 255,
        mean: [0.485, 0.456, 0.406],
        std: [0.229, 0.224, 0.225],
      },
      output: { name: 'last_hidden_state', pool: 'mean', dim: 1024, normalize: false },
      maxBatch: 1,
      preferredEP: 'auto',
    },
  },
  {
    id: 'smolvlm-256m',
    sizeMb: 189,
    note: 'Small vision-language model: questions, captions and reasoning traces on one image.',
    manifest: {
      schema: SCHEMA,
      task: 'vlm',
      runtime: 'transformers.js',
      name: 'SmolVLM 256M Instruct',
      version: 'main',
      family: 'vlm',
      license: APACHE,
      source: { hfRepo: 'HuggingFaceTB/SmolVLM-256M-Instruct' },
      dtype: { vision_encoder: 'q4f16', embed_tokens: 'q4f16', decoder_model_merged: 'q4f16' },
      input: { kind: 'image', maxImages: 1 },
      prompt: { closedSuffix: 'Answer with one of the options only.' },
      generation: { maxNewTokens: 64, doSample: false },
      capabilities: ['vqa', 'caption', 'reasoning-trace'],
    },
  },
  {
    id: 'florence-2-base-ft',
    sizeMb: 275,
    note: 'Florence-2 base (fine-tuned): captions, object detection and phrase grounding from task prompts; feeds the hallucination benchmark (CHAIR, POPE).',
    manifest: {
      schema: SCHEMA,
      task: 'vlm',
      runtime: 'transformers.js',
      architecture: 'florence-2',
      name: 'Florence-2 base (ft)',
      version: 'q8',
      family: 'vlm',
      license: { ...MIT, url: 'https://huggingface.co/microsoft/Florence-2-base-ft' },
      source: { hfRepo: 'onnx-community/Florence-2-base-ft', revision: 'e88a44eaf3791a35eae0c5a47b3dbcd36e67eb6f' },
      dtype: { embed_tokens: 'q8', vision_encoder: 'q8', encoder_model: 'q8', decoder_model_merged: 'q8' },
      input: { kind: 'image', maxImages: 1 },
      generation: { maxNewTokens: 256, doSample: false },
      capabilities: ['caption', 'detection', 'grounding'],
    },
  },
];

const TAG_TEXT: Record<LicenseWarning['kind'], string> = {
  gated: 'gated',
  'non-commercial': 'non-commercial',
  'no-derivatives': 'no derivatives',
  'research-only': 'research only',
  'not-for-clinical-use': 'not for clinical use',
};

let cache: RecommendedModel[] | null = null;

/** The curated list, each manifest validated and its licence tags computed. */
export function recommendedFoundationModels(): RecommendedModel[] {
  cache ??= RAW.map(({ id, sizeMb, note, manifest: raw }) => {
    const manifest = parseFoundationManifest(raw);
    const warnings = licenseWarnings(manifest.license);
    return {
      id,
      manifest,
      task: manifest.task,
      sizeMb,
      note,
      license: manifest.license,
      licenseWarnings: warnings,
      licenseAttention: licenseAttention(manifest.license),
      licenseTags: [manifest.license.spdx ?? manifest.license.name, ...warnings.map((w) => TAG_TEXT[w.kind])],
      downloadable: !manifest.license.gated,
    };
  });
  return cache.map((m) => ({ ...m }));
}
