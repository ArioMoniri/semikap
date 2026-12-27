# Foundation models in TAMIAS

TAMIAS can run three kinds of foundation model locally, next to the task models
(segmentation, classification) described in [MODEL_LOADING.md](MODEL_LOADING.md):

| Task | What it does | Runtime | Examples |
|---|---|---|---|
| `embedding` | image → vector | ONNX Runtime Web (raw ONNX) or Transformers.js | DINOv2/v3, RAD-DINO, I-JEPA, SigLIP, BiomedCLIP vision tower, V-JEPA 2 encoder on still images |
| `world-model` | clip → tokens; predictor fills in masked or future tokens | ONNX Runtime Web | V-JEPA 2 encoder + predictor |
| `vlm` | image + question → text; or image + task → caption, boxes | Transformers.js | SmolVLM, Qwen-VL, Gemma 3 / MedGemma; Florence-2 |

Everything runs in the browser. Images never leave the device. Model files come from the
user's disk, or from Hugging Face only when the user presses **Download from Hugging
Face**. Downloads are kept in this browser's private storage (OPFS,
`tamias-foundation/<repo>@<revision>#<dtype>/`) and reused offline.

**Per profile.** The stored files are shared, but each profile has its own list of the
models it downloaded, and **Use stored copy** only offers those; **Remove stored copy**
deletes the files once no other profile lists them. Models stored before profiles had
their own lists belong to the Local profile. The model picked under Run, the load device,
the benchmark mode, models, k and folds are saved per profile; the last embeddings are
kept in memory for the session, per profile. Switching profile unloads every foundation
model, and deleting a profile removes its settings and the stored models only it used
(`src/lib/foundation/profile-state.ts`).

**Downloads.** Hugging Face serves `resolve/` URLs through redirects: small files to
`huggingface.co/api/resolve-cache/…`, large ones to its CDN (`us.aws.cdn.hf.co`,
`cas-bridge.xethub.hf.co`). The Content-Security-Policy (`connect-src`) therefore allows
`huggingface.co`, `*.huggingface.co`, `*.xethub.hf.co` and `*.cdn.hf.co`, and the runtime
accepts a response only when its final host is `huggingface.co`, `hf.co` or a subdomain of
either. When a redirect lands on a host the policy blocks, the error names that host
(from the `securitypolicyviolation` event). Each file is streamed straight into OPFS while
its SHA-256 is computed incrementally; on a mismatch, error or cancel the partial file is
deleted. Without OPFS the file is kept in memory for the session.

Research use only. None of these models is a medical device, and their answers are not
diagnoses.

## Where things live

| Path | Role |
|---|---|
| `src/lib/foundation/manifest.ts` | `tamias.foundation.v1` manifest types and strict parser; `parseAnyManifest` hands segmentation manifests to the existing parser |
| `src/workers/foundation.worker.ts` | Comlink worker: loads models, embeds, runs world models, generates text |
| `src/lib/foundation/engines/ort-engine.ts` | ONNX encoders and JEPA world models on the app's `onnxruntime-web` |
| `src/lib/foundation/engines/tjs-engine.ts` | Transformers.js encoders and VLMs, loaded lazily |
| `src/lib/foundation/runtime.ts` | Main thread: local file matching, explicit Hugging Face download, `FoundationRuntime` |
| `src/lib/foundation/image-source.ts` | `ImageSource`: 2D slices or RGB tiles as typed arrays, independent of the viewer |
| `src/lib/foundation/eval/*` | Metrics, benchmark orchestration, benchmark records, reasoning-trace export |
| `src/components/FoundationPanel.tsx` | Load a model, licence badge, run on the current series or a folder |
| `src/components/FoundationBenchmarkPanel.tsx` | Compare models on a labelled image set, a VQA set or a clip |
| `#/library/foundation` | Library › Foundation models, with both panels (`ModelsWorkspace.tsx`). The old `#/foundation` link still opens it |
| `examples/foundation/` | Toy ONNX models and manifests (made up, built by `scripts/build_foundation_fixtures.py`), and a 24-image labelled set and a 4-frame clip of real image patches cut from the shipped chest CT and H&E slide (built by `scripts/build_foundation_images.py`, sources in `examples/foundation/SOURCES.json`) |

### Mounting in the viewer shell

`AppShell.tsx` is not changed. To add the panels to the sidebar:

```tsx
import { FoundationPanel } from './FoundationPanel';
import { FoundationBenchmarkPanel } from './FoundationBenchmarkPanel';
import { volumeSliceSource } from '../lib/foundation/image-source';

// imageSource: the series in view as 2D slices (null when nothing is loaded)
const imageSource = volume
  ? volumeSliceSource({ label: seriesName, voxels: volume.voxels, dims: volume.dims, window: { level, width } })
  : null;

<FoundationPanel imageSource={imageSource} />
<FoundationBenchmarkPanel />
```

Both panels share loaded models through `useFoundationStore` (`src/lib/foundation/store.ts`).

## Runtimes

### ONNX Runtime Web (raw ONNX)

Encoders and world models with a full manifest (file list, input name, preprocessing,
output name) run on the same `onnxruntime-web` as the task models (see "One ONNX Runtime" below). Device
`auto` (and `webgpu`) tries WebGPU only when `navigator.gpu.requestAdapter()` returns an
adapter, then falls back to WASM; WASM only when the manifest says `"preferredEP": "wasm"`.
The loaded-models table shows the device used, with the devices tried in its tooltip. Files listed
with a SHA-256 are verified before the session is created. Large models use
`externalData` entries in the manifest.

