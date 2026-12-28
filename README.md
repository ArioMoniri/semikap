<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/design/logo/kit/tamias-lockup-horizontal-dark.svg">
    <img alt="TAMIAS" src="docs/design/logo/kit/tamias-lockup-horizontal.svg" height="44">
  </picture>
</h1>

<!-- Launch video: video/capture.mjs records the app, video/render.mjs edits it with Remotion. -->
<video src="https://github.com/ArioMoniri/semikap/raw/main/docs/assets/video/tamias-launch.mp4" poster="docs/assets/video/tamias-launch-poster.png" controls muted playsinline width="720">
  <a href="docs/assets/video/tamias-launch.mp4"><img src="docs/assets/video/tamias-launch-preview.gif" width="720" alt="TAMIAS in use: the example chest CT with the example model's mask and its volume, the verdict of two models compared on 24 example cases, and the colon slide with its tissue mask, turned and mirrored. Opens the full video."></a>
</video>

[Watch the launch video](docs/assets/video/tamias-launch.mp4) (MP4, 66 s, 8.5 MB, no sound): open a CT
and run a model, compare two models, run a model on a slide, lock a product evaluation plan, and
monitor a model in use. Everything in it is the real app on the examples that come with it.

**Test medical imaging AI on your own images, on your own computer.**

Open a CT, MR or pathology slide, run an ONNX model on it, check and correct the result in a
standard viewer, then compare models with paired statistics. Your images never leave the device.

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
The app updates itself from signed releases, except when installed from .msi, .deb or .rpm.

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
   tissue is painted green.
3. **Your own files.** Drop DICOM, NIfTI, NRRD or a slide file on **Open files**. DICOM
   whole-slide images are not supported yet; convert them to OME-TIFF first.

The example models only mark bright areas. They are for trying the app, not clinical models.

## What you can do

| | |
|---|---|
| **Review** | View CT and MR in the OHIF viewer and slides in OpenSeadragon. Run your models, segment with Segment Anything (SAM 2.1, MedSAM), correct by hand, and export NIfTI or DICOM-SEG with label volumes. Open public studies from the NCI Imaging Data Commons. |
| **Evaluate** | Compare models on the same cases: Dice, HD95, AUC, FROC and more; paired t-tests, equivalence and non-inferiority, bootstrap; ranking many models at once; readers vs AI; frozen, reproducible reports. |
| **Monitor** | Follow a deployed model over time against the radiologist's read: agreement, input drift, stop rules with an audit log, and subgroups. Records follow the ACR Assess-AI format. |
| **Library** | Keep your models, datasets and label lists. Download a ready-made nnU-Net liver model (one fold or a 5-fold ensemble) and two public liver CT datasets, and run your models over them in one batch. Embedding and small vision-language models (DINOv2, RAD-DINO, BiomedCLIP, JEPA, SmolVLM, Florence-2) run here too. |

Press **Ctrl K** (**Cmd K** on a Mac) to find any page or task. The full tour, with
screenshots, is in [docs/FEATURES.md](docs/FEATURES.md).

<p>
  <img src="docs/assets/screenshots/readme-comparison.png" width="49%" alt="A saved comparison of the made-up example scores (labelled as such in the app): the verdict sentence, the headline measures and where the two models disagree most">
  <img src="docs/assets/screenshots/readme-pathology.png" width="49%" alt="The real colon slide with the tissue mask drawn in green">
</p>

## New in 0.20

- **Segment with SAM.** The outline shows on the image as you place points and boxes. Keep
  adds it to the chosen label. Undo and Ctrl Z take it back.
- **Open a case from Evaluate.** In a comparison run on images, "Open in Review" shows the
  case with both models' masks in two colours, and a link back to the comparison.
- **An example comparison from real images.** Step 1 of New comparison (or "Run two test models
  on the chest CT" in the palette): two test models on the chest CT that comes with the app.
  Home's "Try the example comparison" opens the 24-case example, which gives a verdict.
- **DICOM-SEG type.** Export as classic binary (read by most PACS) or as a label map (smaller,
  newer readers only).
- **Restore your work.** Masks not yet exported are kept on your computer. After a reload or a
  crash, the app offers to restore them.
- **NIfTI.** Files open in the background, so the page stays responsive. A file with no
  orientation in its header opens the way FSL and nibabel read it, with a note. Images with
  empty (NaN) background now run: the empty voxels are filled with the lowest value.
- **Faster repeat runs.** A model stays loaded between runs and between cases of a batch.
- **New logo.** The macOS installer window now shows where to drag the app.

<p>
  <img src="docs/assets/screenshots/readme-sam.png" width="49%" alt="Segment with SAM on the head and neck CT angiogram: one vessel kept, and the outline of the next one shown before Keep">
  <img src="docs/assets/screenshots/readme-open-in-review.png" width="49%" alt="A case of the example comparison opened in Review: the chest CT with both models' masks in blue and orange">
</p>
<img src="docs/assets/screenshots/readme-restore.png" width="98%" alt="After a reload: Restore your work on chest_ct.nii.gz? 1 mask was not exported when the page closed. With Restore and Discard">

All changes are in the [CHANGELOG](CHANGELOG.md).

## Good to know

- **Research only.** TAMIAS is not a medical device. Don't use its output for clinical
  decisions.
- **Private.** Images, masks and results are stored on your device, and models run on your
  own CPU or GPU. The app only goes online when you ask it to: to download a model or
  example, or to read the public archive.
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
