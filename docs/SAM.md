# SAM (Segment Anything) — implementation plan for Tamias

This document describes how SAM is integrated into Tamias as an in-browser, no-upload assisted-annotation tool. The same architecture applies to MedSAM (medical-imaging fine-tune of SAM), SAM 2 (video / multi-mask propagation), and SAM 3 (text-promptable, broader concepts) — every prompt-based interactive segmentation backbone fits the same pipeline.

**Tamias ships SAM in BOTH viewer modes:**
- **Radiology** — SAM operates on the slice shown in OHIF's active viewport: axial, coronal or sagittal (oblique MPR views are refused). Prompts are OHIF annotations, projected into that plane's voxel coordinates. The mask goes back into the series' voxel grid with no resampling and is added as an OHIF segmentation.
- **Pathology** — SAM operates on a user-picked level-0 ROI (configurable 1024..8192 px square). Prompts are level-0 slide coords. Mask commits through OSD's `setMaskOverlay` so it composites correctly across pyramid levels.

Both modes share the same `src/lib/sam/` infrastructure (manifest, loader, OPFS cache, session wrappers) and the same `src/workers/sam.worker.ts`. The worker branches on `inputMode: 'gray' | 'rgb'` to pick the radiology (auto-window grayscale) vs pathology (RGB) preprocessor.

---

## Goals

1. **No upload, ever.** Source image stays on the user's device. The model runs on the user's GPU via WebGPU (with a WASM-SIMD fallback for non-WebGPU machines).
2. **Bring-your-own-weights or one-click download.** Either pick `encoder.onnx` + `decoder.onnx` from disk (same pattern as the existing `Model picker`) or fetch the public weights from HuggingFace once and cache in OPFS.
3. **Multiple prompt modalities** — positive points, negative points and bounding boxes, placed as OHIF annotations. Free-text prompts need a text encoder that no registered model ships yet.
4. **Fast iteration** — encoder runs once per slice (~1-3 s on WebGPU); decoder is sub-100 ms per prompt revision so the user can refine the mask interactively.
5. **Round-trips cleanly** — generated masks merge into the existing AI mask + brush layer pipeline. Saved through the existing Export panel.

---

## Architecture

```
                  ┌────────────────────────┐
   user picks ───►│ Tamias source volume   │      (DICOM / NIfTI / NRRD)
                  └────────────┬───────────┘
                               │ current axial slice
                               ▼
                  ┌────────────────────────┐
                  │  src/workers/sam.worker.ts
                  │                         │
                  │  1) ENCODER (heavy)     │
                  │     image → embedding   │  ← runs ONCE per slice
                  │     ~1-3 s on WebGPU    │     (~3 MB embedding)
                  │                         │
                  │  2) DECODER (light)     │
                  │     embedding + prompts │  ← runs PER prompt revision
                  │       → mask + score    │     (~50 ms on WebGPU)
                  └────────────┬───────────┘
                               │ Uint8Array mask
                               ▼
                  ┌────────────────────────┐
                  │  OHIF segmentation     │  same path as the existing
                  │  (labelmap, editable)  │  AI-inference mask flow
                  └────────────────────────┘
```

The two-session split (encoder once, decoder N times) is what makes interactive segmentation feasible in the browser. Without it, every click would require a 1-3 s recompute.

---

## Model assets

### Recommended HuggingFace ONNX exports (all WebGPU-compatible)

