# TAMIAS features

The full tour of what the app does. For a short introduction and downloads, see the
[README](../README.md).

The rail on the left has Home, Review, Evaluate, Monitor and Library. Home lists common
tasks and a short Get started checklist. Ctrl K (Cmd K on a Mac) opens a command palette
that finds any page, task or setting by name.

<p>
  <img src="assets/screenshots/readme-home.png" width="49%" alt="Home: common tasks and the Get started checklist">
  <img src="assets/screenshots/readme-palette.png" width="49%" alt="Command palette: tasks and pages that match &quot;compare&quot;">
</p>

## Review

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
[CHANGELOG-0.17.0-details.md](CHANGELOG-0.17.0-details.md) says which results to run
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
fields (format `tamias.labels.v1`, described in [EVALUATION.md](EVALUATION.md)).
After each save the step shows "Saved <file name> (<size>)".

**Which DICOM-SEG type.** Export asks for the DICOM-SEG type:

- **Classic binary** (the default; Segmentation Storage, 1.2.840.10008.5.1.4.1.1.66.4): one
  1-bit frame per segment and slice, uncompressed. Most PACS and DICOM tools read it, and
  segments may overlap. Pick this unless you know the reader takes label maps.
- **Label map** (Label Map Segmentation Storage, 1.2.840.10008.5.1.4.1.1.66.7): one value
  per voxel, RLE compressed, so the file is smaller, but only recent viewers and tools read
  it and a voxel holds one segment. A segmentation whose segments overlap is saved as
  classic binary even when label map is chosen, and the step says so.

Both are checked on the example CT by `node scripts/check-dicom-seg.mjs <file>` (the
attributes PS3.3 requires, and the voxels of each segment) in the end-to-end tests, and can
be read back with highdicom by `python3 scripts/check_dicom_seg.py <file>`. The binary file
loads back into the viewer with the same voxels. Not claimed: tested against any particular
PACS.

**Pathology.** Whole-slide images (OME-TIFF, Aperio SVS including JPEG 2000, Hamamatsu NDPI,
Leica SCN, 3DHISTECH MRXS, Zeiss CZI, TIFF, JPEG 2000, PNG, JPEG) open in OpenSeadragon,
decoded on the device. Tile models run for segmentation, classification, detection or
heatmaps, on the whole slide or the visible area. Measurements use the slide's microns per
pixel. Files TAMIAS cannot decode are refused with the conversion to use; see
[PATHOLOGY.md](PATHOLOGY.md#support-by-format). DICOM whole-slide images open in Pathology
(JPEG baseline, JPEG 2000 or uncompressed; see [PATHOLOGY.md](PATHOLOGY.md#dicom-whole-slide-images)). One channel and one focal plane are shown; the slide details
say which when the file holds more, and a model runs on such a slide only when its manifest
names the one it takes.

**Segment.** Segment Anything (SAM 2.1 Tiny, Base+ and MedSAM) runs in both viewers with
point and box prompts. Weights are downloaded once from Hugging Face when you ask, and kept
on the device. See [SAM.md](SAM.md).

## Evaluate

**New comparison** sets up a comparison in four steps: what you are comparing, the cases,
the models, then review and run. Cases come from images you run the models on, from a
results spreadsheet, or from a dataset in Library. Each saved comparison has its own page.
Summary gives the verdict in one sentence, the headline measures with their intervals, and
the cases where the models disagree most; Cases, Statistics, Subgroups and Report hold the
detail. "Compare the two example models" (palette, and "Try the example comparison" on Home)
runs one on made-up example results for 24 cases, enough for a verdict. "Run two test models
on the chest CT" runs the kit's two test models on the chest CT that comes with the app.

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

Methods and references: [EVALUATION.md](EVALUATION.md) and
[benchmark/STATS.md](benchmark/STATS.md).

<p>
  <img src="assets/screenshots/readme-comparison.png" width="49%" alt="A saved comparison: the verdict sentence, the headline measures and where the two models disagree most">
  <img src="assets/screenshots/readme-readers.png" width="49%" alt="Readers vs AI: the AI's agreement placed against the range of four readers">
</p>

![Leaderboard: the runs of each model, the ranking and the paired test](assets/screenshots/readme-leaderboard.png)

## Monitor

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

See [MONITORING.md](MONITORING.md).

![Monitor: agreement between the AI and the radiologist's read, by month](assets/screenshots/readme-monitor.png)

## Library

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
and non-commercial ones are marked. See [FOUNDATION_MODELS.md](FOUNDATION_MODELS.md).

![Library: three models, one open with its intended use and limitations](assets/screenshots/readme-library.png)