Dynamic int8 quantisation (`quantize_dynamic`) computes activation scales per batch, so
embeddings depend on what else is in the batch. Models whose main file has dtype
`int8`, `uint8` or `quantized` are therefore run with batch size 1.

### Transformers.js

`@huggingface/transformers` 4.3 is imported on first use inside the foundation worker. It
is configured for local-only use:

- `env.allowRemoteModels = false`, `local_files_only: true`;
- `env.fetch` serves files from the blobs the user picked or downloaded; any other URL
  throws "Network request blocked";
- browser and file caches off (OPFS is the cache);
- `env.useWasmCache = false`, because that path turns the runtime's `.mjs` into a `blob:`
  script, which the Content-Security-Policy blocks;
- `wasmPaths` is set to the app's self-hosted binary instead of the library's default
  (a public CDN).

**One ONNX Runtime.** Transformers.js 4.3.2 pins `onnxruntime-web`
1.31.0-dev.20260914-8d85527a0. The app depends on that exact version, and a
`package.json` `overrides` entry (`"onnxruntime-web": "$onnxruntime-web"`) keeps npm
from installing a second copy (`npm ls onnxruntime-web` shows one, `deduped`). Every
model in the app (task models, SAM, pathology tiles, raw-ONNX foundation models and
Transformers.js) imports it through `src/lib/inference/ort-runtime.ts`, which uses the
`onnxruntime-web/webgpu` entry (the one Transformers.js imports: WebGPU, WebNN and WASM
providers in one runtime) and sets `env.wasm.wasmPaths` to the one binary that entry
loads, `ort-wasm-simd-threaded.asyncify.wasm` (26.9 MB), emitted by Vite as a
same-origin asset. Each call site keeps its WebGPU → WASM fallback.
`tests/ort-runtime.test.ts` checks all of this.

Transformers.js also declares `onnxruntime-node` and `sharp` as dependencies. They are
Node-only and never bundled for the browser, so `package.json` `overrides` replace both
with an empty local package (`tools/stubs/empty`), saving about 580 MB in `node_modules`.
The override path is written relative to the dependent package
(`file:../../../tools/stubs/empty`), because npm resolves `file:` overrides from there;
the lockfile records it as `tools/stubs/empty`. The production bundle is byte-identical
with and without the stubs.

Transformers.js models use the same device rule as above (adapter check, then WASM).

Supported here: image encoders through `AutoModel` (pooling `pooler`, `cls` or `mean`;
`pooler` on a model without `pooler_output`, such as DINOv2 exports, uses the CLS token and
reports the pooling as "cls (model has no pooler output)"; the pooling used is shown with
the embeddings and stored in benchmark records)
and image-text-to-text models through `AutoModelForImageTextToText` with the processor's
chat template.

**Florence-2** (`"architecture": "florence-2"`, an encoder-decoder driven by task tokens)
loads through the same class (Transformers.js maps it to
`Florence2ForConditionalGeneration`) but has its own entry point (`tjsFlorence`, exposed
as `florence()` on the worker and the runtime). The processor expands a task token
(`<CAPTION>`, `<DETAILED_CAPTION>`, `<MORE_DETAILED_CAPTION>`, `<OD>`,
`<DENSE_REGION_CAPTION>`, `<CAPTION_TO_PHRASE_GROUNDING>` + phrase) into the prompt;
decoding is greedy (`num_beams: 1`, where the reference code uses beam search 3); the
output keeps special tokens and is parsed in `src/lib/foundation/florence.ts`: box tasks
return `label<loc_x1><loc_y1><loc_x2><loc_y2>`, with each bin $k\in[0,999]$ mapped to
$(k+0.5)/1000$ of the image width or height. The model panel has a task runner for it;
the VQA benchmark refuses it (it does not answer questions), and the hallucination
benchmark uses its captions and detections (see Evaluation). V-JEPA 2 is not in
Transformers.js; run it with ONNX Runtime Web (below).

## Manifest (`tamias.foundation.v1`)

Common fields: `schema`, `task`, `runtime`, `name`, `version`, optional `description`,
`family`, `source: { hfRepo, revision }`, `preferredEP`, and a required `license`:

```json
"license": {
  "spdx": "MIT",
  "name": "MIT",
  "url": "https://huggingface.co/microsoft/rad-dino",
  "nonCommercial": false,
  "noDerivatives": false,
  "gated": false,
  "clinicalUse": "research-only",
  "notice": "Model card restricts use to research."
}
```

The parser rejects a licence whose SPDX id says NC or ND without the matching flag. The
panel shows the licence as a badge and spells out every restriction: gated (accept terms
on the hub first; the Download button is disabled), non-commercial, no derivatives (do
not share converted or quantised copies), research only, not for clinical use.

A non-commercial model (`nonCommercial: true`, for example the V-JEPA 2 ONNX mirror)
cannot be loaded by any path (Download from Hugging Face, Load from files, Use stored
copy) until the user ticks "I will use this model only for non-commercial research
(licence: <SPDX>)". The answer is kept per profile (in the profile's localStorage
namespace) and per model and revision (`<hf repo>@<revision>`, else `<name>@<version>`),
so a new revision asks again; unticking withdraws it. The decision is
`licenseGate` in `src/lib/foundation/license-ack.ts`.

