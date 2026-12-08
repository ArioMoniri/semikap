# Benchmark plan: status against the code

This file checks the TAMIAS benchmarking and article plan (sections 4, 5 and 9) against
what the code does. Each row gives the status on the base branch, the status after this
branch, where the code lives, and what is still missing.

Base: branch `claude/modest-meitner-wf8k6h` at 0b641cc. Branch:
`claude/modest-meitner-wf8k6h-benchmark-plan`.

Out of scope for this branch (other people own them): the Assess-AI monitoring fields,
audit log and stop rules (`src/lib/monitor`), embedding drift, report-label extraction,
foundation models and VLMs, pathology slide formats and profile state. Rows that depend
on them say so.

## Section 4: feature roadmap

| Feature | Before | Now | Where | What is still missing |
|---|---|---|---|---|
| Model registry | partial | done | `registry/registry.ts`, `registry/model-record.ts`, `ModelRegistry.tsx` | Entries now keep the task, every input and output tensor, producer, pre- and post-processing profile and the browser runtime check. "Download model record" exports `tamias.modelrecord.v1`; fields an older entry did not record are listed under `missing`, not guessed. |
| ONNX validator | partial | done | `registry/onnx-validate.ts`, `registry/onnx-compat.ts`, `registry/webgpu-ops.ts` | Checks custom domains, external data, opset range, `ai.onnx.ml`, operators without a WebGPU kernel (table generated from onnxruntime-web's `docs/webgpu-operators.md` by `scripts/gen-webgpu-ops.mjs`, with every opset range a kernel covers: GridSample, registered for opsets 16 to 19, has no kernel at opset 20), Conv3D on WebGPU, input and weight precision, quantisation, layout and normalisation hints, whether the volume pipeline fits. Operators and external data are looked for in control-flow subgraphs (If, Loop, Scan), attribute tensors (a Constant's value) and model-local functions; a call to a local function is not a custom operator, the operators in its body are checked. Fixtures for each case in `tests/fixtures/onnx`. Shown in the Library inspector. The WASM side is checked by domain and opset only: there is no machine-readable WASM kernel list to check operators against. |
| Dataset manifest | partial | done | `datasets/dicom-manifest.ts`, `datasets/manifest.ts`, `BenchmarkDatasetPanel.tsx` | Built from DICOM headers on the device: one case per image series with modality, anatomy, study date, scanner, size, slice thickness, contrast, ground truth (a SEG or RTSTRUCT that refers to the series) and de-identification status. Case metadata goes through `extractCaseMeta`. Case ids are HMAC-SHA-256 of the series UID keyed by the profile salt (stable within a profile, different across profiles, not recomputable from a UID without the salt); file names and identifying values are not kept; ages over 89 read as 90. Only coded CID 7050 de-identification methods are kept, else "present" or "absent"; the free text is dropped. Study date is kept on the device; every export (manifest JSON and CSV, report, CLAIM draft, bundle) gives the year and month only unless full dates are asked for (`fullStudyDates`). |
| Reference-label import | done | done | `datasets/` | |
| Metric engine | partial | done | `metrics/`, `tests/metrics.reference.test.ts` | Threshold table with the Youden point, FROC score (CPM), missed lesions, volumes in mL. Classification checked against scikit-learn, segmentation against MONAI and SimpleITK, Bland-Altman against NumPy; the expected numbers are hard-coded in the test with how they were computed. |
| Comparison dashboard | done | done | `BenchmarkWorkspace.tsx` and panels | |
| Assess-AI style completeness | done | done | `benchmark/completeness.ts` | Segmentations scored on a study opened from a local DICOM file now carry case metadata, so completeness and subgroups see it. |
| Concordance module | done | done | `benchmark/concordance.ts`, `adjudication.ts` | Report and reader concordance over time is in `src/lib/monitor` (out of scope). |
| Report export | partial | done | `benchmark/report.ts`, `lib/ui/print.ts`, `registry/model-card-addendum.ts` | The HTML report has models, data summary, segmentation and classification results, every case-level output, runtime per model and environment, and the environment it was made on. "Print or save as PDF" uses the browser's print dialog. No DOCX (the plan accepts print-to-PDF). |
| Local privacy checks | partial | partial | `benchmark/export-privacy.ts`, `benchmark/network-log.ts`, `benchmark/bundle.ts`, `BenchmarkGovernancePanel.tsx` | Every Governance download (bundle, addendum, CLAIM draft, reference lock, definition) and the dataset-manifest downloads are built from a sanitised view: case, image, reference, dataset, record, profile and station names are HMAC-SHA-256 pseudonyms keyed by the profile salt, patient ids are dropped, study dates are year and month. The PHI scan runs on the names before the bundle is built, and the bundle is not built until the user confirms. The bundle carries `privacy-check.json` (what was pseudonymised, redacted warnings, network audit). Runtime-log error messages are stored without paths or file names, at most 300 characters. `privacy.ts` (`buildPrivacyReport`) still has no UI; the Leaderboard CSV, JSON and report keep the local names (they are working files, not shared bundles). |

## Section 5: metrics

