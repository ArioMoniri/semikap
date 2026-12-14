# TAMIAS — Model Loading Guide

This doc tells you, for every model TAMIAS knows about:

- **What works one-tap**, **what needs BYO URL**, **what can't run in
  the browser at all**.
- The technical reason for the bucket.
- Exact URLs and step-by-step instructions to load it.

Last reviewed: **2026-05-11** for v0.7.9.

---

## 1. Quick reference

| Model | Status | Action |
|---|---|---|
| **SAM 2.1 Tiny** | Yes, one tap | Click "SAM 2.1 Tiny" in the SAM panel |
| **SAM 2.1 Base+** | Yes, one tap | Click "SAM 2.1 Base+" in the SAM panel |
| **MedSAM** | Yes, one tap | Click "MedSAM" in the SAM panel |
| **SAM 3 (Meta, 2026)** | Partly: bring your own URL or local zip | See §3 |
| **nnUNet (any task)** | No: not a single static ONNX graph | Run it elsewhere, load the mask (§4) |
| **MONAI bundles** | Partly: manual ONNX export needed | See §5 |
| **Custom HF ONNX export** | Yes, bring your own URL | Click "Custom URL…" in the SAM panel |

---

## 2. One-tap presets — how they work

When you click a one-tap preset:

1. Tamias fetches the encoder + decoder ONNX files from HuggingFace.
2. The bytes are streamed straight into OPFS (origin-private filesystem)
   — no temp file on disk, no server in the middle.
3. ORT-Web (ONNX Runtime) loads the bytes into a WebGPU session.
4. The model lives entirely on your device after the first download.

Verified URLs (you can confirm these in DevTools → Network):

```
SAM 2.1 Tiny    https://huggingface.co/onnx-community/sam2.1-hiera-tiny-ONNX/resolve/main/onnx/vision_encoder_quantized.onnx
                https://huggingface.co/onnx-community/sam2.1-hiera-tiny-ONNX/resolve/main/onnx/prompt_encoder_mask_decoder_quantized.onnx

SAM 2.1 Base+   https://huggingface.co/onnx-community/sam2.1-hiera-base-plus-ONNX/resolve/main/onnx/vision_encoder_quantized.onnx
                https://huggingface.co/onnx-community/sam2.1-hiera-base-plus-ONNX/resolve/main/onnx/prompt_encoder_mask_decoder_quantized.onnx

MedSAM          https://huggingface.co/Xenova/medsam-vit-base/resolve/main/onnx/vision_encoder_quantized.onnx
                https://huggingface.co/Xenova/medsam-vit-base/resolve/main/onnx/prompt_encoder_mask_decoder_quantized.onnx
```

If a one-tap preset fails, it's almost always one of:

- **CSP block** (`Refused to connect to https://cas-bridge.xethub.hf.co/...`).
  Fixed in v0.7.9 by allowing the new HuggingFace Xet storage origin.
  If you're on v0.7.8 or earlier, upgrade.