Raw-ONNX encoder:

```json
{
  "schema": "tamias.foundation.v1", "task": "embedding", "runtime": "ort",
  "name": "RAD-DINO", "version": "fp16",
  "license": { "spdx": "MIT", "name": "MIT", "nonCommercial": false, "gated": false, "clinicalUse": "research-only" },
  "source": { "hfRepo": "onnx-community/rad-dino-ONNX" },
  "files": [{ "role": "encoder", "path": "onnx/model_fp16.onnx", "dtype": "fp16" }],
  "input": { "kind": "image", "name": "pixel_values", "layout": "NCHW", "size": [518, 518], "channels": 3,
             "rescale": 0.00392156862745098, "mean": [0.5307, 0.5307, 0.5307], "std": [0.2583, 0.2583, 0.2583] },
  "output": { "name": "last_hidden_state", "pool": "cls", "dim": 768, "normalize": false }
}
```

Transformers.js model folder (files are taken from the repository listing for the chosen
dtype; `dtype` can also be per component):

```json
{
  "schema": "tamias.foundation.v1", "task": "vlm", "runtime": "transformers.js",
  "name": "SmolVLM 256M Instruct", "version": "main",
  "license": { "spdx": "Apache-2.0", "name": "Apache-2.0", "nonCommercial": false, "gated": false, "clinicalUse": "research-only" },
  "source": { "hfRepo": "HuggingFaceTB/SmolVLM-256M-Instruct" },
  "dtype": { "vision_encoder": "q4f16", "embed_tokens": "q4f16", "decoder_model_merged": "q4f16" },
  "input": { "kind": "image", "maxImages": 1 },
  "prompt": { "closedSuffix": "Answer with one of the options only." },
  "generation": { "maxNewTokens": 64, "doSample": false },
  "capabilities": ["vqa", "caption", "reasoning-trace"]
}
```

`doSample: false` is greedy decoding, which is deterministic; `temperature` and `topK`
are rejected unless `doSample` is true.

Florence-2: a Transformers.js VLM with `"architecture": "florence-2"` and capabilities from
`caption`, `detection`, `grounding` (the parser rejects `vqa`, `report` and
`reasoning-trace` for it). The catalogue entry uses `onnx-community/Florence-2-base-ft`
with `q8` for `embed_tokens`, `vision_encoder`, `encoder_model` and
`decoder_model_merged`.

Video encoders as image embedders: an ORT `embedding` manifest may take an
`image-sequence` input. Each image is repeated over the `frames` axis (layout `NTCHW`),
so a still image becomes a static clip. `resize: { "shortestEdge": n }` (any image input)
resizes the shorter side to n (bilinear, half-pixel centres, the longer side truncated)
before the centre crop to `size`, as the Hugging Face V-JEPA 2 video processor does
(n = 292 for a 256 crop). `maxBatch` caps images per call (1 for V-JEPA 2 ViT-L, whose
activations are large):

```json
"input": { "kind": "image-sequence", "name": "pixel_values_videos", "layout": "NTCHW",
           "frames": 2, "tubeletSize": 2, "size": [256, 256], "resize": { "shortestEdge": 292 },
           "channels": 3, "rescale": 0.00392156862745098,
           "mean": [0.485, 0.456, 0.406], "std": [0.229, 0.224, 0.225] },
"output": { "name": "last_hidden_state", "pool": "mean", "dim": 1024, "normalize": false },
"maxBatch": 1
```

World model (see `examples/foundation/toy_jepa.json` for a complete one):

```json
"input": { "kind": "image-sequence", "name": "pixel_values_videos", "layout": "NTCHW",
           "frames": 16, "tubeletSize": 2, "size": [256, 256], "channels": 3, … },
"tokens": { "output": "last_hidden_state", "grid": [8, 16, 16], "dim": 1024, "dynamicFrames": true },
"predictor": { "tokens": "encoder_tokens", "contextIdx": "context_idx", "targetIdx": "target_idx",
               "output": "predicted_tokens", "contextLeak": true },
"targetNorm": "layernorm"
```

## V-JEPA 2

**What exists as ONNX (checked December 2026).** Meta's checkpoints
(`facebook/vjepa2-vit{l,h,g}-fpc64-{256,384}` and the SSv2 / Diving-48 classifiers) are
MIT-licensed PyTorch/safetensors only. On the Hub:

| Repo | Contents | Licence | Use in TAMIAS |
|---|---|---|---|
| `abdelstark/vjepa2-vitl-fpc2-256-onnx` | ViT-L encoder, 2-frame input, fp32 (1.2 GB, external data) | CC BY-NC 4.0 (mirror of MIT weights) | Catalogue entry "V-JEPA 2 ViT-L encoder", pinned revision, flagged non-commercial |
| `abdelstark/vjepa2-vitl-img16-256-onnx` | ViT-L encoder for single images | CC BY-NC 4.0 | Not added (same weights, fixed shape) |
| `onnx-community/vjepa2-vitl-fpc32-256-diving48-ONNX` | Diving-48 video classifier (encoder + attentive pooler + head) | MIT | Not added: a classifier, not a feature encoder |

No published ONNX includes the predictor, so the world-model mode needs a local export.
The scripts in `scripts/vjepa2/` make one under Meta's MIT terms, which also avoids the
mirror's non-commercial licence.

