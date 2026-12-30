# TAMIAS examples

Three files that let you verify your TAMIAS install end-to-end without hunting for medical imaging data or ML models elsewhere. Total size: **~470 KB**.

| File | Size | What it is | Source |
|---|---|---|---|
| [`CT_AVM.nii.gz`](CT_AVM.nii.gz) | 463 KB | Compressed NIfTI of a real CT angiogram of the head, with everything but the vessels removed (256 × 242 × 154 voxels, 0.72 × 0.72 × 1.0 mm) | [niivue-demo-images](https://github.com/niivue/niivue-demo-images): repository BSD 2-Clause; image licence not stated. See [Sources and licences](#sources-and-licences) |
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

Where N is the number of CT voxels brighter than the midpoint of the manifest's intensity range. On this image that is the larger vessels (the image holds the vessels only).

## Going beyond the smoke test — more imaging data

If you want larger / more diverse images to play with, all of the below are free and public:

| Source | What | License | Size |
|---|---|---|---|
| **[niivue-demo-images](https://github.com/niivue/niivue-demo-images)** | 30+ small CT/MR/fMRI NIfTI files (the source of `CT_AVM.nii.gz`) | repository BSD 2-Clause; image licences not stated (each image has its own origin, listed in that repository's README) | ~80 MB total |
| **[Medical Decathlon](http://medicaldecathlon.com/)** | 10 organ-segmentation tasks (Spleen smallest, ~1.5 GB) | CC BY-SA 4.0 | 1.5–60 GB per task |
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

## Comes with the app (no download)

The examples the app opens first ship inside the build, so they need no download (Home's Get
started, the empty viewer's "Open the example", and the first row of Review › Radiology › Open ›
Examples). The desktop app works offline from the start. In a browser, the viewer (~50 MB) and the
model runtime (~27 MB) are cached the first time they load, or all at once with Settings › Storage ›
Make available offline; after that the examples open and run offline.

Every example image the app offers is a real, public image. The radiology example is described in
one place, [`src/lib/fs/shipped-example.ts`](../src/lib/fs/shipped-example.ts) (the image and its
model) with its words beside it in
[`src/lib/fs/shipped-example-text.ts`](../src/lib/fs/shipped-example-text.ts) (names, credit and
licence); the numbers the end-to-end tests expect are in
[`e2e/fixtures/example-ct.ts`](../e2e/fixtures/example-ct.ts). Another study can replace it with a
change to those three files.

| File | Size | What it is |
|---|---|---|
| [`real/chest_ct.nii.gz`](real/chest_ct.nii.gz) | 2.35 MB | The radiology example, "Chest CT": a real chest CT with contrast in Hounsfield units, 256 × 196 × 41 voxels at 1.32 × 1.32 × 5 mm, from the collection Lung-PET-CT-Dx, CC BY 4.0. [`real/README.md`](real/README.md) has its source, derivation and attribution. |
| [`offline/threshold_demo_chest.json`](offline/threshold_demo_chest.json) | 0.5 KB | Manifest of "Example model: threshold demo" for that image: the `threshold_seg.onnx` graph above on the image's own grid with a 64 × 64 × 32 patch, marking every voxel over 150 HU (bone, and vessels with contrast): 89,644 voxels, 776.73 mL. Not a clinical model. |

The app shows the image's credit line where it offers the example (Home, the empty viewer, the
first row of Open › Examples) and the full attribution under Manage downloads and in Settings ›
About:

> Chest CT: Lung-PET-CT-Dx (Li et al. 2020, TCIA) via NCI Imaging Data Commons, CC BY 4.0, modified.

The pathology files in [`pathology/`](pathology/) and the Foundation toy demo in
[`foundation/`](foundation/) (two toy encoders and 24 labelled 32 × 32 images) ship the same
way. Library's example dataset ("Example: chest CT") is the chest CT above as a one-case set;
nothing more is shipped for it.

### Foundation toy demo: real image patches, made-up encoders

The encoders (`foundation/toy_encoder*.onnx`, `foundation/toy_jepa*.onnx`) are made up: random
weights written by `scripts/build_foundation_fixtures.py`, Apache-2.0. They are not foundation
models, and the app says so next to every result ("Toy demo: tiny made-up encoders on 24 real image
patches (chest CT and colon H&E). Not real foundation models.").

The images they are tried on are real. Each is a crop of one of the two real images that ship with
the app, written by `scripts/build_foundation_images.py` (`--check` compares with the committed
files) and listed with its slice, rows, columns and SHA-256 in
[`foundation/SOURCES.json`](foundation/SOURCES.json). `tests/foundation-real-images.test.ts`
recomputes every CT patch from the chest CT voxel for voxel.

| Files | Cut from | How | Licence and attribution |
|---|---|---|---|
| `foundation/images/lung_00.png` … `lung_07.png` (label `lung`) | `real/chest_ct.nii.gz` | 32 × 32 voxels (42 mm) of lung on axial slices z 10, 13, …, 31: the patch with the most voxels between -950 and -500 HU, right and left half of the image in turn. HU mapped to grey with one window, -1100 to 500 HU. | CC BY 4.0. Chest CT from the collection Lung-PET-CT-Dx (Li, Wang, Li, Lu, HuangFu and Wang, 2020, The Cancer Imaging Archive, https://doi.org/10.7937/TCIA.2020.NNC2-0461), obtained from the NCI Imaging Data Commons. Changed: cropped and windowed. |
| `foundation/images/bone_00.png` … `bone_07.png` (label `bone`) | `real/chest_ct.nii.gz` | On the same slices, the 32 × 32 patch with the most voxels over 200 HU (spine, ribs, scapula). Same window. | As above. |
| `foundation/images/colon_00.png` … `colon_07.png` (label `colon`) | `pathology/colon_he_cptac_coad.jpg` | 32 × 32 px (128 µm) crops on a 32-px grid where at least 90% of pixels are darker than bare glass, eight spread evenly over them. Pixels as in the JPEG. | CC BY 4.0. Clunie, D., Clifford, W., Pot, D., Wagner, U., Farahani, K., Kim, E., & Fedorov, A. (2024). DICOM converted Slide Microscopy images for the CPTAC-COAD collection [Data set]. Zenodo. https://doi.org/10.5281/zenodo.12666784. Changed: cropped. |
| `foundation/clip/frame_0.png` … `frame_3.png` | `real/chest_ct.nii.gz` | Four consecutive axial slices, z 18 to 21: the central 192 × 192 voxels averaged in 12 × 12 blocks to 16 × 16, same window. Used by the world-model (JEPA) tests. | As the chest CT. |

The licensors do not endorse TAMIAS or this use. The PNGs hold only their pixels (no text chunks;
the test checks this), and the sources hold no patient name, id or birth date
(`tests/shipped-example.test.ts`, `pathology/README.md`).

### Reader masks in the end-to-end tests

`e2e/benchmark-readers.spec.ts` (Readers vs AI, reader masks and agreement by slice) builds its
reader masks while it runs, from the real chest CT above: label 1 where the CT is over a reader's
cut-off in HU (150, 200 or 300) on the slices that reader drew, with small, stated differences
between readers. The image is real; the masks are derived from it, and nothing is drawn. No mask
file is committed.

### Test images that are not offered as examples

| File | Size | What it is |
|---|---|---|
| [`offline/synthetic_ct.nii.gz`](offline/synthetic_ct.nii.gz) | 208 KB | A drawn CT phantom of the upper abdomen, 112 × 112 × 56 int16 voxels at 3.5 × 3.5 × 4.5 mm, made of ellipsoids with plausible HU values. Not patient data. Generated by `node scripts/make-example-phantom.mjs` (deterministic; `--check` compares). It was the shipped example until a real CT replaced it; it stays for tests that need an image with known contents. |
| [`offline/threshold_demo.json`](offline/threshold_demo.json) | 0.5 KB | The threshold graph windowed for the phantom (voxels over 150 HU). Used by tests only. |

The phantom is used only by unit tests that need hand-computed ground truth
(`tests/example-phantom.test.ts`, `tests/sliding-window-real-images.test.ts`); no end-to-end test
and no part of the app opens it.

## Downloaded on request

Review › Radiology › Open › Examples lists these with their size; nothing is fetched before
"Download and open" is pressed. They come from `raw.githubusercontent.com` only.

| Example | Files | Size | Source and licence |
|---|---|---|---|
| Abdominal CT | `CT_Abdo.nii.gz`, `liver_vessel_band.onnx`, `liver_vessel_band.json` | 7.4 MB | Image: via niivue-demo-images (repository BSD 2-Clause); image licence not stated. See [Sources and licences](#sources-and-licences). Model: made for TAMIAS, CC0. It marks every voxel between 100 and 280 HU, so bone is marked as well as vessels. |
| Brain MR template | `mni152.nii.gz` | 4.1 MB | Image: via niivue-demo-images (repository BSD 2-Clause); image licence not stated there. It is derived from the ICBM 152 2009 atlases, which have their own terms. See [Sources and licences](#sources-and-licences). |
| Head CT angiogram | `CT_AVM.nii.gz`, `threshold_seg.onnx`, `threshold_seg.json` | 464 KB | Image: via niivue-demo-images (repository BSD 2-Clause); image licence not stated. See [Sources and licences](#sources-and-licences). Its values are scaled from 0 to 563 and are not Hounsfield units. Model: made for TAMIAS, CC0. It marks the brightest voxels. |
| Head CT angiogram, second model | `CT_AVM.nii.gz` (the same file), `avm_vessel_bandpass.onnx`, `avm_vessel_bandpass.json` | 464 KB, or 1 KB once the image is saved | Image: as above. Model: made for TAMIAS, CC0. |
| Threshold model, for your own CT | `liver_vessel_band.onnx`, `liver_vessel_band.json` | 1 KB | Model: made for TAMIAS, CC0. |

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

## Sources and licences

Checked against the source repositories in December 2026. The app shows the same lines under
Review › Radiology › Open › Examples › Manage downloads.

| Image | Where it is from | Licence | Attribution |
|---|---|---|---|
| `real/chest_ct.nii.gz` (comes with the app) | One CT series of the collection [Lung-PET-CT-Dx](https://doi.org/10.7937/TCIA.2020.NNC2-0461) (The Cancer Imaging Archive), read from the NCI Imaging Data Commons and cropped and averaged by `scripts/build_real_example_ct.py`. | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The evidence is in [`real/SOURCES.json`](real/SOURCES.json); the collection page behind the DOI has still to be opened once by a person. | The text in [`real/README.md`](real/README.md), which the app shows word for word. |
| `CT_AVM.nii.gz` (download) | [niivue/niivue-demo-images](https://github.com/niivue/niivue-demo-images). Its README names [IbisNeuronav/PRISMDatabase](https://github.com/IbisNeuronav/PRISMDatabase) as the origin ("an example for IBIS"); the file's NIfTI description field holds that address. | BSD 2-Clause for the niivue-demo-images repository. The PRISMDatabase repository states no terms of its own that we could find, so the upstream terms of the image are not stated, and it is an interim test image only. | © 2022 Chris Rorden (niivue-demo-images). |
| `CT_Abdo.nii.gz` (download) | niivue/niivue-demo-images. Its README says the image was provided by Steve Pieper and comes from a 3D Slicer example dataset (CTA-cardio). | BSD 2-Clause for the niivue-demo-images repository. No separate terms are given for the image. | © 2022 Chris Rorden (niivue-demo-images); image provided by Steve Pieper. |
| `mni152.nii.gz` (download) | niivue/niivue-demo-images. Its README says it is derived from the [ICBM 152 Nonlinear atlases, version 2009](https://www.bic.mni.mcgill.ca/ServicesAtlases/ICBM152NLin2009). | BSD 2-Clause for the niivue-demo-images repository. The ICBM atlases have their own copyright notice and terms on that page; they were not re-read for this list. | © 2022 Chris Rorden (niivue-demo-images); derived from the ICBM 152 Nonlinear atlases 2009 (McConnell Brain Imaging Centre, Montreal Neurological Institute, McGill University). |

The images are de-identified research images. NIfTI files have no patient name, id or birth-date
fields; `tests/shipped-example.test.ts` and `tests/real-example-ct.test.ts` check that the free-text
header fields of the shipped image are empty apart from a description that names the public source.

- `threshold_seg.onnx`, `threshold_seg.json`, `offline/*.json`, `avm_vessel_bandpass.*` and
  `liver_vessel_band.*`: made for this repository, CC0.
- `offline/synthetic_ct.nii.gz`: generated by this repository's script, CC0.
- `foundation/images/*.png` and `foundation/clip/*.png`: crops of `real/chest_ct.nii.gz` and
  `pathology/colon_he_cptac_coad.jpg`, so CC BY 4.0 with those images' attribution (see "Foundation
  toy demo" above and `foundation/SOURCES.json`). The toy encoders: made up, Apache-2.0.