| Task | Item | Before | Now | Where | Notes |
|---|---|---|---|---|---|
| Classification | AUROC, AUPRC, accuracy, sensitivity, specificity, PPV, NPV, F1, Brier, ECE | done | done | `metrics/classification.ts` | Checked against scikit-learn 1.9.1. |
| Classification | ROC, PR, calibration plot, confusion matrix | done | done | `plots/curves.ts`, `BenchmarkClassifyPanel.tsx` | |
| Classification | Threshold table | missing | done | `thresholdTable`, `youdenOptimal` | 0.1 to 0.9 and the Youden point; "Use" moves the threshold. Scores must be finite and labels 0 or 1 (a NaN score used to hang the Youden sweep). |
| Detection | Lesion sensitivity, FP per image, mAP, FROC, localisation error | done | done | `metrics/detection.ts` | FROC score (mean sensitivity at 1/8 to 8 FP per image) read with the step rule: the curve starts at (0 FP, sensitivity 0) and each rate takes the best sensitivity at or below it, with no interpolation. Lesions of cases not listed among the images count as missed. Hand-checked cases in the reference and unit tests. |
| Detection | Confidence-threshold table, missed-lesion list | missing | done | `BenchmarkDetectionPanel.tsx`, `missedLesionsAt` | Missed lesions at any threshold, or at the operating point chosen in the table; z and depth shown for 3-D boxes. No image crops, because detection results are imported as boxes without images. |
| Segmentation | Dice, IoU, HD95, ASSD, volume difference | done | done | `metrics/segmentation.ts` | HD95 and ASSD checked against MONAI's surface-distance algorithm written out in SciPy (MONAI itself was not installed); Dice, IoU and volume similarity against SimpleITK 2.5.8. |
| Segmentation | Volume correlation, Bland-Altman | partial | done | `plots/agreement.ts` | In mL when every label carries volumes, voxel counts otherwise. |
| Segmentation | Overlay review, per-structure table | done | done | | |
| Platform | Load, inference, render, total time, memory, failure rate | partial | done | `benchmark/runtime-log.ts`, `inference.worker.ts`, `InferencePanel.tsx`, `BenchmarkBatchPanel.tsx` | Every run, failed ones included (batch cases whose image cannot be read count as failed runs of both models), is logged per profile in IndexedDB (the profile-data store; a localStorage log from an earlier version is moved on first read) with read, pre-processing, load, inference, post-processing, render and total time, JS heap and device memory. Memory is the page's heap only (Chromium); the worker's and the GPU's memory are not visible to the page. |
| Platform | Runtime distribution | done | done | | |
| Platform | Browser and hardware comparison | missing | done | `BenchmarkRuntimePanel.tsx` | Runs grouped by model, browser, OS, execution provider and GPU adapter: medians, 95th percentile, failure rate, peak heap; CSV export. |
| Robustness | Metrics by vendor, body part, age, sex, contrast | done | done | `benchmark/subgroup.ts` | No protocol or image-size subgroup yet. |
| Robustness | Subgroup forest plot | done | done | | |
| Concordance | AI-reference, model-model, discordance, adjudication | done | done | | Over-time agreement is in `src/lib/monitor`. |

## Section 9: phases

| Phase | Item | Before | Now | Notes |
|---|---|---|---|---|
| 1 | Model registry | partial | done | |
| 1 | ONNX validator | partial | done | |
| 1 | Classification and segmentation metrics | partial | done | Reference-checked. |
| 1 | Runtime logging | partial | done | |
| 1 | CSV/JSON export | done | done | Also runtime CSV, dataset manifest JSON and CSV. |
| 2 | DICOM metadata extraction | partial | done | Dataset manifest and scored runs. |
| 2 | Completeness dashboard | done | done | |
| 2 | Concordance module, discordance review | done | done | |
| 2 | Report export | partial | done | HTML and print-to-PDF; model card addendum. |
| 3 | Cohort builder | partial | partial | `benchmark/cohort.ts` filters records; still no UI. |
| 3 | Subgroup analysis | done | done | |
| 3 | Browser and hardware reproducibility | missing | done | |
| 3 | Offline privacy report | partial | partial | See section 4, local privacy checks. |
| 3 | Model comparison dashboard | done | done | |
| 4 | Versioned benchmarks | partial | done | A locked definition is bound to the reference-set lock of the scored cases. |
| 4 | Model cards | done | done | Plus a local-results addendum per scored model. |
| 4 | Audit trails | done | done | Monitoring audit log out of scope. |
| 4 | Reference-set locking | partial | done | Lock v2: case list, labels (classification classes included) and files, each hashed; says which changed; duplicate case ids are refused. v1 locks still verify. |
| 4 | Reproducibility bundle | missing | done | One ZIP: definition, lock, scored cases, model records, dataset manifest, records, case-level CSV, runtime log, environment, privacy check, report, SHA256SUMS. Names are salted pseudonyms; no patient ids; PHI-like names must be confirmed first. |
| 4 | Optional local network deployment | done | done | |
| 4 | CLAIM 2024 checklist helper | missing | done | Markdown draft by section, pre-filled where TAMIAS knows the answer. Topic wording is paraphrased and not numbered as in the published checklist; the file says to check it against the official document. |

## Left for later

- Cohort builder UI on top of `benchmark/cohort.ts`.
- A privacy report view (`buildPrivacyReport`), and the sanitised view for the Leaderboard CSV, JSON and report if they are to be shared.
- DICOM manifests stored before this change keep their unsalted series-hash case ids until the folder is read again.
- Joining the DICOM dataset manifest to scored runs: batch scoring reads NIfTI only, so batch records do not yet carry DICOM metadata or the manifest's case ids.
- Protocol and image-size subgroups.
- An operator-level WASM check, if onnxruntime-web publishes a kernel list.
- DOCX report export.