**Still images.** The catalogue encoder and an encoder-only export run as `embedding`
models: each image is resized (shortest edge 292), centre-cropped to 256, normalised with
ImageNet mean and std, repeated to a 2-frame clip, encoded to 256 tokens and mean-pooled
to 1024 dimensions. They join the encoder benchmarks (kNN, probe, retrieval, CKA against
I-JEPA, DINOv2 and others).

Verified (December 2026): the catalogue encoder in onnxruntime-web (WASM, Node) against
onnxruntime CPU in Python with independently written NumPy preprocessing, to 1e-3 on 16
values per embedding and 1e-2 on the norm (`tests/foundation-vjepa2.test.ts`, opt-in
`VJEPA2_ONNX_DIR`); a local ViT-L export (below) against PyTorch, and through the app's
world-model engine (opt-in `VJEPA2_EXPORT_DIR`: 4 frames, 2 as context, encoder about
19 s and predictor 1.4 s on 4 WASM threads). In headless Chromium (WASM, loaded as a
folder with `FOUNDATION_REAL_MODEL_DIR`), the export loaded in about 45 s and ran as a world
model on the 4-frame toy clip (encoder 10 s, predictor 0.8 s) and, exported encoder-only, as
an embedding model on the 24 toy images (3.2 s per image). The catalogue mirror itself was
checked in Node only, not in a browser tab.

### Export and validation scripts

```bash
python -m venv .venv-vjepa2 && . .venv-vjepa2/bin/activate
pip install --index-url https://download.pytorch.org/whl/cpu torch==2.15.0
pip install -r scripts/vjepa2/requirements-vjepa2.txt

# toolchain check, no download (tiny random V-JEPA 2): export, then compare with PyTorch
python scripts/vjepa2/export_vjepa2_onnx.py --self-test --out out/vjepa2-tiny
python scripts/vjepa2/validate_vjepa2_onnx.py --onnx-dir out/vjepa2-tiny

# ViT-L (1.3 GB download): encoder + predictor, world-model manifest
python scripts/vjepa2/export_vjepa2_onnx.py --out out/vjepa2-vitl
python scripts/vjepa2/validate_vjepa2_onnx.py --onnx-dir out/vjepa2-vitl
# encoder only, embedding manifest; or fp16 weights (inputs and outputs stay fp32)
python scripts/vjepa2/export_vjepa2_onnx.py --out out/vjepa2-vitl-enc --no-predictor --manifest-frames 2
python scripts/vjepa2/export_vjepa2_onnx.py --out out/vjepa2-vitl-fp16 --fp16

# run the export through the app's engine
VJEPA2_EXPORT_DIR=out/vjepa2-vitl npx vitest run tests/foundation-vjepa2.test.ts
```

`export_vjepa2_onnx.py` exports `facebook/vjepa2-vitl-fpc64-256` at a pinned commit
(`--model`, `--revision` for others) with `torch.onnx` (`dynamo=False`, opset 17, dummy
clip of `--export-frames 4`, dynamic batch and frames axes). It writes `encoder.onnx`,
`predictor.onnx` (unless `--no-predictor`), `tamias-manifest.json` with the SHA-256 of
every file, and `export-info.json` (versions, sizes). `--slim` runs onnxslim; weights move
to external data when a graph passes 1.9 GB. `--self-test` exports a tiny random model
and saves its PyTorch weights next to it for the validator.

`validate_vjepa2_onnx.py` compares onnxruntime (CPU) with PyTorch on fixed seeds: encoder
tokens on random clips at T = 2, 4, 8 (the dynamic frames axis); mean-pooled embeddings of
still images preprocessed the browser's way; and the predictor for four context/target
splits (contiguous halves, random quarter, random three quarters, last token frame). Pass:
max |diff| ≤ 5e-3 (fp32 only), mean token cosine ≥ 0.999 and minimum ≥ 0.99. It writes
`validation.json` and exits 1 on any failure.

Measured on a 4-core CPU with 15 GB RAM (torch 2.15.0, transformers 4.57.6, onnx 1.23.2,
onnxruntime 1.32.0, Python 3.13): the ViT-L export took 2 minutes (encoder 1218 MB,
predictor 90 MB). It passed 9 of 9 checks: encoder max |diff| 1.5e-3 (T = 2), 1.3e-3
(T = 4), 7.8e-4 (T = 8), mean-pooled still images 3e-5, predictor ≤ 9e-6, every cosine
1.0000. The self-test passes in fp32 and fp16, and a deliberately mismatched pair
(another seed) fails every check. An earlier export with the same wrappers measured fp16
(`keep_io_types`) at 612 MB with token cosine 0.9999 mean; int8 (`quantize_dynamic`) at
314 MB and q4 (`MatMulNBitsQuantizer`, block 32) at 199 MB, both with token cosine
0.92–0.94 mean and as low as 0.34 on a synthetic clip. Check quantised copies against
fp32 on your own data with the benchmark panel before using them.

`scripts/vjepa2/reference_embeddings.py` makes the reference embeddings the unit tests
compare against (NumPy preprocessing, onnxruntime CPU).

Pitfalls:

1. **Predictor masks.** The Hugging Face predictor applies the context mask itself: pass the
   full token tensor, not a pre-gathered context.
