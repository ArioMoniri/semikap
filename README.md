<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/design/logo/kit/tamias-lockup-horizontal-dark.svg">
    <img alt="TAMIAS" src="docs/design/logo/kit/tamias-lockup-horizontal.svg" height="44">
  </picture>
</h1>

<!-- Launch video: video/capture.mjs records the app, video/render.mjs edits it with Remotion. -->
<video src="https://github.com/ArioMoniri/semikap/raw/main/docs/assets/video/tamias-launch.mp4" poster="docs/assets/video/tamias-launch-poster.png" controls muted playsinline width="720">
  <a href="docs/assets/video/tamias-launch.mp4"><img src="docs/assets/video/tamias-launch-preview.gif" width="720" alt="TAMIAS in use: the example chest CT with the example model's mask and its volume, the verdict of two models compared on 24 example cases, and the colon slide with reference and product outlines. Opens the full video."></a>
</video>

[Watch the launch video](docs/assets/video/tamias-launch.mp4) (MP4, 66 s, 8.5 MB, no sound). It shows
the chest CT with a model's mask and its volume, a paired comparison of two models on 24 cases, the colon
slide with reference and product outlines, its colour profile switched on, turned and mirrored, a study
plan locked before any result, the scored results of a locked Ki-67 study and its review queue, and a
model followed month by month in Monitor. It is the real app, recorded on the examples that come with it.

**Test medical imaging AI on your own images, on your own computer.**

Open a CT, MR or pathology slide, run an ONNX model on it, and check and correct the result. Compare
models with paired statistics, or evaluate a product against an analysis plan that you lock before you
see any result. Your images never leave the device.

<img src="docs/assets/tamias-hero.gif" width="400" alt="The example chest CT that comes with the app: the right lung is outlined in blue, then the left lung in orange, and both are lightly filled">

<p><small>The example chest CT, with both lungs outlined from the image (air below −400 HU), not by a
model. The same animation is on the <a href="https://ariomoniri.github.io/semikap/">project page</a>.</small></p>

<p>
  <a href="https://github.com/ArioMoniri/semikap/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/ArioMoniri/semikap?style=flat-square&label=latest%20release"></a>
  <a href="LICENSE"><img alt="Licence: Apache-2.0" src="https://img.shields.io/badge/licence-Apache--2.0-blue?style=flat-square"></a>
</p>

## Download

<p align="center">
<!-- buttons:start (written by scripts/make-buttons.py) -->
  <a href="https://github.com/ArioMoniri/semikap/releases/latest/download/Tamias_aarch64.dmg"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/buttons/download-macos-arm64-dark.svg"><img alt="Download the Mac DMG for Apple silicon" src="docs/assets/buttons/download-macos-arm64-light.svg" width="169" height="50"></picture></a>
  <a href="https://github.com/ArioMoniri/semikap/releases/latest/download/Tamias_x64.dmg"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/buttons/download-macos-x64-dark.svg"><img alt="Download the Mac DMG for Intel" src="docs/assets/buttons/download-macos-x64-light.svg" width="169" height="50"></picture></a>
  <a href="https://github.com/ArioMoniri/semikap/releases/latest/download/Tamias_x64-setup.exe"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/buttons/download-windows-dark.svg"><img alt="Download the Windows installer" src="docs/assets/buttons/download-windows-light.svg" width="169" height="50"></picture></a>
  <a href="https://github.com/ArioMoniri/semikap/releases/latest/download/Tamias_amd64.AppImage"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/buttons/download-linux-dark.svg"><img alt="Download the Linux AppImage" src="docs/assets/buttons/download-linux-light.svg" width="169" height="50"></picture></a>
<!-- buttons:end -->
</p>

<p align="center"><small>CT · MR · pathology slides · ONNX models — free · private, images stay on your computer ·
macOS on Apple silicon and Intel · Windows x64 · Linux x86-64</small></p>

