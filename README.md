<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/design/logo/kit/tamias-lockup-horizontal-dark.svg">
    <img alt="TAMIAS" src="docs/design/logo/kit/tamias-lockup-horizontal.svg" height="56">
  </picture>
</p>

<p align="center">
  Test medical imaging AI on your own CT, MR and pathology images.<br>
  A desktop and web app that runs on your computer. Images are never uploaded.
</p>

<p align="center">
<!-- buttons:start (written by scripts/make-buttons.py) -->
  <a href="https://github.com/ArioMoniri/semikap/releases/latest/download/Tamias_aarch64.dmg"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/buttons/download-macos-arm64-dark.svg"><img alt="Download the Mac DMG for Apple silicon" src="docs/assets/buttons/download-macos-arm64-light.svg" width="240" height="74"></picture></a>
  <a href="https://github.com/ArioMoniri/semikap/releases/latest/download/Tamias_x64.dmg"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/buttons/download-macos-x64-dark.svg"><img alt="Download the Mac DMG for Intel" src="docs/assets/buttons/download-macos-x64-light.svg" width="240" height="74"></picture></a><br>
  <a href="https://github.com/ArioMoniri/semikap/releases/latest/download/Tamias_x64-setup.exe"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/buttons/download-windows-dark.svg"><img alt="Download the Windows installer" src="docs/assets/buttons/download-windows-light.svg" width="240" height="74"></picture></a>
  <a href="https://github.com/ArioMoniri/semikap/releases/latest/download/Tamias_amd64.AppImage"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/buttons/download-linux-dark.svg"><img alt="Download the Linux AppImage" src="docs/assets/buttons/download-linux-light.svg" width="240" height="74"></picture></a>
<!-- buttons:end -->
</p>

<p align="center"><small>Other formats: <a href="https://github.com/ArioMoniri/semikap/releases/latest/download/Tamias_x64_en-US.msi">Windows .msi</a> · <a href="https://github.com/ArioMoniri/semikap/releases/latest/download/Tamias_amd64.deb">Linux .deb</a> · <a href="https://github.com/ArioMoniri/semikap/releases/latest/download/Tamias_x86_64.rpm">Linux .rpm</a> · <a href="https://github.com/ArioMoniri/semikap/releases">All releases</a> · <a href="https://ariomoniri.github.io/semikap/">Project page</a></small></p>

<p align="center">
  <a href="https://github.com/ArioMoniri/semikap/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/ArioMoniri/semikap?style=flat-square&label=latest&color=1f62d0"></a>
  <a href="LICENSE"><img alt="Licence: Apache-2.0" src="https://img.shields.io/badge/licence-Apache--2.0-555?style=flat-square"></a>
</p>

<!-- Launch video: video/capture.mjs records the app, video/render.mjs edits it. -->
<video src="https://github.com/ArioMoniri/semikap/raw/main/docs/assets/video/tamias-launch.mp4" poster="docs/assets/video/tamias-launch-poster.png" controls muted playsinline width="100%">
  <a href="docs/assets/video/tamias-launch.mp4"><img src="docs/assets/video/tamias-launch-preview.gif" width="100%" alt="TAMIAS in use on the example images that come with it. Opens the video."></a>
</video>

<p align="center"><small>The real app in about a minute: a CT mask and its volume, two models compared,
a slide with outlines, a locked plan with its results, and monitoring.
<a href="docs/assets/video/tamias-launch.mp4">Open the video</a> (MP4, 66 s, 8.5 MB, no sound).</small></p>

## Overview

TAMIAS is for radiologists, pathologists and researchers who want to know how an imaging model
does on their own cases before they rely on it. You open the images, run models on them, check and
correct what the models return, then measure the result against a reference. Images, masks and
results stay on your computer, and models run on your own CPU or GPU.

TAMIAS is a research tool. It is not a medical device, and its output is not for clinical decisions.

## Review images and run models

Open DICOM series, NIfTI and NRRD volumes, or a public study from the NCI Imaging Data Commons. A
model is an `.onnx` file plus a short JSON file that describes its input and labels
([format](docs/MODEL_LOADING.md)). Run it on the open series, then correct the mask by hand or with
Segment Anything (SAM 2.1 or MedSAM, [details](docs/SAM.md)). Export NIfTI or DICOM-SEG. The export
step lists the volume of each label in mL and the slices it is drawn on.

<picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshots/readme/review-ct-dark.png"><img src="docs/assets/screenshots/readme/review-ct-light.png" width="100%" alt="The example chest CT in the viewer with the example model's mask in green, the Export step and the label volumes table: bright_voxels, 939.4 mL, slices 1 to 41"></picture>

Library keeps your models, datasets and label lists, and runs a model over a whole dataset in one
batch. It can download a ready-made nnU-Net liver model and two public liver CT datasets.

## Pathology slides

TAMIAS opens OME-TIFF, pyramidal TIFF, Aperio SVS, Hamamatsu NDPI, Leica SCN, Ventana BIF, 3DHISTECH
MRXS, Zeiss CZI (also JPEG XR compressed), OME-Zarr folders, JPEG 2000, PNG and JPEG slides. Models run on the whole slide or on the area in view. You can
turn and mirror the slide, apply the colour profile the scanner embedded, and draw a reference and
up to three products' findings over it from GeoJSON. Display settings change the view only: models
and exports read the stored pixels. See [docs/PATHOLOGY.md](docs/PATHOLOGY.md).

DICOM whole-slide images open too, from the files or the folder of one series or streamed frame by frame from the IDC or another DICOMweb server, in JPEG (baseline, extended or lossless), JPEG-LS, JPEG 2000, High-Throughput JPEG 2000, JPEG XL, RLE or uncompressed (also deflated or big-endian), with up to 16 bits per sample.

<picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshots/readme/pathology-slide-dark.png"><img src="docs/assets/screenshots/readme/pathology-slide-light.png" width="100%" alt="The example colon H&E slide with the tissue mask of the example model drawn in green, beside the Pathology panel"></picture>

## Compare models

Compare models on the same cases with Dice, HD95, ASSD, AUC, FROC and other measures. The difference
is tested on paired cases (paired t-test, equivalence or non-inferiority, bootstrap) and the result
is given in one sentence with its 95% interval. You can also rank many models at once, or place an
AI among several human readers. Saved reports are frozen and can be reproduced. See [docs/EVALUATION.md](docs/EVALUATION.md) and
[docs/benchmark/STATS.md](docs/benchmark/STATS.md).

<picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshots/readme/compare-dark.png"><img src="docs/assets/screenshots/readme/compare-light.png" width="100%" alt="The example comparison of two made-up models on 24 cases from 18 patients: the verdict sentence, Dice +0.034 with its 95% interval, and the table of measures"></picture>

## Evaluate a product with a locked plan

Evaluate › Product evaluation checks a product on your own cases. Load a case list, the reference
and each product's outputs as CSV, TSV or .xlsx, then write the analysis plan and lock it. Results
open only after the lock, each with its n and interval. For a yes-or-no endpoint, each product
gets sensitivity, specificity and false alarms with a patient bootstrap and a Wilson interval. A
pathology plan can also score slides: continuous scores such as Ki-67 are judged by agreement at
the plan's cut-off, with Lin's CCC and ICC as secondary results, and ordinal scores such as HER2 by
exact agreement and weighted kappa. A change after the lock is kept as an amendment with its
reason, and a review queue lists every miss and false alarm the locked result counts.

A pathology plan is set up in the same form: yes or no at a threshold, or scored with its scale, cut-offs, region and readers, and optionally cell detection by class or a slide-QC product; its slide tables load beside it. Save plan file and Load a plan file move a plan as JSON. A loaded plan is a draft, shown in short lines first, and is locked in the app.

<picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshots/readme/study-results-dark.png"><img src="docs/assets/screenshots/readme/study-results-light.png" width="100%" alt="The results of a locked Ki-67 study on made-up score tables: no target was set, so no verdict; sensitivity, specificity and overall agreement at the 30% cut-off, each with its patient bootstrap and Wilson interval"></picture>

## Monitor a model in use

Monitor follows a deployed model against the radiologist's read: sensitivity and specificity first,
then agreement month by month, input drift, stop rules with an audit log, and subgroups by scanner,
site, sex and age. Records follow the ACR Assess-AI format. See [docs/MONITORING.md](docs/MONITORING.md).

<picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshots/readme/monitor-dark.png"><img src="docs/assets/screenshots/readme/monitor-light.png" width="100%" alt="Agreement with the read per month, January to June 2024, on the 200 made-up sample exams, with 95% Wilson limits as dashed lines"></picture>

## Try it on the examples

The app comes with real, public, de-identified images (a chest CT, a head and neck CT angiogram and
a colon H&E slide) and with small example models. On Home, choose **CT scan** or **Tissue slide**
and run the example model, or open the example comparison. The example models only mark bright
voxels or tissue. They are for trying the app and are not clinical models. The comparison and
monitoring examples use made-up results, and the app labels them so.

## Install and update

On a Mac, open the .dmg and drag TAMIAS to Applications. Opened straight from the .dmg or from Downloads, it offers once to move itself there.

<picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshots/readme-dmg-dark.png"><img src="docs/assets/screenshots/readme-dmg.png" width="100%" alt="The TAMIAS installer window on macOS (rendered preview): the app icon on the left, an arrow to the Applications folder on the right, and the line Drag TAMIAS to Applications"></picture>

The desktop app works offline from the
start and updates itself from signed releases, except when it was installed from .msi, .deb or
.rpm ([docs/UPDATER.md](docs/UPDATER.md)). The web app can save what it needs for offline use in
Settings › Storage.

To serve the web app to a team from one machine:

```sh
curl -fsSL https://raw.githubusercontent.com/ArioMoniri/semikap/main/install.sh | sh
```

Docker, Helm, systemd and reverse-proxy setups are in [docs/DEPLOY.md](docs/DEPLOY.md).

## Build from source

Node 22.13 or later.

```sh
npm ci           # also fetches the pinned OHIF viewer
npm run dev      # http://localhost:5173
npm test         # unit tests
npm run build && npm run e2e   # browser tests on the production build
```

See [CONTRIBUTING.md](CONTRIBUTING.md).

## Documentation

[Features](docs/FEATURES.md) · [Evaluation](docs/EVALUATION.md) ·
[Statistics](docs/benchmark/STATS.md) · [Monitoring](docs/MONITORING.md) ·
[Pathology](docs/PATHOLOGY.md) · [Segment Anything](docs/SAM.md) ·
[Foundation models](docs/FOUNDATION_MODELS.md) · [Model loading](docs/MODEL_LOADING.md) ·
[Deploy](docs/DEPLOY.md) · [Updates](docs/UPDATER.md) · [Roadmap](docs/ROADMAP.md) ·
[Security](SECURITY.md) · [Changelog](CHANGELOG.md)

## Licence and credits

TAMIAS is [Apache-2.0](LICENSE). © 2026 Ariorad Moniri and TAMIAS contributors. OHIF,
Cornerstone3D, OpenSeadragon, ONNX Runtime and Transformers.js are used under their own licences.
Model weights you download keep theirs.

Example images: the chest CT is from Lung-PET-CT-Dx (Li et al., 2020, TCIA,
[doi:10.7937/TCIA.2020.NNC2-0461](https://doi.org/10.7937/TCIA.2020.NNC2-0461)) via the NCI Imaging
Data Commons, CC BY 4.0. The colon H&E slide is from CPTAC-COAD (Clunie et al., 2024,
[doi:10.5281/zenodo.12666784](https://doi.org/10.5281/zenodo.12666784)), CC BY 4.0. The head and neck
CT angiogram is from [niivue-demo-images](https://github.com/niivue/niivue-demo-images) (BSD 2-Clause for the
repository; the image's own licence is not stated, so it is an interim test image). All three were
changed; [examples/README.md](examples/README.md) has the full
citations and every change. The creators of these collections, TCIA and IDC do not endorse TAMIAS.
The example models are CC0-1.0 or Apache-2.0 and are not trained on data.

The launch video is recorded from the app with Playwright and edited with
[Remotion](https://www.remotion.dev), which has its own [licence](https://www.remotion.dev/license).
Its sources are in [video/](video/), outside the app and its build.

Questions and bug reports go to [GitHub issues](https://github.com/ArioMoniri/semikap/issues).
For security problems, follow [SECURITY.md](SECURITY.md) instead.
