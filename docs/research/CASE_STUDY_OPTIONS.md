# Case demonstration: candidate model pairs

Status: recommendation as of 2026-12-07, based on `repository-audit.csv` and on
the TAMIAS source at commit 0b641cc.

Rule from the plan (section 8): compare two models only when the task, input
domain, preprocessing and output labels are genuinely aligned. Added rules for
this shortlist:

- open weights that can be downloaded without a commercial contract;
- a licence that allows research use and conversion of the weights to ONNX for a
  published, non-commercial evaluation;
- a public test set whose cases were not used to train either model, with a
  reference standard that matches the model outputs;
- inference inside TAMIAS (ONNX Runtime Web) rather than outside it.

## 1. What the current TAMIAS runner can and cannot do

From the source at commit 0b641cc:

| Capability | Status in code | Relevance |
|---|---|---|
| Radiology ONNX runner input | 5D tensor `[1, 1, Z, Y, X]`, one channel (`src/lib/inference/sliding-window.ts`) | 2D models need a wrapper that accepts `Z = 1`; multi-channel MR models are not supported |
| Radiology ONNX runner output | `[1, C, Z, Y, X]`; manifest accepts only `output.type = "segmentation"` (`src/lib/inference/manifest.ts`) | CXR classifiers cannot run through the radiology runner yet |
| Manifest preprocessing | Resample to fixed spacing; reorient (RAS, LPS, LAS, RAI); normalise by window (clamped to [0, 1]), z-score (no clipping), min-max or none; sliding window with overlap; flip TTA | Covers MONAI-style and HU-window pipelines; cannot express an HU clip before z-scoring, per-slice body cropping or percentile clipping |
| Model-specific loaders | None for TotalSegmentator at this commit (an earlier dedicated loader is no longer in `src/`); MedSAM has its own loader (`src/lib/sam/`) | A TotalSegmentator ONNX file must go through the generic manifest runner |
| Reference import | NIfTI, DICOM SEG, RTSTRUCT (`src/lib/datasets/rtstruct-import.ts`, `dicom-seg-import.ts`) | IDC RTSTRUCT collections usable as reference |
| IDC access | DICOMweb client against the public IDC proxy (`src/lib/idc/dicomweb.ts`) and an IDC browser component | Test cases can be pulled inside the app |
| Foundation-model workspace | Image encoders through ONNX Runtime Web or Transformers.js on a folder of images plus a `file,label` CSV; kNN (leave-one-out), linear probe, retrieval, CKA, and paired A-vs-B comparison of two encoders (`src/lib/foundation/eval/benchmark.ts`) | A CXR comparison of two encoders can run fully in the browser |
| Segmentation metrics | Dice, IoU, HD95, ASSD, volume difference | Ready |
| Classification metrics | AUROC, AUPRC, threshold metrics, Brier, ECE from imported CSV scores; DeLong comparison | Ready for scores computed elsewhere |
| Paired statistics | Wilcoxon, permutation, bootstrap CI of differences, McNemar, corrected t-tests | Ready |

Consequence: Option B (CT segmentation) can be run end to end inside TAMIAS with
the current code, given model files prepared outside the app (see B1). Option A
as diagnostic classification can be analysed in TAMIAS, but the inference would
happen outside the browser until a classification output type is added to the
radiology runner; adding that is app code and is outside this document. Option A
as an encoder comparison (A4) runs in the foundation-model workspace today, but
it measures representation quality, not diagnostic performance.

## 2. Option A: CXR classification

### A1. TorchXRayVision DenseNet121-res224-all vs ResNet50-res512-all

- Alignment: same 18-label output space, same training data mixture (per HF
  card: NIH, PadChest, CheXpert, MIMIC-CXR, Google NIH relabel, OpenI, RSNA),
  different architecture and input resolution. A clean architecture/resolution
  comparison; not a comparison of independent developers.
- Licence: Apache-2.0 (library and HF tags for both weight sets).
- Conversion path: load with `xrv.models.get_model(...)`, set the model to
  eval, export with `torch.onnx.export` at a fixed input (`1x1x224x224` and
  `1x1x512x512`), validate against PyTorch outputs on 20 to 50 images (maximum
  absolute difference and label-wise agreement).
