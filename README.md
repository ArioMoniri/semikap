# TAMIAS

TAMIAS is a workbench for testing medical imaging AI on your own images. You open a CT,
MR or whole-slide image, run an ONNX model on it, look at the result in a standard viewer
and correct it. You then compare models case by case with paired statistics, set an AI
against your own readers, and follow a deployed model over time. It runs in a browser or
as a desktop app.

What it is not:

- It is a research tool. It is not a medical device, and nothing it produces is meant for
  clinical decisions.
- It is not a cloud service. Images, masks and results stay on the device. Models run on
  your own CPU or GPU.
- It does not train models. It runs models you already have.

![Review: a real chest CT in the viewer, a model's segmentation, and the label volumes table](docs/assets/screenshots/readme-radiology.png)

## Try it in two minutes

You need the app (see [Install](#install)) and, for step 3, a copy of this repository's
`examples/` folder. All three images are real, public, de-identified research images.

1. **Pathology, nothing to download.** Open **Review › Pathology** and click **Open the
   example** in the empty viewer (or, on Home, **Tissue slide** under Get started). A real H&E
   section of colon opens with a small tissue-mask model. Press **Run on whole slide**: the
   tissue is painted green and the Export step opens.
2. **Chest CT, nothing to download.** On Home, click **CT scan** under Get started (or
   **Open the example** in the empty viewer of Review › Radiology). A contrast chest CT
   opens, 256 × 196 × 41 voxels, in Hounsfield units, with focus on **Run the example
   model**. Files of your own open from the Open step: drop them on "Open files" or use
   **Choose files**.
3. **Run a model.** In the Run step, add `examples/threshold_seg.onnx` and
   `examples/threshold_seg.json`, then press **Run model on this series**. The result is a
   segmentation in the viewer. The Export step lists its volume in mL and the slices it
   covers.
4. **Head and neck CT angiogram.** `examples/CT_AVM.nii.gz` opens from the Open step like
   any file. In the app, Review › Radiology › Open › **Examples** lists it as "Head CT
   angiogram": **Download and open** fetches it with its threshold model (464 KB) and opens
   it. Its values are not in Hounsfield units.

The threshold models are test graphs of a few hundred bytes. They mark bright voxels; they
are not clinical models. Radiology's "Comes with the app" example is the real chest CT of
step 2 (issue #143). The drawn CT phantom stays in the repository as a test image and is no
longer offered in the app.

<p>
  <img src="docs/assets/screenshots/readme-pathology.png" width="49%" alt="Pathology: the real colon slide with the tissue mask drawn in green">
  <img src="docs/assets/screenshots/readme-label-mapping.png" width="49%" alt="Head and neck CT angiogram with the Match labels sheet open">
</p>

## What you can do

The rail on the left has Home, Review, Evaluate, Monitor and Library. Home lists common
tasks and a short Get started checklist. Ctrl K (Cmd K on a Mac) opens a command palette
that finds any page, task or setting by name.

<p>
  <img src="docs/assets/screenshots/readme-home.png" width="49%" alt="Home: common tasks and the Get started checklist">
  <img src="docs/assets/screenshots/readme-palette.png" width="49%" alt="Command palette: tasks and pages that match &quot;compare&quot;">
</p>

### Review

Radiology and Pathology share four steps in the left panel: Open, Run, Segment and Export.

**Radiology viewer.** DICOM, NIfTI and NRRD open in an embedded [OHIF](https://ohif.org)
viewer (Cornerstone3D). Window/level, MPR, measurements and the brush, eraser and threshold
tools are OHIF's own. Public studies can be searched and opened from the NCI
[Imaging Data Commons](https://portal.imaging.datacommons.cancer.gov/) (IDC) over DICOMweb:
"Search the public archive (IDC)" on Home or in the palette.

- **NIfTI orientation.** A NIfTI or NRRD file opens the way a scanner would show it (axial:
  anterior at the top, the patient's right on screen left), whatever voxel order the file
  uses. Models, masks, Segment Anything prompts, measurements and exports go through the
  file's affine, so they land on the same file voxels.
- **Each open is checked.** If the viewer did not draw the study, it restarts once; if it
  still draws nothing, the app says so.

**Running a model.** The model runs on the open series with WebGPU where available, then
WebNN, then multi-threaded WASM. When a sliding-window model's patch is larger than the
study on some axis, the study is centred in a padded patch and only its own voxels are
written back. (Earlier versions gave a wrong mask in that case; the entry for #148 in
[docs/CHANGELOG-0.17.0-details.md](docs/CHANGELOG-0.17.0-details.md) says which results to run
again.) The output becomes an OHIF segmentation you can edit.

**Label lists and label mapping.** Library › Label lists holds lists of label names, values,
colours and guidelines; four example lists come with the app. With a list in use, a model
with two or more labels opens **Match labels** when you press Run. Each of your labels gets
a row, and the model's labels are matched by name, synonym, side written another way, and
singular or plural. Rows without a match come first. A row can take several model labels or
none. The mapping is saved for that model and that list, so the next run starts at once.
`examples/label-mapping/` has a five-label test model for the head and neck CT.

**Export.** A segmentation saves as NIfTI on the source grid or as DICOM-SEG. The label
table shows, for any segmentation (a model's or one drawn by hand), each label's volume in
mL, the slices it covers as the viewer numbers them, and how it was made (tool, tool edited,
assisted, hand, or not recorded). **Copy** puts the table on the clipboard. **Save labels
file (JSON)** writes `<mask>_seg.labels.json` to keep next to the mask, with no patient
fields (format `tamias.labels.v1`, described in [docs/EVALUATION.md](docs/EVALUATION.md)).

**Pathology.** Whole-slide images (OME-TIFF, Aperio SVS including JPEG 2000, Hamamatsu NDPI,
Leica SCN, 3DHISTECH MRXS, Zeiss CZI, TIFF, JPEG 2000, PNG, JPEG) open in OpenSeadragon,
decoded on the device. Tile models run for segmentation, classification, detection or
heatmaps, on the whole slide or the visible area. Measurements use the slide's microns per
pixel. Files TAMIAS cannot decode are refused with the conversion to use; see
[docs/PATHOLOGY.md](docs/PATHOLOGY.md#support-by-format).

**Segment.** Segment Anything (SAM 2.1 Tiny, Base+ and MedSAM) runs in both viewers with
point and box prompts. Weights are downloaded once from Hugging Face when you ask, and kept
on the device. See [docs/SAM.md](docs/SAM.md).

### Evaluate

**New comparison** sets up a comparison in four steps: what you are comparing, the cases,
the models, then review and run. Cases come from images you run the models on, from a
results spreadsheet, or from a dataset in Library. Each saved comparison has its own page.
Summary gives the verdict in one sentence, the headline measures with their intervals, and
the cases where the models disagree most; Cases, Statistics, Subgroups and Report hold the
detail. "Compare the two example models" (palette) runs one on made-up example results.

Each model is scored against a reference (Dice, IoU, HD95, ASSD, volume difference; AUC,
Brier and calibration for classifiers; FROC for detection), and the models are compared on
the same cases:

- paired t-test on per-case differences, with effect sizes and a ranking with Holm or
  Benjamini-Hochberg correction
- TOST equivalence and non-inferiority against a margin
- patient-level bootstrap when several cases come from one patient
- corrected resampled t for cross-validation folds, Wilcoxon, DeLong, McNemar
- decision-aware scoring: threshold-weighted Brier over the thresholds you act on, decision
  curves and net benefit
- step-level scoring of diagnostic agent traces

The **Leaderboard** ranks every model scored in the profile with the same paired tests and
says which results files it counts; you can change the choice.

**Many models** ranks every model scored on the same cases, dataset by dataset: a one-line
verdict (Friedman test, with Nemenyi groups only when it rejects), a table and a rank diagram,
with Holm-corrected pairwise tests and a comparison across datasets on request. Each figure
downloads as a 300-dpi PNG, an SVG or a CSV, made from pseudonymised records. Results files
exported by TAMIAS 0.16 or later (NDJSON or JSON) can be added here, several at once.

**Freeze.** A comparison's Report tab has "Freeze and reproduce". Freezing pins the results
it counts (by SHA-256), the reference set, the label lists and the settings. A frozen
comparison downloads as a reproducibility bundle: one ZIP with the hashes, settings,
statistics and method notes, pseudonymised case ids and no images. "Check a bundle"
re-hashes every file and says whether it matches the freeze.

**Readers vs AI.** Import a table of categorical reads (a row per case, a column per reader,
one for the AI and an optional reference), or use the example: 40 made-up cases read by 4
readers and an AI. The Summary places the AI on the readers' range: within it, above or
below it (only when the 95% interval of the AI minus the readers leaves out 0), or not
clearly different. With fewer than 3 readers, or a reader with fewer than 10 cases that have
a reference, it does not place the AI. Readers are kept as Reader 1, 2 and so on. This
covers these readers only; it is not a multi-reader multi-case (MRMC) analysis.

Methods and references: [docs/EVALUATION.md](docs/EVALUATION.md) and
[docs/benchmark/STATS.md](docs/benchmark/STATS.md).

<p>
  <img src="docs/assets/screenshots/readme-comparison.png" width="49%" alt="A saved comparison: the verdict sentence, the headline measures and where the two models disagree most">
  <img src="docs/assets/screenshots/readme-readers.png" width="49%" alt="Readers vs AI: the AI's agreement placed against the range of four readers">
</p>

![Leaderboard: the runs of each model, the ranking and the paired test](docs/assets/screenshots/readme-leaderboard.png)

### Monitor

Monitor follows a deployed model on your own exams, with a record format that follows the
ACR Assess-AI registry. Import AI results and the radiologist's read (CSV or NDJSON), or use
the sample records. Identifiers are pseudonymised with a per-profile salt before they are
stored. The tabs:

- **Overview**: each model OK, Watch or Alert, over its latest 30 days of data.
- **Agreement**: kappa, PABAK and PPA/NPA with Wilson intervals, month by month, with the
  values in a table under each chart.
- **Inputs**: whether the scanner and protocol mix changed and, with an image encoder,
  whether the images did. Each check opens with one sentence.
- **Alerts**: stop rules (CUSUM, Page-Hinkley, PSI, chi-square and KS tests). A rule with
  nothing to check reads "Not checked yet", never OK. Each firing waits for a decision,
  which goes into a hash-chained audit log.
- **Subgroups**: performance by scanner, site, sex and age.

See [docs/MONITORING.md](docs/MONITORING.md).

![Monitor: agreement between the AI and the radiologist's read, by month](docs/assets/screenshots/readme-monitor.png)

### Library

- **Models.** Every model in the profile: task, pathology, encoder and vision-language
  models. Adding one runs an ONNX check before anything is saved. You can add model card
  details (source, intended use, limitations). Removing a model names the comparisons that
  use it.
- **Datasets.** A dataset is a case list read from a DICOM folder on this device. Pixel data
  and file names are not stored. Reading the folder again after a change adds a version.
- **Label lists.** Names, values, colours, codes and guidelines. Labels are retired, not
  deleted, so values are never reused. Scores record which list they were made with.

**Foundation models.** Embedding models (DINOv2, RAD-DINO, BiomedCLIP, I-JEPA, the V-JEPA 2
encoder on still images), JEPA world models, small vision-language models such as SmolVLM,
and Florence-2 run locally through ONNX Runtime Web or Transformers.js. They are added in
Library, run from Review, and benchmarked in Evaluate (kNN and linear-probe accuracy,
retrieval, representation quality, VQA accuracy, hallucination in captions). Larger VLMs
like MedGemma need a GPU with 8 GB or more and are untested. Each model's licence is shown,
and non-commercial ones are marked. See [docs/FOUNDATION_MODELS.md](docs/FOUNDATION_MODELS.md).

![Library: three models, one open with its intended use and limitations](docs/assets/screenshots/readme-library.png)

## Bring your own model

TAMIAS ships no clinical model weights. A model is an `.onnx` file plus a JSON manifest that
says how to prepare the input and read the output:

```json
{
  "name": "LiverSeg",
  "version": "1.0.0",
  "license": "Apache-2.0",
  "modality": "CT",
  "spacing": [1.5, 1.5, 1.5],
  "orientation": "RAS",
  "normalization": { "type": "window", "level": 50, "width": 400 },
  "inference": { "type": "sliding_window", "patch": [128, 128, 128], "overlap": 0.25 },
  "output": { "type": "segmentation", "labels": { "0": "background", "1": "liver" } },
  "sha256": "<optional; checked before the model is loaded>"
}
```

Add both files in Library › Models, or in Review › Run. `orientation` is the voxel order the
network was trained on. `inference.padding` sets how a patch larger than the study is filled
(constant 0 by default, or `"edge"`). [docs/MODEL_LOADING.md](docs/MODEL_LOADING.md) covers
orientation and padding (sections 10 and 11), SAM checkpoints, MONAI exports and why nnU-Net
ensembles are run elsewhere.

## Privacy and offline use

- No image, mask, result or identifier is sent anywhere. The only network requests are ones
  you start: model and example downloads, and IDC reads. The content security policy allows
  exactly those hosts, and tests (`tests/onprem-invariant.test.ts`, `tests/csp.test.ts`) fail
  if code adds another.
- Profiles, models, label lists, datasets, results and monitoring records are stored in the
  browser (localStorage, IndexedDB, OPFS) per profile. A profile can have a passphrase.
  Deleting a profile removes its data. Settings › Privacy shows the local activity log and
  which sites the window has contacted.
- **Offline.** The app is a PWA. The pathology example, the chest CT and its example
  model come with the app. The viewer (about 50 MB) and the model runtime are cached the first
  time they load, or all at once with Settings › Storage › **Make available offline**, which
  shows the size first. Offline before that, the viewer says "Connect once to download the
  viewer and model runtime, then this works offline." The desktop app ships the viewer and
  works offline from the start.

## Install

**Desktop.** Installers for macOS, Windows and Linux are published on the
[GitHub Releases page](https://github.com/ArioMoniri/semikap/releases). 0.17.0 is the first
release with the viewer and workflow described in this README. The links below always fetch the
release marked latest:

| Platform | Installer |
|---|---|
| macOS, Apple Silicon | [`Tamias_aarch64.dmg`](https://github.com/ArioMoniri/semikap/releases/latest/download/Tamias_aarch64.dmg) |
| macOS, Intel | [`Tamias_x64.dmg`](https://github.com/ArioMoniri/semikap/releases/latest/download/Tamias_x64.dmg) |
| Windows | [`Tamias_x64-setup.exe`](https://github.com/ArioMoniri/semikap/releases/latest/download/Tamias_x64-setup.exe) or [`Tamias_x64_en-US.msi`](https://github.com/ArioMoniri/semikap/releases/latest/download/Tamias_x64_en-US.msi) |
| Linux | [`Tamias_amd64.AppImage`](https://github.com/ArioMoniri/semikap/releases/latest/download/Tamias_amd64.AppImage), [`Tamias_amd64.deb`](https://github.com/ArioMoniri/semikap/releases/latest/download/Tamias_amd64.deb) or [`Tamias_x86_64.rpm`](https://github.com/ArioMoniri/semikap/releases/latest/download/Tamias_x86_64.rpm) |

Installed apps update themselves from signed releases ([docs/UPDATER.md](docs/UPDATER.md)),
except `.deb`, `.rpm` and `.msi` installs. **Updating the desktop app from 0.16.x:** the app now
runs from a local address, so its storage starts empty (profiles, settings, saved results,
cached models). Export your results in 0.16.2 first (Benchmark › Comparison › JSON) and add the
file in Evaluate › Many models after the update; see the 0.17.0 entry in
[CHANGELOG.md](CHANGELOG.md).

**Web, for a department.** To serve it from one machine:

```sh
curl -fsSL https://raw.githubusercontent.com/ArioMoniri/semikap/main/install.sh | sh
```

This clones the repository, builds it and starts the static server; the port is printed as
`TAMIAS_PORT=<port>`. Docker (`docker compose up -d --build`), Helm (`deploy/helm/tamias`)
and systemd setups, reverse-proxy settings and the configuration table are in
[docs/DEPLOY.md](docs/DEPLOY.md). The server must send `Cross-Origin-Opener-Policy` and
`Cross-Origin-Embedder-Policy` for multi-threaded inference; the bundled server does.

## Develop and test

Node 22.13 or later.

```sh
npm ci                # also downloads the pinned OHIF release (scripts/vendor-ohif.mjs)
npm run dev           # http://localhost:5173
npm run typecheck && npm run lint && npx knip
npm test              # unit tests (Vitest)
npm run build
npm run e2e           # Playwright, against the production build in dist/
npm run desktop:dev   # the Tauri desktop shell
```

Playwright specs open the real example images in `examples/`, with no network.

Two parts of the code are building blocks for tools that are not on a screen yet:

- **Viewer bridge** (`src/lib/ohif/bridge.ts`): jump to a slice (`goToSlice`) and follow
  slice changes, write a slice mask into one label of a segmentation as one undo step
  (`writePlaneIntoSegmentation`), read a plane back, and list the viewer's measurements with
  their values, units and slice (`listMeasurements`).
- **Chart kit** (`src/components/plots/`): `HeatGrid`, `SliceStrip` and `DotStrip`, with
  `ChartFrame` for "Show as table", "Download image (PNG)" and "Download data (CSV)" (with a
  byte-order mark). Charts are keyboard reachable and do not rely on colour alone.

The screenshots in this README come from `e2e/readme-screenshots.spec.ts` (light theme,
1440 × 900 at 2× pixel density, real example images only, every outside request refused):

```sh
npm run build
UPDATE_README_SCREENSHOTS=1 npm run e2e -- e2e/readme-screenshots.spec.ts --workers=1
```

## Documentation

| | |
|---|---|
| [EVALUATION](docs/EVALUATION.md) | Paired comparison, decision-aware scoring, trace scoring, the labels file |
| [STATS](docs/benchmark/STATS.md) | Statistical tests and their reference values |
| [MONITORING](docs/MONITORING.md) | Agreement, drift, stop rules, subgroups, Assess-AI records |
| [FOUNDATION_MODELS](docs/FOUNDATION_MODELS.md) | Embedding, world-model and VLM runtimes and benchmarks |
| [PATHOLOGY](docs/PATHOLOGY.md) | Slide formats, tile inference, calibration |
| [SAM](docs/SAM.md) | Segment Anything in both viewers |
| [MODEL_LOADING](docs/MODEL_LOADING.md) | Manifests, orientation, padding and model sources |
| [DEPLOY](docs/DEPLOY.md) | Server, container and desktop deployment |
| [UPDATER](docs/UPDATER.md), [SIGNING](docs/SIGNING.md) | Desktop releases and code signing |
| [ROADMAP](docs/ROADMAP.md) | Goals for v1 and definition of done |
| [CONTRIBUTING](CONTRIBUTING.md), [SECURITY](SECURITY.md) | How to contribute, threat model |
| [CHANGELOG](CHANGELOG.md) | Release notes |

## Licences and credits

TAMIAS is [Apache-2.0](LICENSE). © 2026 Ariorad Moniri and TAMIAS contributors. OHIF,
Cornerstone3D, OpenSeadragon, ONNX Runtime and Transformers.js are used under their own
licences. Model weights you download keep theirs.

Example images in this repository:

- **Chest CT**, `examples/real/chest_ct.nii.gz`. Chest CT from the collection Lung-PET-CT-Dx
  (Li, Wang, Li, Lu, HuangFu and Wang, 2020, The Cancer Imaging Archive,
  https://doi.org/10.7937/TCIA.2020.NNC2-0461), obtained from the NCI Imaging Data Commons.
  Licensed under CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/). Changes were made:
  one CT series was converted from DICOM to NIfTI; values below -1024 HU (padding outside the
  round field of view) were set to -1024 HU; the slices were cropped to rows 56-447 of 512
  (the body and the table top), 41 of the 52 slices were kept (the six lowest and the five
  highest, which include the chin, were left out), and each 2 x 2 in-plane block was averaged
  to one voxel. Details and citations: [examples/real/README.md](examples/real/README.md).
- **Colon H&E slide**, `examples/pathology/colon_he_cptac_coad.jpg`. Clunie, D., Clifford,
  W., Pot, D., Wagner, U., Farahani, K., Kim, E., & Fedorov, A. (2024). DICOM converted Slide
  Microscopy images for the CPTAC-COAD collection [Data set]. Zenodo.
  https://doi.org/10.5281/zenodo.12666784. Licensed under CC BY 4.0. Changed: one pyramid
  level cropped to 2560 x 1024 px and saved as JPEG. Details:
  [examples/pathology/README.md](examples/pathology/README.md).
- **Head and neck CT angiogram**, `examples/CT_AVM.nii.gz`, from
  [niivue-demo-images](https://github.com/niivue/niivue-demo-images). The repository's
  licence is BSD 2-Clause. The image licence is not stated, so it is used as an interim test
  image only.

The creators of the collections, TCIA and IDC do not endorse TAMIAS or this use.

Example models: `threshold_seg`, `avm_vessel_bandpass`, `liver_vessel_band`,
`offline/threshold_demo` and `label-mapping/vessel_bands` are CC0-1.0; the pathology
`tissue_mask` model and the foundation toy encoders are Apache-2.0. None is trained on data,
and none is a clinical model. The drawn CT phantom (`examples/offline/synthetic_ct.nii.gz`)
and the foundation demo images are generated by scripts in `scripts/`. More in
[examples/README.md](examples/README.md).

## Contact

Questions and bug reports: [GitHub issues](https://github.com/ArioMoniri/semikap/issues).
For security problems, follow [SECURITY.md](SECURITY.md) and do not open a public issue.
