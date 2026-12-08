# TAMIAS

TAMIAS is a workbench for testing medical imaging AI on your own data. You open
studies or slides, run ONNX models on them, correct the output, and compare models
case by case with paired statistics. It runs in the browser or as a desktop app.
Images and results stay on your machine.

It is for research use. It is not a medical device, and nothing it produces is meant
for clinical decisions.

![Radiology workspace: CT series in the OHIF viewer with a model segmentation](docs/assets/screenshots/readme-radiology.png)

## What it does

Radiology and Pathology are the two viewers under **Review**. Both have the same four
steps in the left panel: Open, Run, Segment and Export.

**Radiology.** DICOM, NIfTI and NRRD open in an embedded [OHIF](https://ohif.org)
viewer (Cornerstone3D), so window/level, MPR, measurements and the segmentation
tools are OHIF's own. Public studies can be searched and opened from the NCI
[Imaging Data Commons](https://portal.imaging.datacommons.cancer.gov/) over DICOMweb.
A model's output becomes an OHIF segmentation you can edit with brush, eraser and
threshold tools, then export as DICOM-SEG or as NIfTI on the source grid.

**Pathology.** Whole-slide images (OME-TIFF, Aperio SVS including JPEG 2000, Hamamatsu
NDPI, Leica SCN, 3DHISTECH MRXS, Zeiss CZI, TIFF, JPEG 2000, PNG, JPEG) open in
OpenSeadragon, decoded on the device. Tile models run for segmentation, classification,
detection or heatmaps; measurements use the slide's microns per pixel. Files TAMIAS cannot
decode (for example CZI with JPEG XR) are refused with the conversion to use; see
[docs/PATHOLOGY.md](docs/PATHOLOGY.md#support-by-format).

**Segment Anything.** SAM 2.1 (Tiny, Base+) and MedSAM run in both modes with point
and box prompts. Weights are downloaded once from Hugging Face and cached locally.

**Comparing models.** Score each model against a reference (Dice, IoU, HD95, ASSD,
volume difference; AUC, Brier, calibration for classifiers; FROC for detection) and
compare them on the same cases:

- paired t-test on per-case differences, with effect sizes (d_z, g_av) and a
  leaderboard ranked by t with Holm or Benjamini-Hochberg correction
- TOST equivalence and non-inferiority against a margin
- patient-level bootstrap when several cases come from one patient
- corrected resampled t for cross-validation folds, Wilcoxon, DeLong, McNemar
- decision-aware scoring: threshold-weighted Brier over the thresholds you act on,
  decision curves and net benefit
- step-level scoring of diagnostic agent traces, which separates errors a model makes
  from errors it inherits and names the cheapest fix (prompt, retrieval, or capability)

Methods and references: [docs/EVALUATION.md](docs/EVALUATION.md).

![Evaluate workspace: paired comparison of three models](docs/assets/screenshots/readme-benchmark.png)

**Monitoring a deployed model.** Import AI results and the radiologist's read, and
TAMIAS reports agreement (kappa, PABAK, PPA/NPA with Wilson intervals), drift over
time (chi-square, PSI, CUSUM, Page-Hinkley), and subgroup performance, modelled on the
ACR Assess-AI registry. Identifiers are pseudonymised with a per-profile salt before
they are stored. See [docs/MONITORING.md](docs/MONITORING.md).

![Monitoring: agreement between the AI and the radiologist's read, by month](docs/assets/screenshots/readme-monitoring.png)

**Foundation models.** Embedding models (DINOv2, RAD-DINO, BiomedCLIP, I-JEPA, the
V-JEPA 2 encoder on still images), JEPA world models (V-JEPA 2 with its predictor,
exported with `scripts/vjepa2`), small vision-language models such as SmolVLM, and
Florence-2 for captions, detection and grounding run locally through ONNX Runtime Web or
Transformers.js. Larger VLMs like MedGemma need a GPU with 8 GB or more and are untested. Benchmarks include kNN and
linear-probe accuracy, retrieval, representation quality (RankMe, alignment and
uniformity, CKA), latent prediction error for world models, VQA accuracy for VLMs, and
object hallucination (CHAIR, POPE) for captions and detections.
Licences are shown and gated per model. See [docs/FOUNDATION_MODELS.md](docs/FOUNDATION_MODELS.md).

## What stays local

- No image, mask, result or identifier is sent anywhere. The only network requests
  are ones you start: model and example downloads, and IDC reads.
- The content security policy allows exactly those hosts, and a CI test
  (`tests/onprem-invariant.test.ts`, `tests/csp.test.ts`) fails if code adds another.
- Profiles, model registry, recent files, foundation-model settings, benchmark runs and
  monitoring records are stored in the browser (localStorage, IndexedDB, OPFS) per
  profile. A profile can have a passphrase. Deleting a profile removes its data.

## Running it

Desktop installers for macOS, Windows and Linux are on the
[releases page](https://github.com/ArioMoniri/semikap/releases/latest). Installed apps
update themselves from signed releases ([docs/UPDATER.md](docs/UPDATER.md)).

To serve it to a department from one machine:

```sh
curl -fsSL https://raw.githubusercontent.com/ArioMoniri/semikap/main/install.sh | sh
```

This clones the repository, builds it and starts the static server; the port is
printed as `TAMIAS_PORT=<port>`. Docker (`docker compose up -d --build`), Helm
(`deploy/helm/tamias`) and systemd setups, reverse-proxy settings and the
configuration table are in [docs/DEPLOY.md](docs/DEPLOY.md). The server must send
`Cross-Origin-Opener-Policy` and `Cross-Origin-Embedder-Policy` for multi-threaded
inference; the bundled server does.

For development:

```sh
npm ci
npm run dev        # http://localhost:5173
npm test           # unit tests
npm run e2e        # Playwright, against the production build
```

`npm ci` also downloads the pinned OHIF release and copies it into the build
(`scripts/vendor-ohif.mjs`).

## Bringing a model

TAMIAS ships no model weights. A model is an `.onnx` file plus a JSON manifest that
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

Inference uses WebGPU where available, then WebNN, then multi-threaded WASM.
[docs/MODEL_LOADING.md](docs/MODEL_LOADING.md) covers SAM checkpoints, MONAI exports
and why nnU-Net ensembles are run elsewhere. [examples/](examples/) has a CT volume, a
small threshold model and its manifest for a first run.

## Documentation

| | |
|---|---|
| [ROADMAP](docs/ROADMAP.md) | Goals for v1, phases, definition of done |
| [EVALUATION](docs/EVALUATION.md) | Paired comparison, decision-aware scoring, trace scoring |
| [STATS](docs/benchmark/STATS.md) | Statistical tests and their reference values |
| [MONITORING](docs/MONITORING.md) | Concordance, drift, subgroups, reporting checklists |
| [FOUNDATION_MODELS](docs/FOUNDATION_MODELS.md) | Embedding, world-model and VLM runtimes and benchmarks |
| [PATHOLOGY](docs/PATHOLOGY.md) | Slide formats, tile inference, calibration |
| [SAM](docs/SAM.md) | Segment Anything in both modes |
| [MODEL_LOADING](docs/MODEL_LOADING.md) | Manifests and model sources |
| [DEPLOY](docs/DEPLOY.md) | Server, container and desktop deployment |
| [UPDATER](docs/UPDATER.md), [SIGNING](docs/SIGNING.md) | Desktop releases and code signing |
| [CONTRIBUTING](CONTRIBUTING.md), [SECURITY](SECURITY.md) | How to contribute, threat model |
| [CHANGELOG](CHANGELOG.md) | Release notes |

Screenshots of every workspace in both themes are in [docs/assets/screenshots](docs/assets/screenshots/);
`npm run e2e` regenerates them with `UPDATE_SCREENSHOTS=1` (workspaces) or
`UPDATE_README_SCREENSHOTS=1` (the ones above).

## Licence

[Apache-2.0](LICENSE). © 2026 Ariorad Moniri and TAMIAS contributors.

OHIF, Cornerstone3D, OpenSeadragon, ONNX Runtime and Transformers.js are used under
their own licences. Model weights you download keep theirs; TAMIAS shows each
model's licence and marks non-commercial ones.