- **Network** (HF CDN slow/down). Click the new **Retry** chip.
- **OPFS quota** (rare; you'd need ~5 GB pre-cached).

---

## 3. SAM 3 — the "almost one-tap" case

### Why it's not one-tap yet

Meta released SAM 3 in 2026. Three relevant repos exist:

| Repo | Format | Why it's not one-tap |
|---|---|---|
| `facebook/sam3` | `.safetensors` only | No ONNX export upstream. PyTorch checkpoint won't run in a browser. |
| `onnx-community/sam3-tracker-ONNX` | ONNX **with external-data sidecar** | The model uses ONNX's external-data format: each `.onnx` graph file has a sibling `.onnx_data` containing the weights. Our v0.7.9 loader only reads single-file `.onnx`. External-data support lands in v0.8.x. |
| `vietanhdev/segment-anything-3-onnx-models` | Single zip (~3.41 GB ViT-H, Apache-2.0) | Single self-contained zip — closest one-tap drop-in once unzipped locally. |

### How to load SAM 3 today (vietanhdev path — recommended)

1. Download the zip from `https://huggingface.co/vietanhdev/segment-anything-3-onnx-models/resolve/main/sam3_vit_h.zip` in a regular browser.
2. Unzip locally — you'll get `encoder.onnx`, `decoder.onnx`, and a manifest.
3. In Tamias → SAM panel → **Pick local manifest + ONNX** → select the
   `manifest.json` first, then encoder, then decoder when prompted.
4. The model loads into OPFS the same way a preset would; future
   sessions reuse the cached copy.

### How to load SAM 3 today (onnx-community BYO URL path — partial, advanced)

This path won't work in v0.7.9 because of the external-data sidecar.
v0.8.x will add support, then:

1. SAM panel → **Custom URL…**
2. Name: `SAM 3 Tracker`
3. Encoder URL:
   `https://huggingface.co/onnx-community/sam3-tracker-ONNX/resolve/main/onnx/vision_encoder_q4f16.onnx`
4. Decoder URL:
   `https://huggingface.co/onnx-community/sam3-tracker-ONNX/resolve/main/onnx/prompt_encoder_mask_decoder.onnx`

Quantization variants (smaller = faster, slightly lower quality):

| Variant | Vision encoder size | Notes |
|---|---|---|
| fp32 | 1.87 GB | Best quality, slowest |
| fp16 | 935 MB | Balanced |
| `q4f16` | **296 MB** | Recommended starter |
| `quantized` (int8) | 527 MB | Falls back to CPU on some GPUs |

---

## 4. nnU-Net-style ensembles

nnU-Net models are multi-fold ensembles with dynamic sliding-window
patching; they don't export to one static ONNX graph. Run them outside
TAMIAS and load the resulting `.nii.gz` / DICOM-SEG as a segmentation
overlay. The pixels still never leave your device.

---

## 5. MONAI bundles — manual ONNX export

MONAI ships dozens of medical-imaging models as "bundles." Most are
PyTorch checkpoints. To use one in Tamias:

1. Find the bundle: https://monai.io/model-zoo.html
2. Convert to ONNX with MONAI's built-in exporter:
   ```python
   from monai.bundle import ckpt_export
   ckpt_export(
       net_id="network_def",
       filepath="model.onnx",
       ckpt_file="models/model.pt",
       config_file="configs/inference.json",
       input_shape=[1, 1, 96, 96, 96],
   )
   ```
3. Upload the `.onnx` to a HuggingFace repo (or any HTTPS host with
   CORS open).
4. In Tamias → SAM panel → **Custom URL…** → paste the URL.

Caveat: MONAI bundles aren't SAM-compatible — they have no encoder/
decoder split. To use them in Tamias today you'd treat them as a
single-network overlay generator. Multi-network manifest support is
in the v0.8.x roadmap.

---

## 6. Custom HF ONNX exports — the universal escape hatch

For ANY HuggingFace ONNX repo with separate encoder + decoder files:

1. Find the URLs. Pattern:
   ```
   https://huggingface.co/<org>/<repo>/resolve/main/<path>/<file>.onnx
   ```
2. SAM panel → **Custom URL…**
3. Fill in name + encoder URL + decoder URL.
4. Click **Download & load**.

The downloaded bytes go straight to OPFS. Subsequent loads reuse the
cached copy.

### What "compatible" means

The model has to follow the SAM-style two-network split:

- **Encoder**: takes a normalised image tensor → outputs a fixed-size
  embedding tensor.
- **Decoder**: takes the embedding + prompts (points, boxes, masks)
  → outputs a logits tensor that can be thresholded into a binary
  mask.

If the model is a single-network classifier or a U-Net that takes the
full image directly, it won't fit the SAM panel — it needs a
different runner (see §4).

---

## 7. Why we use ONNX

For people new to the format:

- **ONNX = Open Neural Network Exchange.** A frozen graph format
  that captures the network topology and weights in a single
  language-neutral file.
- **ONNX Runtime Web (ORT-Web)** is the JS/WASM library that
  executes ONNX graphs in a browser, with WebGPU acceleration on
  modern hardware.
- ONNX is **not** a magic conversion — the original PyTorch / TF
  model has to be exported with a tracer that hits every code path.
  Models with dynamic control flow (like nnUNet's sliding window)
  trip up the exporter.

If you have a model in another format (TFLite, CoreML, etc.) it
won't load in Tamias today. Convert to ONNX first; the Hugging
Face `transformers.js` docs have decent guides for the common
architectures.

---

## 8. Troubleshooting download failures

| Console error | Meaning | Fix |
|---|---|---|
| `Refused to connect to https://cas-bridge.xethub.hf.co/...` | CSP block (HF Xet redirect) | Upgrade to v0.7.9+ |
| `Refused to connect to ipc://localhost/...` | Dev-mode IPC CSP block | Upgrade to v0.7.9+ (or in dev: `npm run tauri dev` from v0.7.9 source) |
| `Failed to fetch` (no detail) | Network or CORS | Check DevTools → Network for the actual response. If 401/403, the repo is gated → §9 |
| `Worker failed to load` | OPFS quota or corrupted cache | Settings → "Forget cached models" → retry |
| `Some nodes were not assigned to the preferred execution providers` (warn only) | ORT fallback to CPU for shape ops | Cosmetic. Decode still runs on GPU. |

---

## 9. Gated HuggingFace repos

Some research-licensed Meta exports require an HF account and a
license click-through. For now Tamias can't open these — the loader
sends no `Authorization` header, so the request fails with `401`.

If you need a gated repo:

1. Download the `.onnx` files in a regular browser (after accepting
   the license).
2. Use **Pick local manifest + ONNX** to load them from disk.

Direct OAuth/token support is on the v0.8.x roadmap — it needs a
secure token storage flow that doesn't leak the token to logs or
IPC.

---

## 10. Segmentation models: voxel orientation

A segmentation model's manifest declares the voxel order the network
was trained on in `orientation`:

| Value | Input given to the network |
|---|---|
| `"native"` (default when the field is absent) | The image as stored. Local NIfTI / NRRD: the file's own voxel order (TAMIAS keeps the parsed source volume next to the copy it shows in OHIF). DICOM and IDC series: OHIF's order (columns, rows, slices sorted along the slice normal; usually L, P, I for an axial CT). |
| `"RAS"`, `"LPS"`, or any three-letter code with one of R/L, A/P, S/I each (`"LAS"`, `"RAI"`, …) | The volume reoriented so voxel axes i, j, k point as close as possible to those anatomical directions (nibabel's `as_closest_canonical` for RAS). |

Reorientation only permutes and flips voxel axes: no interpolation, and an
oblique acquisition keeps its tilt in the affine. After resampling to the
manifest `spacing` and running the network, the label map comes back on the
model grid with its voxel→RAS affine and is mapped onto OHIF's display grid
(`resampleLabelsToGeometry`). Every grid involved is a permutation / flip of
the same voxel lattice, so this mapping is exact: each output voxel lands on
exactly one displayed voxel. Unit tests check the round trip for plain,
flipped, permuted and oblique affines, for NIfTI sources against the DICOM
series OHIF displays, and for a DICOM series through an RAS model
(`tests/inference-orientation.test.ts`); the end-to-end test checks that a
threshold model's output lines up with the image in the viewer and that a
reversed or mirrored overlay does not.

Exports follow the same rule in reverse. For a NIfTI / NRRD source the
NIfTI mask is written on the source file's grid: its shape, voxel order and
affine are the file's, so `mask.get_fdata()` lines up voxel for voxel with
`img.get_fdata()` in nibabel. The header's sform and qform are both set
(the qform quaternion, qfac and offsets are derived from the same affine), so
readers that use either agree. DICOM / IDC sources are exported on OHIF's
grid. `tests/export-source-grid.test.ts` checks this on `CT_AVM.nii.gz`
through the app path; `tests/export-nifti.test.ts` checks the header against
nibabel for flipped and oblique affines.

Code: `src/lib/inference/orientation.ts` (axis codes, reorientation,
`modelInput`), `src/components/InferencePanel.tsx` (source selection and
mapping back). The run status line shows the axis code the network saw, for
example `input RAS` or `input LPI (native)`.

---

## 11. Segmentation models: a study smaller than the patch

A sliding-window model runs on patches of `inference.patch` voxels. Where the
study is smaller than the patch on an axis (a thin slab, a study with few
slices), the volume is placed in the middle of the patch (the odd voxel after
it, as MONAI and nnU-Net place it), the rest of the patch is padded, and the
padding is cropped from the output again. `inference.padding` says what the
padding holds:

| Value | Padded positions hold |
|---|---|
| `"constant"` (default when the field is absent) | 0 |
| `{ "mode": "constant", "value": -1 }` | the number given |
| `"edge"` | a copy of the nearest voxel of the volume (the first or last row, column or slice) |

The value is in the model's input space, after normalisation: with a CT
window, 0 stands for the bottom of the window (anything at or below it, such
as air); with z-score, 0 is the mean. The default is 0 because MONAI's `sliding_window_inference`
(`padding_mode="constant"`, `cval=0`) and nnU-Net pad with 0 after
normalisation, so a model trained there has seen zero-padded borders. A model
that looks at one voxel at a time gives the same mask with any setting; one
that looks at a neighbourhood can differ within its reach of the first and
last slices. Where the study is at least the patch on every axis nothing is
padded and the setting changes nothing. Any other value is refused when the
model is added.

```json
"inference": { "type": "sliding_window", "patch": [64, 64, 64], "overlap": 0.25, "padding": "edge" }
```

Code: `src/lib/inference/sliding-window.ts`; tests:
`tests/sliding-window.test.ts`, `tests/sliding-window-real-images.test.ts`,
`tests/manifest-padding.test.ts`.

---

## 12. OHIF's own AI labelmap tools

The OHIF viewer has two AI-assisted tools of its own in the segmentation
toolbox, **Marker Guided Labelmap** and **Labelmap Assist**. They run SAM
ViT-B (fp16) with the onnxruntime bundled in OHIF (1.17.1, compiled into
OHIF's own JS; its WASM binary is served from `/ohif/ort/`). Of OHIF's `ort/`
folder only `ort-wasm-simd.jsep.wasm` ships: it is the one file that runtime
loads with one thread and WASM SIMD (`scripts/vendor-ohif.mjs`, `OHIF_ORT_WASM`).
It cannot share the app's own onnxruntime-web, whose WASM binary belongs to a
different version.
Upstream OHIF downloads the weights from huggingface.co on first use;
TAMIAS's viewer does not reach that host, so:

1. Get the two files `sam_vit_b_01ec64.encoder-fp16.onnx` and
   `sam_vit_b_01ec64.decoder.onnx` (repository `schmuell/sam-b-fp16` on
   Hugging Face) on any machine.
2. Settings → **OHIF AI tools** → **Load model files**. They are stored in
   this browser's Cache Storage under the same-origin URLs the viewer asks
   for (`/ohif/__tamias__/ai/sam-b/…`); no server serves that path.

Limits, stated plainly:

- The tools use the WebGPU execution provider, as upstream does. Without a
  WebGPU adapter (some Linux and Firefox setups, headless browsers) they
  report "no available backend". A CPU fallback does not work with the
  WebGPU build of the runtime once GPU initialisation has failed.
- The runtime runs single-threaded: its thread pool is started from blob:
  URLs that call `importScripts(blob:)`, which the viewer's
  `script-src 'self'` policy forbids. With WebGPU the heavy work is on the
  GPU, so this costs little.

---

## 13. Segmentation models: intensity normalisation

A segmentation model's manifest says in `normalization` how voxel values are
scaled before the network sees them. It is applied after resampling to the
manifest `spacing`.

| `type` | Other fields | Each voxel becomes |
|---|---|---|
| `"window"` | `level`, `width` | (x − (level − width/2)) / width, kept within 0 to 1 |
| `"zscore"` | `mean`, `std` | (x − mean) / std, with the fixed mean and std given |
| `"zscore_volume"` | `clip` (optional, `[low, high]` with low < high) | (x − m) / s, where m and s are the mean and the population standard deviation of this volume, after clipping every voxel to `clip` when given |
| `"minmax"` | `min`, `max` | (x − min) / (max − min) |
| `"none"` | none | x, unchanged |

`zscore_volume` is nnU-Net's `ZScoreNormalization`, its default for modalities
other than CT (for CT nnU-Net defaults to `CTNormalization`, which uses fixed
dataset statistics: a `zscore` with a fixed mean and std here), and used by any
model whose nnU-Net plans name it. Each study is standardised with its own
statistics. Two differences from nnU-Net:

- **Order.** TAMIAS takes the mean and standard deviation of the volume after
  it has been resampled to the manifest `spacing`, as v0.16.2 did. nnU-Net
  normalises on the image's own grid and then resamples. Interpolation changes
  the statistics a little: measured on the example CT (`CT_AVM.nii.gz`,
  resampled to 1 mm) the two orders differ by up to 0.33 standard deviations
  at a voxel, and on the chest CT (to 1.5 × 1.5 × 3 mm) by up to 0.07.
- **Region.** TAMIAS always uses the whole volume, as nnU-Net does when the
  plans say `use_mask_for_norm: false`; with `true`, nnU-Net uses the non-zero
  region only.

A volume whose voxels are all equal becomes all zeros. A `mean` or `std` given
beside `zscore_volume` is ignored, and adding the model says so. A missing or
unknown `type`, or a `clip` that is not two numbers with low < high, is refused
when the model is added.

```json
"normalization": { "type": "zscore_volume", "clip": [-1000, 1000] }
```

Code: `src/lib/inference/preprocess.ts` (`normalize`),
`src/lib/inference/manifest.ts`; tests: `tests/normalize.test.ts`.