- Known pitfalls:
  - The forward pass calls `fix_resolution`, which resizes inputs that do not
    match the expected size. Export at the exact size and remove dynamic axes,
    or the traced graph may contain an unwanted resize.
  - Outputs are post-processed with per-label operating-point thresholds
    (`op_threshs` buffer, `op_norm`), and labels not present in a weight set's
    training data have `NaN` thresholds. Decide whether to export calibrated or
    raw sigmoid outputs, and drop labels with `NaN` thresholds from analysis.
  - Input scaling: `xrv.utils.normalize(img, maxval)` maps pixel values to about
    [-1024, 1024]. For DICOM, `maxval` must reflect the stored bit depth, and
    MONOCHROME1 images must be inverted first. Getting this wrong is the most
    likely silent failure.
  - Centre crop to square before resize; frontal (PA/AP) views only.
- Test set options:
  - VinDr-CXR test split (3,000 images, radiologist labels); not in the training
    mixture listed on the HF card. Distributed through PhysioNet under
    credentialed access; licence terms to be confirmed at download. Shared labels
    with the models include atelectasis, cardiomegaly, consolidation, pleural
    effusion, pneumothorax and lung opacity; mapping must be fixed before
    analysis.
  - CheXpert test set (500 studies, radiologist consensus). CheXpert training
    data is in both models, so this is an internal-institution test, not
    external. Stanford AIMI research use terms; to be confirmed.
  - IDC: MIDRC-RICORD-1C (CR/DX, 361 subjects per the IDC portal) can be loaded
    through TAMIAS, but its labels are COVID-19 pneumonia categories. Alignment
    with the model outputs is weak (lung opacity or pneumonia only). Licence to
    be confirmed on the IDC/TCIA collection page.
- Expected preprocessing: decode DICOM or PNG, invert MONOCHROME1, convert to
  single channel, scale to [-1024, 1024], centre crop, resize (224 or 512),
  tensor `1x1xHxW`, float32.

### A2. TorchXRayVision DenseNet121-res224-chex vs DenseNet121-res224-mimic_ch

- Alignment: same architecture and preprocessing; trained on a single source
  each (CheXpert vs MIMIC-CXR). Isolates training-data shift. Shared valid labels
  are the CheXpert-style labels present in both.
- Licence, conversion path and pitfalls: as A1.
- Test set: VinDr-CXR test split (external to both).

### A3. TorchXRayVision DenseNet121-res224-all vs CheXzero

- Alignment: supervised multi-label vs zero-shot contrastive model; compare on
  the CheXpert competition labels.
- Licence: CheXzero code is MIT, but the weights are hosted on Google Drive with
  no separate licence, and were trained on MIMIC-CXR, which is credentialed-access
  data. Terms for redistributing converted weights are unclear. Ask the authors
  before publication.
- Conversion path: export the image encoder only; compute text embeddings for
  the positive and negative prompts once in Python and store them as constants
  in a small ONNX head, so the browser never runs the text encoder.
- Pitfalls: prompt wording changes results; ensembling of several checkpoints in
  the original paper; HDF5 preprocessing pipeline resizes to 224 and normalises
  with CLIP statistics, which must be replicated.

### A4. RAD-DINO vs DINOv2 X-ray (encoder comparison in the foundation workspace)

- Alignment: both are DINOv2-family ViT-B image encoders for chest X-ray at
  224 pixels. The comparison is label-agnostic: frozen embeddings are evaluated
  by kNN, a linear probe and retrieval on the same labelled images, and TAMIAS
  pairs the two runs case by case.
- Licences: RAD-DINO MIT (upstream); DINOv2 X-ray Apache-2.0 (upstream HF tag).
  The ONNX mirrors (`onnx-community/rad-dino-ONNX`,
  `onnx-community/dinov2-base-xray-224-ONNX`) carry no licence tag of their own;
  cite the upstream licence and the mirror used.
- Conversion path: none needed if the community exports are accepted. Check
  fidelity by comparing embeddings from the ONNX file and from the original
  `transformers` checkpoint on 20 to 50 images (cosine similarity per image).
- Pitfalls: the two image processors may differ in resize, crop and
  normalisation statistics; read each `preprocessor_config.json` and use the
  matching preprocessing for each model. Training data for DINOv2 X-ray is not
  documented on its card, so test-set leakage cannot be excluded for it.
  RAD-DINO's training sources must also be checked against the test set.
- Test set: any public labelled CXR image set exported as image files plus a
  `file,label` CSV (for example a VinDr-CXR test subset with one label per
  image). Licence as for A1.