| Backbone | Source | Encoder | Decoder | Notes |
|---|---|---|---|---|
| **MedSAM** | [`Xenova/medsam`](https://huggingface.co/Xenova/medsam) | ~350 MB | ~16 MB | Box-prompt only; fine-tuned on medical images |
| **SAM ViT-Base** | [`Xenova/sam-vit-base`](https://huggingface.co/Xenova/sam-vit-base) | ~360 MB | ~16 MB | Original SAM, point + box prompts |
| **SAM 2 Tiny** | [`onnx-community/sam2-hiera-tiny`](https://huggingface.co/onnx-community/sam2-hiera-tiny) | ~30 MB | ~16 MB | Smallest — best for low-RAM / mobile |
| **SAM 2 Base+** | [`onnx-community/sam2-hiera-base-plus`](https://huggingface.co/onnx-community/sam2-hiera-base-plus) | ~80 MB | ~16 MB | Best quality/size trade-off |
| **SAM 3** | _pending stable ONNX export — track HuggingFace `meta-llama` / `facebookresearch` orgs_ | TBD | TBD | Adds free-text prompts; we'll wire support behind a feature flag once a public ONNX export ships |

We recommend SAM 2 Tiny as the default download — fits on a phone, encodes a 1024² slice in < 1 s on a recent iGPU, and the decoder is identical across SAM 1/2/3.

### Manifest schema

`<model>.json` sidecar matches the existing Tamias model-manifest convention with a `kind: "sam"` discriminator:

```json
{
  "kind": "sam",
  "name": "MedSAM",
  "version": "1.0.0",
  "license": "Apache-2.0",
  "modality": "Multi",
  "encoder": {
    "url": "https://huggingface.co/Xenova/medsam/resolve/main/onnx/vision_encoder_quantized.onnx",
    "sha256": "...",
    "inputShape": [1, 3, 1024, 1024],
    "embeddingShape": [1, 256, 64, 64]
  },
  "decoder": {
    "url": "https://huggingface.co/Xenova/medsam/resolve/main/onnx/prompt_encoder_mask_decoder_quantized.onnx",
    "sha256": "...",
    "outputs": ["masks", "iou"]
  },
  "prompts": {
    "supports": ["point", "box"],
    "expectsNegativePoints": true
  },
  "preferredEP": "webgpu",
  "size": {
    "input": [1024, 1024],
    "preprocessing": "imagenet"
  }
}
```

Loaded the same way as a regular Tamias model: pick `manifest.json` from disk, optionally followed by `encoder.onnx` and `decoder.onnx`. SHA-256 verified.

---

## Prompt types

| Prompt | In the OHIF viewer (Measurement tools, segmentation mode) | Wire format |
|---|---|---|
| **Positive point** | Probe (or Arrow) on the encoded slice | `{kind: 'point', xy: [x, y], label: 1}` |
| **Negative point** | Probe / Arrow labelled "exclude" | `{kind: 'point', xy: [x, y], label: 0}` |
| **Bounding box** | Rectangle or Ellipse ROI | `{kind: 'box', xyxy: [x0, y0, x1, y1]}` |
| **Text** (SAM 3+) | not available yet | `{kind: 'text', value: 'left kidney'}` |

Prompts are read from the viewer each time **Generate mask** runs (`state.sam.prompts` mirrors the last read). Edit or delete them in the viewer; accept the mask to add it as an OHIF segmentation.

---|---|---|
| **Positive point** | Left-click on slice | `{type: 'point', xy: [x, y], label: 1}` |
| **Negative point** | Shift + left-click | `{type: 'point', xy: [x, y], label: 0}` |
| **Bounding box** | Drag rectangle | `{type: 'box', xyxy: [x0, y0, x1, y1]}` |
| **Text** (SAM 3+) | Text input | `{type: 'text', value: 'left kidney'}` |
| **Smart brush** (Pathology only) | Brush stroke + click | Sampled to one positive point at the brush centroid; merged into mask |

Prompts accumulate in `state.sam.prompts`. Re-running the decoder with the full prompt list refines the mask. In Radiology the prompts are OHIF annotations, so they are edited or deleted in the viewer, and an accepted mask is added as an OHIF segmentation.

---

## Performance budget

| Stage | Budget | Why |
|---|---|---|
| Encoder cold start | 6-10 s | Model load (~30-350 MB) + first WebGPU compile |
| Encoder per slice | 1-3 s | One-time cost per visible 2D slice; cached |
| Decoder per prompt | < 100 ms | Must feel "live" while user clicks |
| Cross-slice propagation | 5-15 s for full volume | Background batched encoder runs |

If decoder latency exceeds 200 ms on a target device, we fall back to running it on CPU (WASM-SIMD) — the decoder is small enough that a 4-thread WASM run is < 500 ms.

---

## Workflow integration

### 1. Onboarding (first-use)

When the user opens **SAM** for the first time, the panel offers three paths:

1. **Choose model files**: one file dialog takes `manifest.json`, the encoder and the decoder ONNX at once, in any order (told apart by the names in the manifest URLs, or by "encoder" and "decoder" in the file names). A missing file is named, and **Choose the missing file** asks for it.
2. **Download from HuggingFace** — explicit consent prompt with model size + license info. URL is fetched once, cached in OPFS keyed by sha256, and verified on every load.
3. **Use a custom URL** — paste a manifest URL (e.g. self-hosted on a research lab's intranet).

Once loaded, the model is treated identically to a regular Tamias inference model — entry in the model cache, OPFS persistence, hash verification on every reload.

### 2. Per-slice encoding

SAM works on the slice shown in OHIF's active viewport. **Encode current slice** reads the displayed series through the OHIF bridge (`src/lib/ohif/bridge.ts`, OHIF voxel order), asks the viewport camera which plane it shows (`bridge.getViewPlane`: the voxel axis the view normal is aligned with, within cos > 0.99, and the slice index at the focal point; `src/lib/ohif/planes.ts`) and runs the encoder on that plane: axial, coronal or sagittal, whatever the acquisition plane of the series. Oblique MPR views are refused with a message. Stack viewports without a camera fall back to the displayed image. The embedding is kept in memory until the next encode.

### 3. Prompt → mask

Prompts are OHIF annotations on the encoded slice. OHIF stays in its segmentation mode: `ohif/app-config.js` adds OHIF's measurement tools to that mode (a **Measurement tools** group first on the toolbar, and the `cornerstone.annotationTools` pack in the `default` and `mpr` tool groups, through OHIF 3.13's `customizationService.mode` phase). There is no mode switch, so segmentations in the viewer are never dropped. Place a **Probe** or **Arrow** (point prompt) or a **Rectangle / Ellipse ROI** (box prompt). A point labelled "exclude" (or "-", "negative", "background") becomes a negative point. **Generate mask** reads the annotations whose handles all lie within half a voxel of the encoded plane (`bridge.listPrompts` → `samPromptsForPlane`) and runs the decoder.

### 4. Accept

**Accept** adds the mask to the viewer as an OHIF segmentation (one segment, colour chosen in the panel). It can then be edited with OHIF's segmentation tools (brush, eraser, threshold, scissors, interpolation) and exported from the Export panel (NIfTI mask or DICOM-SEG written by OHIF) like any other segmentation.

---

## Cross-slice propagation

Once a mask is kept, **±5**, **±15** and **Whole volume** carry it to the neighbouring slices of the same plane (axial, coronal or sagittal; an oblique view is refused). The walk (`src/lib/assist/propagate.ts`, #130) goes each way on its own, alternating ±1, ±2, …: each slice is re-encoded and decoded with the bounding box of the mask on the slice before it, that way, as a box prompt. A way stops where the mask comes back empty or its area changes more than 3 times from the slice before (the **Stop rule** option), at the edge of the volume, or at the radius; the panel says where and why for each way. A slice that already holds the label is left as drawn and prompts the slices after it. Cancel stops within the slice under way and keeps what is done. The slices go into the same label of the working segmentation as one undo step, and are marked "to check" on the slice map: each leaves the list once it has been the slice shown for a second; **Accept all** clears the list, and **Remove from this slice on** takes the label off the slices still to check from the slice shown outward. Undoing a run, with the panel's Undo or in the viewer, takes the slices it wrote off the list; a slice that no longer holds the label leaves it too.

This is intentionally simpler than SAM 2's video tracker (no temporal embeddings) — it keeps the worker pipeline on a single `decode` call per slice and works with any backbone, not just SAM 2. Quality holds well for ~10–20 slices on coherent anatomy; beyond that the bbox tends to drift and the user is better served by hand-correcting a few keyframes.

---

## CSP + privacy

- `connect-src` adds `https://huggingface.co https://cdn-lfs.huggingface.co` only when SAM is enabled. Without SAM the existing strict CSP stays in force.
- Downloaded weights are written to **OPFS** (private to the origin). They never round-trip through `localStorage` or cookies.
- Running inference does not contact the network. Once weights are cached, the app works fully offline.
- The "Download SAM weights" button is **always user-triggered**. We never auto-fetch.

---

## Testing checklist (when wiring real ONNX execution)

- [ ] Load `Xenova/medsam` from HuggingFace, encode a 1024² slice on WebGPU, run decoder with one positive point — mask returns in < 100 ms after encoding
- [ ] Same flow on WASM fallback — encoder < 30 s, decoder < 500 ms
- [ ] Negative point subtracts a region from the mask
- [ ] Box prompt produces a tight bounding mask
- [ ] Pathology smart brush creates a clean contour from a sloppy stroke
- [ ] Switching slices encodes lazily; switching back to an already-encoded slice is instant
- [ ] Cancel encoder mid-run leaves the UI clean (no half-applied mask)
- [ ] Memory: a 256³ uint8 volume + cached embeddings + active session stays under 2 GB
- [ ] Audit log records every "SAM mask committed" event with model hash + prompt list

---

## Out of scope for v0.5.x

- 3D-native SAM models (SAM-Med3D, MedSAM-3D) — interesting but adds another encoder pipeline; deferred to v0.7.x
- SAM 2 video tracker (temporal embeddings) — superseded for now by the simpler Phase D bbox-carry-forward propagator; revisit if/when an ONNX export of SAM 2's memory bank lands.
- Multi-class panoptic SAM 3 — pending stable ONNX export. The Custom URL onboarding flow is the bridge: drop in any SAM 3 ONNX export and Tamias will run it.

---

## File map (current commit)

```
src/
  lib/
    sam/
      types.ts          — manifest, prompt, mask types
      cache.ts          — OPFS cache for encoder + decoder bytes
      preprocess.ts     — slice → 1024² ImageNet-normalised tensor
      postprocess.ts    — 256² logit mask → source-slice binary mask
      loader.ts         — fetch from HuggingFace + sha256 + OPFS
      session.ts        — InferenceSession wrappers + prompt packer
  workers/
    sam.worker.ts       — encoder once-per-slice + decoder per-prompt (live)
  components/
    SamPanel.tsx        — onboarding, encode / generate / accept, propagation
  lib/ohif/
    bridge.ts           — reads the slice + OHIF annotations, writes segmentations
docs/
  SAM.md                — this document
```

## Status

| Phase | Status |
|---|---|
| **A** — Scaffolding (types, cache, manifest schema) | Shipped on `feat/sam-radiology` |
| **B** — Runtime ONNX wiring (real encode + decode) | Shipped on `feat/sam-radiology` |
| **C** — Smart brush | removed with the NiiVue viewer; OHIF's own segmentation tools replace it |
| **D** — Cross-slice propagation (bbox carry-forward over neighbour slices) | Shipped on `feat/sam-radiology` |
| **E** — Screenshot auto-save folder | removed with the NiiVue viewer (OHIF has its own image capture) |
| **F** — Pathology-mode SAM (plumbed through OpenSeadragon) | v0.6.0 |
| **F.2** — SAM 3 placeholder + Custom-URL onboarding for BYO ONNX exports | Shipped on `feat/sam-radiology` |

When the user's device has WebGPU, the encoder + decoder run on the GPU; when it doesn't, the same code path runs through WASM-SIMD. The fallback chain is `webgpu → webnn → wasm` for both sessions, and the worker auto-promotes to a less ambitious EP if the preferred one fails to compile.

## End-to-end happy path (current commit)

1. User clicks **Download** next to the recommended SAM 2.1 Tiny in the Segment step.
2. Loader streams `~30 MB` from `huggingface.co/onnx-community/sam2-hiera-tiny/resolve/main/onnx/{encoder,decoder}.onnx` into OPFS, with a progress bar.
3. User clicks **Encode current slice** (~1–3 s on WebGPU). Embedding cached in zustand state.
4. User picks **Point** mode and clicks on the slice → positive prompt added.
5. User clicks **Generate mask** (decoder runs ~50–100 ms on WebGPU). Preview renders in the panel with an IoU score.
6. User clicks **Commit** → mask is written into a single-slice volume and handed to `addMaskOverlay()`. Inherits the v0.5.5 RAS-alignment fix automatically, so it overlays correctly in 2D + 3D.
7. Existing **Export** panel saves to NIfTI / DICOM-SEG / per-colour brush mask / reproducibility bundle as usual.
