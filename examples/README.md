# TAMIAS test kit

A self-contained 3-file bundle that lets you verify your TAMIAS install end-to-end without hunting for medical imaging data or ML models elsewhere. Total size: **~470 KB**.

| File | Size | What it is | Source |
|---|---|---|---|
| [`CT_AVM.nii.gz`](CT_AVM.nii.gz) | 463 KB | Compressed NIfTI of a small CT scan (head/neck arteriovenous malformation) | [niivue-demo-images](https://github.com/niivue/niivue-demo-images) — repository BSD 2-Clause; image licence not stated |
| [`threshold_seg.onnx`](threshold_seg.onnx) | 310 B | Trivial ONNX segmentation model: marks every voxel above the normalised midpoint as `bright_voxels` | Hand-built for this repo |
| [`threshold_seg.json`](threshold_seg.json) | 531 B | Manifest matching the ONNX model | Hand-written |

## What the model actually does

It's not a real medical AI — it's the simplest possible 3D segmentation graph that exercises every code path in TAMIAS:

```
Input:  voxels[1, 1, Z, Y, X]
Output: seg[1, 2, Z, Y, X]   where channel 0 = background, channel 1 = foreground
Logic:  fg_logit = voxels - 0.5    (after min-max normalisation to [0, 1])
        bg_logit = -fg_logit
        argmax → label 1 anywhere intensity exceeds the midpoint
```

So you get a clean "everything bright is the segmentation" result on the CT image. Useful for confirming:
- File loading works (DICOM/NIfTI/NRRD opened in the OHIF viewer)
- Manifest parsing + SHA-256 verification
- Sliding-window inference (it's set to 64×64×64 patches, 25% overlap)
- The result appearing as an OHIF segmentation
- WebGPU vs WASM-SIMD backend selection
- Mask export (NIfTI / DICOM-SEG)

## How to use

### Method A — From the running app

1. Open TAMIAS (web at your deploy URL, or the desktop app)
2. **Inputs** panel → **Browse** → pick `CT_AVM.nii.gz` from this folder
3. **Model** panel → **Load…** → pick `threshold_seg.onnx`, then `threshold_seg.json` when prompted
4. Click **Run inference**
5. Watch the green overlay appear on the viewer. **Save mask → .nii** to test the export path.

### Method B — From a fresh checkout

```sh
git clone https://github.com/ArioMoniri/semikap.git
cd semikap/examples
ls
```

The three files are right there — point the app at them.

### Method C — Curl-only (no clone)

```sh
mkdir -p ~/tamias-test && cd ~/tamias-test
BASE="https://raw.githubusercontent.com/ArioMoniri/semikap/main/examples"
curl -sLO "$BASE/CT_AVM.nii.gz"
curl -sLO "$BASE/threshold_seg.onnx"
curl -sLO "$BASE/threshold_seg.json"
ls -la
```

## Expected outcome

```
Inference complete in 2-15 s   ← depends on WebGPU vs WASM
via webgpu                     ← or webnn / wasm
```

Volumetrics row should look something like:
- `bright_voxels — N voxels — N mL`

Where N is roughly the number of CT voxels with HU > midpoint of the volume's intensity range. Visually it'll highlight bone + dense contrast in the CT.

## Going beyond the smoke test — more imaging data

If you want larger / more diverse images to play with, all of the below are free and public:

| Source | What | License | Size |
|---|---|---|---|
| **[niivue-demo-images](https://github.com/niivue/niivue-demo-images)** | 30+ small CT/MR/fMRI NIfTI files (the source of `CT_AVM.nii.gz`) | repository BSD 2-Clause; image licences not stated | ~80 MB total |
| **[Medical Decathlon](http://medicaldecathlon.com/)** | 10 organ-segmentation tasks (Spleen smallest, ~1.5 GB) | CC-BY-SA | 1.5–60 GB per task |
| **[TCIA — The Cancer Imaging Archive](https://www.cancerimagingarchive.net/collections/)** | Hundreds of de-identified DICOM collections | varies (mostly CC-BY) | varies |
| **[OpenNeuro](https://openneuro.org/)** | Neuroimaging datasets in BIDS format (NIfTI + JSON) | CC0 / PDDL | varies |
| **[Visible Human (NIH)](https://www.nlm.nih.gov/research/visible/visible_human.html)** | Whole-body cryosections + CT + MR | public domain | very large |
| **[3D Slicer sample data](https://www.slicer.org/wiki/SampleData)** | Brain MR, head CT, ultrasound, microscopy | varies | small |

For DICOM specifically, the smallest reliable source is **[3D Slicer's MR-head sample](https://github.com/Slicer/SlicerTestingData)** (~10 MB DICOM series).

## Going beyond the smoke test — real ONNX models

Swap the toy threshold model for a real medical AI:

- **[MONAI Model Zoo](https://monai.io/model-zoo.html)** — bundles for spleen, prostate, pancreas, liver, etc. Each can be exported to ONNX with the bundle's `convert_to_onnx.py` script.
- **[MedSAM](https://github.com/bowang-lab/MedSAM)** — interactive medical Segment Anything. Has ONNX export instructions in their repo.
- **[SAM-Med2D](https://github.com/OpenGVLab/SAM-Med2D)** — 2D medical SAM with smaller weights.
- **[nnU-Net pre-trained models](https://github.com/MIC-DKFZ/nnUNet)** — DKFZ's task-specific models. Convert via `nnUNet_export_model_to_onnx`.
- **[Hugging Face](https://huggingface.co/models?search=medical+onnx)** — search "medical onnx".

Pair any of these with a matching modality + spacing + normalisation in your manifest, and TAMIAS will run them. See **[Bring your own model](../README.md#bring-your-own-model)** for the full manifest schema.

## Bundled with the app (no download)

The examples the app opens first ship inside the build, so they need no download (Radiology ›
Data › Examples, and Home's Get started steps 1 and 2). The desktop app works offline from the
start. In a browser, the viewer (~50 MB) and the model runtime (~27 MB) are cached the first time
they load, or all at once with Settings › Storage › Make available offline; after that the
examples open and run offline.

| File | Size | What it is |
|---|---|---|
| [`offline/synthetic_ct.nii.gz`](offline/synthetic_ct.nii.gz) | 208 KB | Synthetic CT phantom of the upper abdomen, 112 × 112 × 56 int16 voxels at 3.5 × 3.5 × 4.5 mm, drawn from ellipsoids with plausible HU values. Not patient data. Generated by `node scripts/make-example-phantom.mjs` (deterministic; `--check` compares). |
| [`offline/threshold_demo.json`](offline/threshold_demo.json) | 0.5 KB | Manifest of "Example model: threshold demo": the `threshold_seg.onnx` graph above, windowed so it marks voxels over 150 HU (bone, the aorta, kidney cortex) on the phantom's own grid. Not a clinical model. |

The pathology kit in [`pathology/`](pathology/) and the Foundation toy demo in
[`foundation/`](foundation/) (two toy encoders and 24 labelled 32 × 32 images) are bundled the same
way. The 24 images (`foundation/images/*.png`, with `labels.csv`) are synthetic: random noise with a
brighter left band, upper band or central square (the three labels), drawn with a fixed seed by
`scripts/build_foundation_fixtures.py`. Apache-2.0 like the toy encoders and the rest of the
repository; no patient data. The CT above (`CT_AVM.nii.gz`) and the other bundles in the Examples panel stay downloads:
"Larger real examples, download once".

## Label mapping test model

Test only, not a clinical model. It gives the label mapping sheet (Review › Run, "Match labels")
five labels to match against the example list "Brain AVM (CT angiography)".

| File | Size | What it is |
|---|---|---|
| [`label-mapping/vessel_bands.onnx`](label-mapping/vessel_bands.onnx) | 1.1 KB | A tiny graph that sorts the voxels of `CT_AVM.nii.gz` into five intensity bands named `small_vessels`, `veins`, `arteries`, `nidus` and `bleed`. The names are only there to be matched; the bands are not anatomy. Built by `python3 scripts/build_vessel_bands_onnx.py`, which also prints the voxel count of each band on that scan. |
| [`label-mapping/vessel_bands.json`](label-mapping/vessel_bands.json) | 1 KB | Its manifest, on the scan's own grid (0.72 × 0.72 × 1 mm). CC0, like the graph. |

It is made for `CT_AVM.nii.gz` (from niivue-demo-images, whose repository licence is BSD 2-Clause
but whose upstream image licence is not stated, so it is an interim test image only).

## Benchmark result tables

Synthetic tables for the Benchmark import and comparison panels; both open with **Load example**
and need no model or images:

- [`results/segmentation-results.csv`](results/segmentation-results.csv): two segmentation models
  on 24 cases from 18 patients (Dice, IoU, HD95, ASSD, `patientId`). Benchmark → Import.
- [`results/classification-results.csv`](results/classification-results.csv): two classifiers'
  probabilities on 80 cases from 64 patients (`caseId, patientId, label, scoreA, scoreB`).
  Benchmark → Leaderboard, Paired model comparison.

Their reference statistics (paired t, DeLong ΔAUC and AUC CIs, per-case Brier) are listed in
[docs/EVALUATION.md](../docs/EVALUATION.md#verification) and checked in `tests/example-results.test.ts`.

## License

- `CT_AVM.nii.gz` — from `niivue-demo-images` (repository BSD 2-Clause); the image licence is not stated, so it is an interim test image only
- `threshold_seg.onnx` and `threshold_seg.json` — CC0