- Limitation: embedding metrics do not answer a clinical question. A4 suits a
  demonstration of the foundation workspace, not the main case study.

### Excluded from Option A

- JF Healthcare CheXpert DenseNet and the arnoweng CheXNet re-implementation:
  no licence file.
- CXR Foundation: custom terms and gated; TensorFlow only.
- BiomedCLIP: not radiology-specific; usable as a weak baseline in A4-style
  runs only.
- CheXagent, MedGemma: vision-language models with free-text output, not
  aligned with a fixed label space. CheXagent has no ONNX export; the community
  MedGemma ONNX export (about 2.8 GB at 4-bit) is too large for a routine
  browser benchmark.

## 3. Option B: CT segmentation

### B1. lungmask U-net(R231) vs TotalSegmentator total_fast (lungs)

- Alignment: both produce left and right lung masks on chest CT.
  TotalSegmentator outputs five lobes; merge upper and lower left lobes into the
  left lung, and upper, middle and lower right lobes into the right lung.
  Independent developers (Vienna vs Basel) and independent training data.
- Licences:
  - lungmask: code Apache-2.0; weights from GitHub releases, licence not stated
    separately upstream; MHub metadata lists weights as Apache 2.0.
  - TotalSegmentator: code Apache-2.0; upstream README lists the `total` task as
    Apache-2.0. The third-party ONNX export (`Aralario/totalsegmentator-onnx-total-fast`)
    is tagged CC BY-NC 4.0. A non-commercial research case study is compatible
    with either; cite the licence of the exact file used.
- Conversion paths:
  - TotalSegmentator: use the third-party ONNX export (single fold, 3 mm
    isotropic, patch 128x112x112, overlap 0.5, clip to [-1004, 1588] HU then
    z-score with mean -50.38698 and std 503.39236). Write a TAMIAS manifest for
    it (spacing 3 mm, z-score, sliding window, 118 output channels). The
    manifest's z-score step does not clip, so either prepend an ONNX `Clip` node
    to the graph with the bounds expressed in z-space (about -1.89437 and
    3.25469; clipping commutes with the affine z-score) or accept and report the
    deviation. Adding the node changes the model file, not the app. Check
    fidelity against upstream `TotalSegmentator --fast` (or the MHub container)
    on 5 to 10 cases. The export script named on the card is not in the TAMIAS
    repository at commit 0b641cc; add it or document how the file was produced
    before publication.
  - lungmask: download `unet_r231-d5d2fc3d.pth`, build the U-Net from the
    lungmask package, export with `torch.onnx.export` at `1x1x256x256`. Wrap the
    graph so it accepts `[1, 1, 1, 256, 256]` and returns `[1, C, 1, 256, 256]`,
    matching the TAMIAS 5D contract. Use manifest normalisation `window` with
    level -212 and width 1624, which reproduces the lungmask clip to
    [-1024, 600] HU and scaling by (HU + 1024) / 1624.
- Known pitfalls:
  - lungmask crops each slice to the body before resizing to 256x256. The TAMIAS
    manifest cannot express a per-slice body crop; it resamples to a fixed
    spacing. Choose an in-plane spacing so that a typical thoracic field of view
    fits 256 pixels, and report agreement between the browser port and the
    Python lungmask on the same cases as a conversion-fidelity check.
  - lungmask postprocessing keeps the largest connected component per label and
    fills holes; the TAMIAS runner does not do this. Either add the same
    postprocessing in the export wrapper, or report metrics with and without it.
  - Orientation: lungmask assigns left and right from image orientation, and
    nnU-Net-based exports expect the axis order used at training time. Fix the
    manifest orientation for each model and confirm left/right on a known case.
  - TotalSegmentator `total_fast` at 3 mm gives coarser boundaries than lungmask;
    expect higher HD95 for TotalSegmentator that partly reflects resolution, not
    model quality. Report results at the reference grid.
  - Reference definition: radiotherapy lung contours in LCTSC follow a
    thoracic contouring guideline (for example the treatment of trachea, main
    bronchi and tumour). The lungmask README states that R231 includes
    tumours, effusions and air pockets and excludes the trachea. Read the collection documentation and either align the
    model outputs or report volume bias as an expected definition difference.