2. **Context leakage.** `VJEPA2Model` encodes the whole clip and masks afterwards, so context
   tokens have attended to the targets. Set `"contextLeak": true` for such exports. TAMIAS
   then labels tube-mask results "leaky"; the causal-future protocol stays clean because it
   encodes the context frames alone (needs `"dynamicFrames": true`).
3. **Export memory.** Exporting ViT-L at T = 16 ran out of memory at 16 GB. Export at T = 4
   with a dynamic frames axis and run at any even T.
4. **Dynamo exporter.** With a dynamic frames axis, `dynamo=True` produced a graph that ORT
   1.32 could not load (Squeeze shape inference). Use `dynamo=False`.
5. **Tubelet size 2.** T must be even; repeat single images to two frames.
6. **Preprocessing.** 256 px centre crop, ImageNet mean/std, layout `[B,T,C,H,W]`. There is
   no CLS token: pool by mean for embeddings.
7. **Size.** ViT-L fp32 fits one file (< 2 GB protobuf limit). ViT-g needs
   `save_as_external_data` plus fp16 or q4, and is beyond a typical browser budget.
8. **Tooling.** `optimum-onnx` has no V-JEPA 2 exporter; use `torch.onnx`, then `onnxslim`
   to cut the node count.
9. **Targets.** Training uses L1 between the predictor output and layer-normed targets. Set
   `"targetNorm": "target"` to score exactly that, or `"layernorm"` (see Evaluation).
10. **fp16.** `onnxruntime.transformers.float16.convert_float_to_float16` with
    `keep_io_types` appends its Cast nodes at the end of the graph, which `onnx.checker`
    rejects; convert through `OnnxModel` and call `topological_sort()` (the script does).
11. **Tiny configs.** The 3D rotary embedding splits each attention head in three, and
    very small heads fail (a predictor with 8-dimensional heads did). The self-test uses
    48 (encoder) and 32 (predictor), as ViT-L's predictor does.

I-JEPA encoders are already on the Hub as ONNX (`onnx-community/ijepa_*`, Transformers.js);
their predictor is not, and the weights are CC-BY-NC.

## Recommended models

Sizes are for the file named. "Commercially safe" refers to the licence of the weights;
every model here is still research-only in TAMIAS.

| Model | Repo | Runtime | Size | Licence | Gated | Notes |
|---|---|---|---|---|---|---|
| DINOv2 small | `onnx-community/dinov2-small-ONNX`, `Xenova/dinov2-small` | Transformers.js | 24 MB (int8), 46 MB (fp16) | Apache-2.0 | No | General baseline; ran in headless Chromium (WASM) |
| DINOv2 base | `onnx-community/dinov2-base-ONNX` | Transformers.js | 176 MB (fp16) | Apache-2.0 | No | |
| DINOv3 ViT-S/B | `onnx-community/dinov3-vits16-pretrain-lvd1689m-ONNX` | Transformers.js | 22–343 MB | DINOv3 licence | Upstream gated | Licence terms apply through the mirror |
| RAD-DINO (chest X-ray) | `onnx-community/rad-dino-ONNX` | Transformers.js or ORT | 176 MB (fp16) | MIT | No | Model card: research use |
| DINOv2 X-ray | `onnx-community/dinov2-base-xray-224-ONNX` | Transformers.js | 172 MB (fp16) | Apache-2.0 | No | |
| BiomedCLIP (vision) | `Heliosoph/biomedclip-vit-base-patch16-224-onnx` | ORT | 173 MB (fp16) | MIT | No | 512-d projection |
| SigLIP 2 base | `onnx-community/siglip2-base-patch16-224-ONNX` | Transformers.js | 186 MB (fp16) | Apache-2.0 | No | |
| I-JEPA ViT-H | `onnx-community/ijepa_vith14_1k` | Transformers.js | 358 MB (q4f16) | CC-BY-NC-4.0 | No | Non-commercial |
| V-JEPA 2 ViT-L encoder | `abdelstark/vjepa2-vitl-fpc2-256-onnx` | ORT | 1.22 GB (fp32) | CC-BY-NC-4.0 (mirror) | No | In the catalogue; still images as 2-frame clips; checked against onnxruntime CPU |
| V-JEPA 2 ViT-L | `facebook/vjepa2-vitl-fpc64-256` | ORT (`scripts/vjepa2`) | 1.22 GB (fp32) or 612 MB (fp16) + 90 MB | MIT | No | World model; export checked against PyTorch |
| MedSigLIP | `google/medsiglip-448` | export vision tower | ≈ 0.8 GB (fp16) | HAI-DEF terms | Yes | Conditional commercial use |
| CONCH / UNI2 / Virchow2 | `MahmoodLab/*`, `paige-ai/Virchow2` | export locally | 0.8–2.7 GB | CC-BY-NC-ND-4.0 | Yes | Non-commercial, no derivatives: never share converted copies |
| Florence-2 base (ft) | `onnx-community/Florence-2-base-ft` (from `microsoft/Florence-2-base-ft`) | Transformers.js | 275 MB (q8) | MIT | No | In the catalogue; captions, detection, grounding; ran in headless Chromium (WASM), about 9 s per image for a detailed caption plus detection |
| Florence-2 large (ft) | `onnx-community/Florence-2-large-ft` | Transformers.js | ≈ 0.8 GB (q8) | MIT | No | Not in the catalogue; load it as a folder with the same manifest |
| SmolVLM 256M | `HuggingFaceTB/SmolVLM-256M-Instruct` | Transformers.js | 189 MB (q4f16), 260 MB (q8) | Apache-2.0 | No | q8 ran in headless Chromium (WASM): 32 tokens in 65 s |
| SmolVLM2 500M | `HuggingFaceTB/SmolVLM2-500M-Video-Instruct` | Transformers.js | 358 MB (q4f16) | Apache-2.0 | No | |
| Qwen3-VL 2B | `onnx-community/Qwen3-VL-2B-Instruct-ONNX` | Transformers.js | 1.37 GB (q4f16) | Apache-2.0 | No | Desktop GPU |
| MedGemma 1.5 4B | `geeek/medgemma-1.5-4b-it-ONNX` (community) | Transformers.js | ≈ 2.8 GB (q4f16) | HAI-DEF terms | Upstream gated | Untested; needs ≥ 8 GB GPU |

