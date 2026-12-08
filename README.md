# TAMIAS

TAMIAS is a workbench for testing medical imaging AI on your own data. You open
studies or slides, run ONNX models on them and correct the output. You compare models
case by case with paired statistics, set an AI against your own readers, and watch a
deployed model over time. It runs in the browser or as a desktop app. Images and
results stay on your machine.

It is for research use. It is not a medical device, and nothing it produces is meant
for clinical decisions.

![Review: a CT series in the OHIF viewer with a model segmentation](docs/assets/screenshots/readme-radiology.png)

## What it does

The rail on the left has Home, Review, Evaluate, Monitor and Library. Home lists the
common tasks and a short checklist for a first run. Ctrl K (Cmd K on a Mac) opens a
command palette that finds any page, task or setting by name.

<p>
  <img src="docs/assets/screenshots/readme-home.png" width="49%" alt="Home: four common tasks and a first-run checklist">
  <img src="docs/assets/screenshots/readme-palette.png" width="49%" alt="Command palette: tasks and pages that match &quot;compare&quot;">
</p>

**Review.** Radiology and Pathology are the two viewers. Both have the same four steps
in the left panel: Open, Run, Segment and Export.

**Radiology.** DICOM, NIfTI and NRRD open in an embedded [OHIF](https://ohif.org)
viewer (Cornerstone3D), so window/level, MPR, measurements and the segmentation
tools are OHIF's own. Public studies can be searched and opened from the NCI
[Imaging Data Commons](https://portal.imaging.datacommons.cancer.gov/) over DICOMweb.
A model's output becomes an OHIF segmentation you can edit with brush, eraser and
threshold tools, then export as DICOM-SEG or as NIfTI on the source grid. New segments
take their names and colours from the label list you choose. Each open checks that the
viewer drew the study. If it did not, the viewer restarts once, and if it still draws
nothing the app says so instead of naming the study over a black screen.

**Pathology.** Whole-slide images (OME-TIFF, Aperio SVS including JPEG 2000, Hamamatsu
NDPI, Leica SCN, 3DHISTECH MRXS, Zeiss CZI, TIFF, JPEG 2000, PNG, JPEG) open in
OpenSeadragon, decoded on the device. Tile models run for segmentation, classification,
detection or heatmaps; measurements use the slide's microns per pixel. Files TAMIAS cannot
decode (for example CZI with JPEG XR) are refused with the conversion to use; see
[docs/PATHOLOGY.md](docs/PATHOLOGY.md#support-by-format).

**Segment Anything.** SAM 2.1 (Tiny, Base+) and MedSAM run in both modes with point
and box prompts. Weights are downloaded once from Hugging Face and cached locally.

**Comparing models.** New comparison sets one up in four steps: what to compare, the
cases, the models, then review and run. The cases can come from images you run the
models on, from a results spreadsheet, or from a dataset in Library. Each saved
comparison has its own page. Its Summary gives the verdict in one sentence, the headline
measures with their intervals, and the cases where the models disagree most. Cases,
Statistics, Subgroups and Report hold the detail.

Each model is scored against a reference (Dice, IoU, HD95, ASSD, volume difference;
AUC, Brier, calibration for classifiers; FROC for detection), and the models are
compared on the same cases:

- paired t-test on per-case differences, with effect sizes (d_z, g_av) and a
  ranking with Holm or Benjamini-Hochberg correction
- TOST equivalence and non-inferiority against a margin
- patient-level bootstrap when several cases come from one patient
- corrected resampled t for cross-validation folds, Wilcoxon, DeLong, McNemar
- decision-aware scoring: threshold-weighted Brier over the thresholds you act on,
  decision curves and net benefit
- step-level scoring of diagnostic agent traces, which separates errors a model makes
  from errors it inherits and names the cheapest fix (prompt, retrieval, or capability)

The Leaderboard shows every model scored in the profile, ranked, with the same paired
tests. When a task has results in more than one file, it says which files it counts,
and you can change the choice. By default a newer file with the same model on the same
cases replaces the older one, and files that each hold another model are paired.

A comparison can be frozen. Freezing pins the results it counts (by SHA-256), the
reference set, the label lists and the settings, so the verdict can be checked later.
A frozen comparison downloads as a reproducibility bundle: one ZIP with the hashes,
settings, statistics and method notes, with pseudonymised case ids and no images.
Check a bundle re-hashes every file and says whether it matches the freeze.

Methods and references: [docs/EVALUATION.md](docs/EVALUATION.md).

<p>
  <img src="docs/assets/screenshots/readme-comparison.png" width="49%" alt="A saved comparison: the verdict sentence, the headline measures and where the two models disagree most">
  <img src="docs/assets/screenshots/readme-leaderboard.png" width="49%" alt="Leaderboard: the runs of each model, the ranking and the paired test">
</p>

**Readers vs AI.** Import a table of reads (a row per case, a column per reader, one for
the AI and an optional reference), or use the example: 40 made-up cases read by 4
readers and an AI. The Summary places the AI on the readers' range in one sentence. A
chip says whether it is within the range, above or below it, or not clearly different.
Above or below needs the 95% interval of the AI minus the readers to leave out 0; with
the readers' majority as the reference, that interval is a BCa bootstrap over cases.
With fewer than 3 readers, or a reader with fewer than 10 cases that have a reference,
it says so and does not place the AI. Readers are kept as Reader 1, 2 and so on, and case ids as
pseudonyms. This covers these readers only. It is not a multi-reader multi-case (MRMC)
analysis, and it takes categorical reads only.

![Readers vs AI: the AI's agreement placed against the range of four readers](docs/assets/screenshots/readme-readers.png)

**Monitoring a deployed model.** Import AI results and the radiologist's read, or try
the sample records. Agreement reports kappa, PABAK and PPA/NPA with Wilson intervals,
month by month, with the values in a table under each chart. Inputs checks whether the
scanner and protocol mix changed, and, with an image encoder, whether the images did.
Alerts holds the stop rules: a running-total limit (CUSUM), a gradual shift
(Page-Hinkley), a mix shift (PSI), and chi-square and KS tests. A rule with nothing to
check says "Not checked yet", never OK. Each firing names the period it covers and
waits for a decision, which goes into a hash-chained audit log. Subgroups shows
performance by scanner, site, sex and age. The record format follows the ACR Assess-AI
registry. Identifiers are pseudonymised with a per-profile salt before they are stored.
See [docs/MONITORING.md](docs/MONITORING.md).

![Monitor: agreement between the AI and the radiologist's read, by month](docs/assets/screenshots/readme-monitor.png)

**Library.** Models, datasets and label lists for the profile, in one place. Adding a
model runs an ONNX check before anything is saved. You can add model card details
(source, intended use, limitations), and removing a model names the comparisons that
use it. A dataset is a case list read from a DICOM folder on this device; pixel data
and file names are not stored. Reading the folder again after a change adds a version. Label lists hold label
names, colours and guidelines, and scores record which list they were made with.

![Library: three models, one open with its intended use and limitations](docs/assets/screenshots/readme-library.png)

**Foundation models.** Embedding models (DINOv2, RAD-DINO, BiomedCLIP, I-JEPA, the
V-JEPA 2 encoder on still images), JEPA world models (V-JEPA 2 with its predictor,
exported with `scripts/vjepa2`), small vision-language models such as SmolVLM, and
Florence-2 for captions, detection and grounding run locally through ONNX Runtime Web or
Transformers.js. They are added in Library, run from Review, and benchmarked in
Evaluate. Larger VLMs like MedGemma need a GPU with 8 GB or more and are untested.
Benchmarks include kNN and linear-probe accuracy, retrieval, representation quality
(RankMe, alignment and uniformity, CKA), latent prediction error for world models, VQA
accuracy for VLMs, and object hallucination (CHAIR, POPE) for captions and detections.
Licences are shown and gated per model. See [docs/FOUNDATION_MODELS.md](docs/FOUNDATION_MODELS.md).

## What stays local

- No image, mask, result or identifier is sent anywhere. The only network requests
  are ones you start: model and example downloads, and IDC reads.
- The content security policy allows exactly those hosts, and a CI test
  (`tests/onprem-invariant.test.ts`, `tests/csp.test.ts`) fails if code adds another.
- Profiles, model registry, recent files, foundation-model settings, benchmark runs and
  monitoring records are stored in the browser (localStorage, IndexedDB, OPFS) per
  profile. A profile can have a passphrase. Deleting a profile removes its data.
- Two tabs of one profile take turns when they save results, and each tab reads the
  results again after another tab changes them, so neither shows or exports old ones.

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

Screenshots of every workspace in both themes are in [docs/assets/screenshots](docs/assets/screenshots/).
After `npm run build`, `npm run e2e` regenerates them with `UPDATE_SCREENSHOTS=1`
(workspaces) or `UPDATE_README_SCREENSHOTS=1` (the ones above, from the bundled
examples only).

## Licence

[Apache-2.0](LICENSE). © 2026 Ariorad Moniri and TAMIAS contributors.

OHIF, Cornerstone3D, OpenSeadragon, ONNX Runtime and Transformers.js are used under
their own licences. Model weights you download keep theirs; TAMIAS shows each
model's licence and marks non-commercial ones.