- Matching public test set (IDC):
  - LCTSC (Lung CT Segmentation Challenge 2017). The IDC portal lists CT and
    RTSTRUCT, 60 subjects. TCIA states CC BY 3.0. RTSTRUCT includes left and
    right lungs (plus heart, oesophagus and spinal cord); confirm structure names
    on download. TAMIAS can search IDC, load the CT and import the RTSTRUCT.
  - Whether LCTSC was used in lungmask training or only for testing must be
    checked in the lungmask paper before using it as an external test set. It is
    not part of the TotalSegmentator training data as described upstream, but
    this should also be confirmed.
  - Secondary set: NSCLC-Radiomics (Lung1) in IDC has RTSTRUCT organ contours
    for many cases under CC BY-NC 3.0 (per TCIA); label coverage varies by case.
- Expected preprocessing:
  - lungmask: HU, window level -212 / width 1624 to [0, 1], axial slices at a
    fixed in-plane spacing, 256x256 tiles, argmax over 3 channels (README: label
    1 = right lung, 2 = left lung).
  - TotalSegmentator: HU clipped to [-1004, 1588], z-score, 3 mm isotropic,
    sliding window 128x112x112 with 0.5 overlap, argmax over 118 channels, lobes
    merged to lungs, nearest-neighbour resampling back to the reference grid.
- Metrics: Dice, IoU, HD95, ASSD and volume difference per lung; Bland-Altman of
  volumes; paired Wilcoxon or bootstrap CI of per-case Dice differences;
  inference time, model load time and memory per browser/device; failure rate.

### B2. MONAI spleen_ct_segmentation vs TotalSegmentator total_fast (spleen)

- Alignment: spleen masks on contrast CT.
- Licence: bundle Apache-2.0; TotalSegmentator as in B1.
- Conversion: `python -m monai.bundle onnx_export` for the bundle (UNet, 96^3
  patches); manifest window normalisation from the bundle inference config.
- Blocking pitfall: the obvious public test set (Medical Segmentation Decathlon
  Task09) is the spleen bundle's training data, and no IDC collection with
  verified expert spleen labels was identified in this audit. Without a clean
  test set the comparison is biased. Kept as a fallback only.

### B3. MONAI wholeBody_ct_segmentation vs TotalSegmentator total_fast

- Alignment: very high (same 104-class TotalSegmentator v1 label set), but both
  were trained on the TotalSegmentator dataset, so the comparison measures
  architecture and packaging, not independent models. Not recommended as the
  primary case.

## 4. Recommendation

**Primary: B1, lungmask U-net(R231) vs TotalSegmentator `total_fast`, left and
right lung segmentation on IDC LCTSC.**

Reasons:

1. Inference and analysis run inside the current TAMIAS code: segmentation
   output type, HU window and z-score normalisation, sliding window, RTSTRUCT
   reference import, IDC DICOMweb search, and the segmentation metric and paired
   statistics engines already exist. The only preparation outside the app is
   on the model files (lungmask export and wrapper; a `Clip` node and a manifest
   for the TotalSegmentator export). Option A as diagnostic classification
   would need either an app change or inference outside TAMIAS.
2. The two models come from different groups and different training data, and
   the task and labels align after a simple lobe merge.
3. The test set is public, in IDC, CC BY 3.0, with expert RTSTRUCT references.
4. Both conversions are tractable and illustrate the audit's main finding: one
   model already has a third-party ONNX file with a documented manifest, the
   other needs a small export plus reimplementation of preprocessing and
   postprocessing that sits outside the network. The conversion-fidelity check
   (browser port vs original Python pipeline) becomes a reportable result.
5. It produces the overlay and DICOM storytelling the plan wants from Option B,
   while the lung task keeps the engineering load closer to Option A.

**Fallback: A1, TorchXRayVision DenseNet121-res224-all vs ResNet50-res512-all on
the VinDr-CXR test split**, if a classification output type is added to the
radiology runner, or if the article accepts scores computed outside the browser
and imported into TAMIAS for analysis. A4 (RAD-DINO vs DINOv2 X-ray) can be
added as a short secondary demonstration of the foundation workspace.

Items to verify before the case study starts:

- lungmask weight licence with the authors (upstream does not state it
  separately);
- whether LCTSC overlaps lungmask training data;
- LCTSC structure names and contouring rules;
- provenance of the TotalSegmentator ONNX export and agreement with upstream
  `--fast` output;
- effect of the added `Clip` node (compare outputs with and without it on a
  few cases).