## Evaluation

All metrics are computed on the device from the embeddings or answers, with no
randomness except where a seed is given. Reference values in the tests come from NumPy,
scikit-learn and onnxruntime (`tests/foundation-*.test.ts`).

### Encoders (labelled image set: a folder + `file,label` CSV)

With embeddings $z_i$ and $\hat z = z/\lVert z\rVert$:

- **kNN accuracy** (leave-one-out, DINO protocol): neighbours by cosine $s_{ij}=\hat z_i\cdot\hat z_j$,
  weights $w_j=\exp(s_{ij}/\tau)$, $\tau = 0.07$; $\hat y_i=\arg\max_c\sum_{j\in N_k(i)}w_j[y_j=c]$.
- **Linear probe**: multinomial logistic regression on standardised features,
  $\min_{W,b}\frac1N\sum_i\mathrm{CE}(Wz_i+b,y_i)+\lambda\lVert W\rVert_2^2$ (L-BFGS; equals
  scikit-learn with $C = 1/(2\lambda N)$ for three or more classes and $C = 1/(\lambda N)$ for two, where scikit-learn fits a single weight vector). Stratified k-fold CV; λ chosen from
  {1e-4, 1e-3, 1e-2, 0.1, 1} by inner CV on each training fold. Accuracy and balanced
  accuracy $\frac1C\sum_c\mathrm{TPR}_c$.
- **Retrieval**: each image queries all others by cosine; relevant = same class.
  $\mathrm{AP}=\frac1R\sum_k P@k\cdot rel_k$, mAP = mean AP; R@k = share of queries with a
  relevant item in the top k.
- **RankMe**: singular values $\sigma$ of the embedding matrix, $p_k=\sigma_k/\lVert\sigma\rVert_1+\epsilon$,
  $\exp(-\sum_k p_k\log p_k)$.
- **Alignment / uniformity**: $\mathbb E\lVert\hat x-\hat y\rVert^2$ over positive pairs and
  $\log\mathbb E_{i<j}e^{-2\lVert\hat x_i-\hat x_j\rVert^2}$.

Comparing two models on the same images:

- **Linear CKA** with centred columns: $\lVert Y^\top X\rVert_F^2/(\lVert X^\top X\rVert_F\lVert Y^\top Y\rVert_F)$
  (computed from Gram matrices when N < D).
- **kNN overlap**: $\frac1N\sum_i|N_k^a(i)\cap N_k^b(i)|/k$.
- **Per-image cosine** $\cos(z^a_i,z^b_i)$, mean and minimum; only for loads of one model
  (same Hugging Face repo or manifest name: checkpoints, fp32 vs int8 …).
- **Paired tests** on the per-image results: McNemar (exact binomial when
  $n_{01}+n_{10}<25$, else χ² with continuity correction) for kNN and probe correctness,
  paired bootstrap (B = 2000, percentile 95% CI) for AP.

### World models (a clip, read as frames in path order)

Targets are layer-normed encoder tokens $s_i=\mathrm{LN}(\bar z_i)$ (no affine). The
manifest's `targetNorm` sets what happens to the prediction $\hat s_i$:

- `"target"`: used as it is. This is the V-JEPA training loss, $L1(\hat s, \mathrm{LN}(\bar z))$.
- `"layernorm"`: layer-normed as well. This compares direction and per-token shape and
  suits predictors whose output scale differs from $\mathrm{LN}(\bar z)$; the values are not
  on the scale of V-JEPA loss curves.
- `"none"`: raw tokens on both sides.

The mean-context and copy-last baselines are encoder tokens, so with `"target"` they are
layer-normed before comparison, putting them in the target space.

- $E_{L1}=\frac1{|T|D}\sum_{i\in T}\lVert\hat s_i-s_i\rVert_1$, $E_{cos}=\frac1{|T|}\sum_i(1-\cos(\hat s_i,s_i))$.
- **Causal future**: context = the first frames, targets = the tokens of the remaining frames.
  When the encoder takes a variable number of frames, the predictor sees the encoding of
  the context frames alone (target rows zeroed), so nothing leaks. Baselines: mean context
  token, and copy-last (token at the same position in the previous step). The ratio
  $E/E_{mean}$ below 1 means the predictor uses its context.
- **Tube masks**: random spatial positions hidden in every frame, for mask ratios 0.25, 0.5,
  0.75, averaged over three seeded masks; flagged "leaky" when the manifest says `contextLeak`.

### Vision-language models (a folder + `image,question,answer[,options]` CSV)