Each button downloads the release currently marked latest; its version is in the badge above.
Other formats: [Windows .msi](https://github.com/ArioMoniri/semikap/releases/latest/download/Tamias_x64_en-US.msi) ·
[Linux .deb](https://github.com/ArioMoniri/semikap/releases/latest/download/Tamias_amd64.deb) ·
[Linux .rpm](https://github.com/ArioMoniri/semikap/releases/latest/download/Tamias_x86_64.rpm) ·
[all releases](https://github.com/ArioMoniri/semikap/releases).
The [project page](https://ariomoniri.github.io/semikap/) has the same buttons and a
[practice run of the Mac install step](https://ariomoniri.github.io/semikap/install.html).

The desktop app updates itself from signed releases, except when installed from .msi, .deb or .rpm.
When a new version is out, a one-line banner above the status bar says so, with What's new, Install
and restart, and Later. Later skips that version only. Settings › About › Updates shows the release
notes and the download's progress. See [docs/UPDATER.md](docs/UPDATER.md).

On a Mac, open the .dmg and drag TAMIAS to Applications:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshots/readme-dmg-dark.png">
  <img src="docs/assets/screenshots/readme-dmg.png" width="480" alt="The TAMIAS installer window on macOS (rendered preview): under the line Drag TAMIAS to Applications, the app icon on the left, a line with an arrowhead to the Applications folder on the right, both labels on one slate band, and the note Research use only. Not a medical device at the bottom">
</picture>

> **Updating from 0.16.x?** After the update to 0.17.0 the desktop app's stored data starts
> empty. Export your results first (Benchmark › Comparison › JSON), then add the file in
> Evaluate › Many models. See the [CHANGELOG](CHANGELOG.md).

![A real chest CT in the viewer with a model's segmentation, the DICOM-SEG type choice and the label volumes table](docs/assets/screenshots/readme-radiology.png)

## Try it in a minute

The app comes with real, public, de-identified example images, so you need nothing else:

1. **Chest CT.** On Home, click **CT scan**, then **Run the example model**. The mask
   appears in the viewer, and the Export step shows its volume in mL.
2. **Pathology slide.** On Home, click **Tissue slide**, then **Run on whole slide**. The
   tissue is painted green. Turn the slide with `[` and `]` and mirror it with `M`; the mask
   stays on the tissue.
3. **Two models compared.** On Home, click **Try the example comparison**. It opens 24 made-up
   cases and gives a verdict in one sentence.
4. **Your own files.** Drop DICOM, NIfTI, NRRD or a slide file on **Open files**. DICOM
   whole-slide images are not supported yet; convert them to OME-TIFF first.

The example models only mark bright areas or tissue. They are for trying the app, not clinical models.

## What you can do

| | |
|---|---|
| **Review** | View CT, MR and other DICOM series, NIfTI and NRRD volumes, and pathology slides. Run your own models, segment with Segment Anything (SAM 2.1, MedSAM), correct by hand, and export NIfTI or DICOM-SEG with label volumes. A slice map shows on which slices each label is drawn. Open public studies from the NCI Imaging Data Commons. |
| **Pathology** | Open OME-TIFF, pyramidal TIFF, Aperio SVS, Hamamatsu NDPI, Leica SCN, 3DHISTECH MRXS, Zeiss CZI, JPEG 2000, PNG and JPEG slides. Run a model on the whole slide or the visible area, turn and mirror the slide, and draw a reference and up to three products' findings over it. Change brightness, contrast and gamma, or apply the colour profile the scanner embedded. These change the view only. |
| **Evaluate** | Compare models on the same cases with Dice, HD95, AUC, FROC and more. Use paired t-tests, equivalence and non-inferiority tests and the bootstrap, rank many models at once, or place an AI among several readers. Reports are frozen and can be reproduced. |
| **Product evaluation** | Load a case list, the reference and the outputs of several products. Write the analysis plan and lock it. Results open only after the lock, and each one has its n, unit and interval. A review queue lists every miss and false alarm the locked result counts. |
| **Monitor** | Follow a deployed model over time against the radiologist's read: sensitivity and specificity first, then agreement, input drift, stop rules with an audit log, and subgroups. Records follow the ACR Assess-AI format. |
| **Library** | Keep your models, datasets and label lists. Download a ready-made nnU-Net liver model (one fold or a 5-fold ensemble) and two public liver CT datasets, and run your models over them in one batch. Embedding and small vision-language models (DINOv2, RAD-DINO, BiomedCLIP, JEPA, SmolVLM, Florence-2) run here too. |

Press **Ctrl K** (**Cmd K** on a Mac) to find any page or task. The full tour, with
screenshots, is in [docs/FEATURES.md](docs/FEATURES.md).

<p>
  <img src="docs/assets/screenshots/readme-comparison.png" width="49%" alt="A saved comparison of the made-up example scores (labelled as such in the app): the verdict sentence, the headline measures and where the two models disagree most">
  <img src="docs/assets/screenshots/readme-pathology.png" width="49%" alt="The real colon slide with the tissue mask drawn in green">
</p>
<p>
  <img src="docs/assets/screenshots/readme-sam.png" width="49%" alt="Segment with SAM on the head and neck CT angiogram: one vessel kept, and the outline of the next one shown before Keep">
  <img src="docs/assets/screenshots/readme-open-in-review.png" width="49%" alt="A case of the example comparison opened in Review: the chest CT with both models' masks in blue and orange">
</p>

## New in 0.22

### Product evaluation with a locked plan

Evaluate › Product evaluation is for checking a product on your own cases before you rely on it.

- **Import.** Load a case list, the reference and each product's outputs as CSV, TSV or .xlsx,
  with optional box files (COCO, GeoJSON or TAMIAS CSV/JSON). Pathology studies load a slide list
  with each slide's SHA-256. Columns that look like identifiers are refused, and ids are replaced
  by pseudonyms. Before the lock the page shows data checks only, never a result.
- **Plan and lock.** The plan sets the intended use, each product's threshold, the primary
  endpoint and its target, how missing outputs count, one pre-specified subgroup, the site case
  mix and the bootstrap. Locking it records the plan, the hash of every file and an audit chain.
  A change after the lock is an amendment with a written reason. An amendment made after the
  results were opened is marked so in red.
- **Results.** Per product: sensitivity, specificity and false alarms with a patient bootstrap
  and a Wilson interval, intention-to-diagnose first. Exact McNemar and the paired AUC difference
  are given for a pair of products. A verdict is given only against the plan's target. Large
  studies are worked out in the background, with a Cancel button.
- **Review queue.** Every miss and false alarm of the locked result, plus 10 % of the correct
  cases as controls, in an order fixed by the lock hash. Products are shown as "Product 1" and
  "Product 2", never by name. Blind first look hides what the item is until you record a first
  impression. J and K move between items, and 1 to 9 pick a category. With the exam's images or the
  slide open, an item opens in Radiology at its slice or in Pathology at its region. Decisions go into the audit chain and never change the locked
  numbers.

<p>
  <img src="docs/assets/screenshots/readme-study-results.png" width="49%" alt="The results of a locked Ki-67 study on made-up score tables: no target was set, so no verdict; the scope line; and sensitivity, specificity and overall agreement at the primary 30% cut-off, each with its patient bootstrap and Wilson interval and its n">
  <img src="docs/assets/screenshots/readme-review-queue.png" width="49%" alt="The review queue of the same study: four items not shown yet, blind first look on, and the first item asking for Finding present, No finding or Cannot tell before anything else is shown">
</p>

### Scored endpoints

A pathology plan can score slides on a scale instead of yes or no:

- **Continuous scores** such as Ki-67 %, H-score and PD-L1 TPS. The primary result is agreement
  at the plan's cut-off. Bland–Altman, Lin's CCC and ICC(A,1) are given as secondary results.
- **Ordinal scores** such as HER2 0 to 3+ and Gleason Grade Groups, with the confusion table,
  exact agreement and weighted kappa.
- **PPV and NPV** at up to five prevalences declared in the plan, next to the study's own.
- **Scoring region check.** Whether the reference and each product scored inside the region the
  plan locked, per slide.
- **Slide QC.** The flags of a QC product (blur or folds, for example) against a QC reference, per
  slide and per tile, and the primary result with and without the flagged slides.
- **Cell classes.** Positive, negative and excluded cells of an immunostain, with detection
  results per class and the positive-cell index per slide.
- **Readers against the product.** The product minus the readers' mean, and agreement between the
  readers as context. No p-value.

Each number is checked against R and against an exact bootstrap on small studies.

### Pathology

- **Overlays.** Draw the reference and up to three products' boxes, points and polygons from
  GeoJSON or TAMIAS box files, in pixels or µm. The file is read in the background and only what is on
  screen is drawn, with dots when zoomed out, so a file of 20 000 polygons and 50 000 points does
  not hold the page. Overlays are read-only.
- **Display.** Apply the slide's embedded colour profile, and set brightness, contrast and gamma.
  Models and exports still use the stored pixels, and the Current view PNG's caption states the
  settings.
- **Turn and mirror** with the toolbar or `[`, `]` and `M`. Masks, outlines, the ruler and the
  cursor readout stay on the tissue.
- **Locked slides.** A slide opened for a study is checked against the study's slide list by its
  SHA-256.
- **Channels and focal planes.** Fluorescence slides and z-stacks say which channel or plane is
  shown. A model runs on them only when its manifest names the channel or plane it takes. NDPI
  slides show the plane at the scan's focus.
- Slides with non-square pixels run at the resolution of each axis. Tiles are decoded in the
  background, so zooming and panning a large slide no longer holds the page.

<img src="docs/assets/screenshots/readme-pathology-overlays.png" width="98%" alt="The real colon slide, saved with a test colour profile, with the reference's regions, boxes and points in yellow and two products' points in blue and orange. The key names them Reference, Product 1 and Product 2. The Display panel has the colour profile switched on and contrast at 1.10">

### Also new

- **Review.** SAM propagation goes each way on its own. It stops where nothing is found or where
  the outline changes size more than 3 times (the default), and marks the slices it wrote "to
  check".
- **Monitor.** The overview leads with sensitivity and specificity against the read, each with
  its 95% CI. A failed AI output counts as a negative call by default, so a failure on a positive
  exam is a miss; Agreement has a view without failures. Drift checks and registry reports still
  leave failed outputs out.
- **Desktop.** The update banner described under Download, and a redrawn macOS installer window.
- **Project page.** [ariomoniri.github.io/semikap](https://ariomoniri.github.io/semikap/) has the
  download buttons and the install practice run. It loads nothing from other sites.

### Not there yet

- There is no form to create a scored plan, and no way to import a plan file. The plan form shows
  a scored endpoint in words, read-only. The same holds for detection metrics, slide QC, cell
  classes and readers: the results engine and the results page handle them, but a study with them
  cannot yet be set up in the app.
- DICOM whole-slide images do not open in any view. The app says so and suggests converting the
  slide to OME-TIFF.
- Exam-level radiology studies have no lesion-level items in the review queue.

All changes are in the [CHANGELOG](CHANGELOG.md).

## Good to know

- **Research only.** TAMIAS is not a medical device. Don't use its output for clinical
  decisions.
- **Private.** Images, masks and results are stored on your device, and models run on your
  own CPU or GPU. The app only goes online when you ask it to: to download a model or
  example, or to read the public archive.
- **Restore your work.** Masks not yet exported are kept on your computer. After a reload or a
  crash, the app offers to restore them.

  <img src="docs/assets/screenshots/readme-restore.png" width="98%" alt="After a reload: Restore your work on chest_ct.nii.gz? 1 mask was not exported when the page closed. With Restore and Discard">
- **Offline.** The desktop app works offline from the start. In the web app, Settings ›
  Storage › Offline use saves everything it needs.
- **Your own models.** TAMIAS ships no clinical models. A model is an `.onnx` file plus a
  short JSON file that describes it; see [docs/MODEL_LOADING.md](docs/MODEL_LOADING.md).

## Host it for a team

To serve the web app from one machine:

```sh
curl -fsSL https://raw.githubusercontent.com/ArioMoniri/semikap/main/install.sh | sh
```

Docker, Helm, systemd and reverse-proxy setups are in [docs/DEPLOY.md](docs/DEPLOY.md).

## Develop

Node 22.13 or later.

```sh
npm ci           # also fetches the pinned OHIF viewer
npm run dev      # http://localhost:5173
npm test         # unit tests
npm run build && npm run e2e   # browser tests on the production build
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for the rest.

## Documentation

[Features](docs/FEATURES.md) · [Evaluation](docs/EVALUATION.md) ·
[Statistics](docs/benchmark/STATS.md) · [Monitoring](docs/MONITORING.md) ·
[Pathology](docs/PATHOLOGY.md) · [Segment Anything](docs/SAM.md) ·
[Foundation models](docs/FOUNDATION_MODELS.md) · [Model loading](docs/MODEL_LOADING.md) ·
[Deploy](docs/DEPLOY.md) · [Updates](docs/UPDATER.md) · [Roadmap](docs/ROADMAP.md) ·
[Security](SECURITY.md) · [Changelog](CHANGELOG.md)

## Licence and credits

TAMIAS is [Apache-2.0](LICENSE). © 2026 Ariorad Moniri and TAMIAS contributors. OHIF,
Cornerstone3D, OpenSeadragon, ONNX Runtime and Transformers.js are used under their own
licences. Model weights you download keep theirs.

Example images (full citations and every change made are in [examples/README.md](examples/README.md)):

- **Chest CT**, `examples/real/chest_ct.nii.gz`, from Lung-PET-CT-Dx (Li, Wang, Li, Lu,
  HuangFu and Wang, 2020, The Cancer Imaging Archive, https://doi.org/10.7937/TCIA.2020.NNC2-0461),
  obtained from the NCI Imaging Data Commons. CC BY 4.0. Changed: converted to NIfTI,
  cropped, downsampled and clipped below -1024 HU; see [examples/real/README.md](examples/real/README.md).
- **Colon H&E slide**, `examples/pathology/colon_he_cptac_coad.jpg`, from Clunie et al. (2024),
  DICOM converted Slide Microscopy images for the CPTAC-COAD collection, Zenodo,
  https://doi.org/10.5281/zenodo.12666784. CC BY 4.0. Changed: one level cropped and saved as
  JPEG; see [examples/pathology/README.md](examples/pathology/README.md).
- **Head and neck CT angiogram**, `examples/CT_AVM.nii.gz`, from
  [niivue-demo-images](https://github.com/niivue/niivue-demo-images) (BSD 2-Clause; the image's
  own licence is not stated, so it is an interim test image only).

Launch video: recorded from the app with Playwright and edited with
[Remotion](https://www.remotion.dev) (zoom on clicks and the cursor are drawn in the style of
[Recordly](https://github.com/webadderallorg/Recordly); no Recordly code is used). Remotion is
free for individuals and for companies of up to 3 people; a larger company that renders the
video needs a [Remotion company licence](https://www.remotion.dev/license). The sources are in
[video/](video/), outside the app and its build. No music.

The creators of these collections, TCIA and IDC do not endorse TAMIAS or this use. The
example models are CC0-1.0 or Apache-2.0, are not trained on data and are not clinical models.

## Contact

Questions and bug reports: [GitHub issues](https://github.com/ArioMoniri/semikap/issues).
For security problems, follow [SECURITY.md](SECURITY.md) instead of opening a public issue.