- Greedy decoding. The prompt is the question, the options for closed items, and the
  manifest's `closedSuffix` / `openSuffix`.
- **Closed questions**: the answer is the option the response starts with (or the only
  multi-word option it contains); responses that commit to none count as wrong and are
  reported. Accuracy and the yes share among yes/no answers (bias check).
- **Open questions**: $\mathrm{norm}(s)$ = lowercase, punctuation to spaces, drop a/an/the,
  collapse spaces; EM $=[\mathrm{norm}(\hat a)=\mathrm{norm}(a)]$; token F1 over token
  multisets. BLEU-4 (sentence level, brevity penalty, no smoothing) and ROUGE-L (β = 1)
  are available in `eval/text.ts` for report-style answers.
- **Paired**: McNemar on per-item correctness.
- **Reasoning traces**: answers export as `tamias.trace.v1` files (numbered lines or
  sentences become ungraded `reasoning` steps; the final line is the `committed-diagnosis`
  step, graded against the reference answer) for the trace scorer in `src/lib/eval`.

### Object hallucination (a folder + the objects in each image)

Captions are scored with CHAIR (Rohrbach et al., "Object Hallucination in Image
Captioning", EMNLP 2018) and yes/no object questions with POPE (Li et al., "Evaluating
Object Hallucination in Large Vision-Language Models", EMNLP 2023). Code:
`src/lib/foundation/eval/{vocabulary,chair,pope,hallucination}.ts`.

**Ground truth.** JSON, either `[{ "image": "a.png", "objects": ["dog", "couch"] }]`
(optionally wrapped as `{ "images": [...] }`) or `{ "a.png": ["dog", "couch"] }`; or CSV
with `image,objects` (objects separated by `;` or `|`), or `image,object` with one row per
object. Image names follow the CSV rules above. Objects are mapped to the vocabulary's
canonical names; names outside it are listed and ignored.

**Vocabularies.** An object list with synonyms. Plurals are generated: irregular forms,
invariant words, Latin and Greek endings (effusion/effusions, nodulus/noduli,
metastasis/metastases, carcinoma/carcinomata, vertebra/vertebrae, apex/apices), then
regular English rules; only the last word of a phrase is inflected. Matching takes the
longest phrase first ("pleural effusion" before "effusion"), and a generated plural never
overrides another object's written form. Built in:

- **Medical** (default): radiology and pathology findings, devices and anatomy, with
  negation. A mention is negated after "no", "not", "without", "negative for",
  "free of", "absence of", "no evidence of", "rule out", "ruled out" (up to 6 words before)
  or before "absent", "excluded", "ruled out", "not seen/present/identified/visible" (up
  to 3 words after), within the clause: the scope ends at a period, semicolon, colon,
  "but", "however", "although", "though", "except", "yet", "whereas" or "with", and at a
  comma that starts a new clause. A comma-separated part made only of findings and
  "and"/"or"/"nor"/articles continues a list, so "No fracture, effusion or pneumothorax"
  negates all three while "No fracture, large right pneumothorax" negates only the
  fracture (earlier list items do not count towards the 6 words). Negated mentions are
  not counted.
- **COCO**: the 80 MS-COCO categories with synonyms in the spirit of the CHAIR reference
  list (no negation handling, as in the original metric).
- **Custom**: `{ "name": "...", "negation": true, "objects": [{ "name": "nodule",
  "synonyms": ["lump"] }] }`. Two objects may not share a written form.

**CHAIR.** For each caption, the mentioned objects $M$ (every mention counts, as in the
reference implementation) and the ground truth $G$:

$$\mathrm{CHAIR}_i=\frac{|\{m\in M: m\notin G\}|}{|M|},\qquad
\mathrm{CHAIR}_s=\frac{|\{\text{captions with at least one } m\notin G\}|}{|\text{captions}|}$$

$\mathrm{CHAIR}_i$ is summed over all mentions of the set; per image it is undefined when
the caption names no object (such images are left out of its paired comparison). Recall
(ground-truth objects named / ground-truth objects) is reported next to it, since a model
that names nothing scores a perfect CHAIR. Lower is better for both CHAIR scores.

**POPE.** For each image with at least one ground-truth object, `perImage` positives are
drawn from its objects (seeded) and the same number of negatives from the objects it does
not contain:

- `random`: uniform over the vocabulary;
- `popular`: the objects most frequent in the set's ground truth;
- `adversarial`: the objects that most often co-occur with the image's own objects;

topped up from the vocabulary when the set is too small. The question is "Is there a/an
{object} in the image?" followed by the instruction (default "Answer yes or no."). The
reply counts as "no" when its first sentence (text before the first ".", commas
removed, split on spaces) contains the word "No", "no" or "not", else "yes". This is the
reference script's rule, case-sensitive as there: "NO" or "Not really" read as yes. With "yes" as the positive class: accuracy, precision $TP/(TP+FP)$, recall
$TP/(TP+FN)$, F1 and the yes share (0.5 on the balanced set means no bias). The sample
depends only on the ground truth, the vocabulary, the strategy and the seed (mulberry32),
so every model gets the same questions.

**Florence-2** does not answer questions. It is run with the chosen caption task and
`<OD>`. CHAIR is reported on the caption and, separately, on the detected labels
("CHAIRi (objects)"). Its POPE answer is "yes" when the object was detected or named
(not negated) in the caption. These POPE rows are marked "derived": they measure what the
model asserts, not how it answers a question. Their runs are named apart, e.g.
"accuracy (random, derived)", so they are never paired with answered POPE
("accuracy (random)") in the panel, the model comparison or the leaderboard.

**Records and paired tests.** Per image, CHAIRi, CHAIRs and the POPE accuracy over the
image's questions become runs (`kind` `chair` or `pope`, `task` `"vlm"`). The panel
compares every pair of models on each metric over the images both have (McNemar for 0/1
values such as CHAIRs, otherwise a paired bootstrap). Stored records appear in the model
comparison and the paired leaderboard as metrics `fm:<kind>:<metric>`, for example
"CHAIR · CHAIRs" or "POPE · accuracy (adversarial)", where the paired t-test in
`src/lib/stats/paired-t.ts` ranks models on the shared images (lower is better for
CHAIR). The export button writes the captions, detections, hallucinated and negated
objects and every POPE question with its reply.

### Benchmark records

Each run is stored as one `tamias.benchmark.v1` record per (model, item) in the active
workspace (one write per run). `task` is `"embedding"` (kinds `knn`, `linear-probe`,
`retrieval`), `"vlm"` (`closed-vqa`, `open-vqa`, `chair`, `pope`) or `"world-model"` (`latent-prediction`,
one item per predicted target step, metric `L1`, lower is better), and a `foundation` block
holds `{ kind, metric, value, higherIsBetter, runtime, dtype, pooling, hashKind }`.
Segmentation and classification views filter on their own task and skip these records;
completeness counts the block as an AI result and the case review shows metric and value.
Records written before these tasks existed (`task: "classification"` plus the block) are
still recognised.

`model.sha256` is, with `hashKind: "sha256"`, the SHA-256 of the main ONNX file; with
`hashKind: "fingerprint"` (Transformers.js folders) a SHA-256 over file names, sizes and
the first and last MiB of each file, not a hash of the weights. The UI labels it either way.

Item ids are image paths inside the picked folder, so two `img001.png` in different
subfolders stay apart. A CSV row with a bare file name that matches several subfolders is
rejected with a request to give the path. Encoder benchmarks warn when the folder holds
byte-identical images, which inflate kNN and retrieval scores.

VLM benchmarks record each item's wall time (image read to answer) in `runtime.inferMs`;
the results table shows it per item with the worker's preprocessing and generation split.

### Cancelling

Embedding, generation, world-model and benchmark runs have a Cancel button. Embedding stops
before the next image or batch, generation at the next token (the partial answer is kept
in the single-image runner), and the benchmark's evaluation step runs in its own worker
(`src/workers/foundation-eval.worker.ts`), which is terminated.

The same evaluation worker runs embedding drift for monitoring (MMD², a domain classifier and KS
on principal components between a reference and a current set of embeddings); see
[MONITORING.md](MONITORING.md#3-drift-alarms).

## Limits

- **Memory.** A browser tab can address at most 4 GB of WASM memory, and less on many
  systems; the model file, the session and activations must fit together. Practical
  ceilings: about 1 GB of weights on WASM, 2–3 GB on WebGPU with a discrete GPU. Prefer
  fp16 on WebGPU and q8/q4 on WASM.
- **Two WASM runtimes** (above) add 27 MB to the deployment; the Transformers.js one is
  only downloaded when used.
- **WebGPU** is not available in headless test browsers; the end-to-end tests run on WASM.
- **Evaluation time.** kNN, the probe and CKA run in a worker and are fast for hundreds of
  images; thousands of high-dimensional embeddings with inner-CV probes can take seconds
  to minutes.
- **Offline use.** The service worker does not precache the foundation chunks
  (Transformers.js, `tjs-engine`, the two foundation workers); they are cached on first use
  (`foundation-chunks`), so open `#/library/foundation` once online before going offline.
- **VLM scoring** uses generated text, not option likelihoods, so calibration (ECE) and
  likelihood-based closed VQA are not available yet.
- Gated models (MedSigLIP, MedGemma, CONCH …) cannot be downloaded from inside TAMIAS:
  accept the terms on huggingface.co, download there, and load the folder.

## Tests

```bash
npm test -- tests/foundation-        # unit tests (metrics vs NumPy/scikit-learn, engines vs onnxruntime)
npm run build && E2E_PORT=5321 npm run e2e -- e2e/foundation.spec.ts
# Optional, with a real model folder containing tamias-manifest.json:
FOUNDATION_REAL_MODEL_DIR=/path/to/model npm run e2e -- e2e/foundation.spec.ts -g "real model"
# Optional, Florence-2 q8 folder (onnx/*_quantized.onnx, config and tokenizer files, tamias-manifest.json):
E2E_FLORENCE=/path/to/florence-2-base-ft npm run e2e -- e2e/foundation.spec.ts -g "Florence-2"
# Optional, V-JEPA 2: the catalogue encoder files, or a folder from scripts/vjepa2/export_vjepa2_onnx.py
VJEPA2_ONNX_DIR=/path/with/model.onnx+model.onnx_data npx vitest run tests/foundation-vjepa2.test.ts
VJEPA2_EXPORT_DIR=out/vjepa2-vitl npx vitest run tests/foundation-vjepa2.test.ts
python scripts/build_foundation_fixtures.py   # rebuild examples/foundation (numpy, onnx, onnxruntime, pillow)
```
